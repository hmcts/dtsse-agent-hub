import { isDeepStrictEqual } from "node:util";
import { canEditFeedbackScenarios } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import { notify } from "../realtime/notify.ts";
import { clientPrisma } from "../store/client-namespace.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import { MAX_SCENARIO_GROUPS, MAX_SCENARIOS_PER_GROUP, MAX_SCENARIOS_PER_PROJECT } from "./limits.ts";
import { DEMO_IMAGE_NAME, demoImageNames, demoImagePath, type ScenarioDemo } from "./scenario-demo.ts";
import type { AddScenarioGroupInput, AddScenarioInput, ScenarioImportInput, ScenarioRecipe, UpdateScenarioInput } from "./schemas.ts";
import { openFeedbackLink, type TeamProject, teamProject } from "./store.ts";

/**
 * A project's scenarios: groups of user stories, each with the recipe that sets its case up and the link's prototype
 * it is worked through on. The team writes them, by importing a file and then editing a scenario at a time; who may is
 * `canEditFeedbackScenarios`, and a reviewer reads those written for their own link.
 */

export interface AcceptanceCriterion {
  title: string;
  gherkin: string;
}

export interface ScenarioView {
  id: string;
  groupId: string;
  linkId: string;
  linkLabel: string;
  title: string;
  jiraKey: string | null;
  story: string;
  background: string;
  acceptanceCriteria: AcceptanceCriterion[];
  /** Null for a story that has no set-up yet. */
  recipe: ScenarioRecipe | null;
  startPath: string | null;
  /** Null for a story that has no demo script. */
  demo: ScenarioDemo | null;
  position: number;
  lastRunStatus: string | null;
  lastRunAt: string | null;
  lastRunError: string | null;
}

export interface ScenarioGroupView {
  id: string;
  title: string;
  jiraKey: string | null;
  position: number;
  scenarios: ScenarioView[];
}

/** A value the schema has already checked, as the JSON column takes it. */
const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

/** A demo as the nullable column takes it: left out leaves the column alone, and null empties it. */
function demoColumn(demo: ScenarioDemo | null | undefined) {
  if (demo === undefined) {
    return undefined;
  }
  return demo === null ? clientPrisma().DbNull : json(demo);
}

const NO_EDIT = "only the project's team can change its scenarios";
const NO_SCENARIO = "that scenario is not there";
const ARCHIVED = "that project is archived";

const SCENARIO_ORDER = [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] as const;

const SCENARIO_SELECT = {
  id: true,
  groupId: true,
  linkId: true,
  title: true,
  jiraKey: true,
  story: true,
  background: true,
  acceptanceCriteria: true,
  recipe: true,
  demo: true,
  position: true,
  lastRunStatus: true,
  lastRunAt: true,
  lastRunError: true,
  link: { select: { label: true } }
} as const;

type ScenarioRow = {
  id: string;
  groupId: string;
  linkId: string;
  title: string;
  jiraKey: string | null;
  story: string;
  background: string;
  acceptanceCriteria: unknown;
  recipe: unknown;
  demo: unknown;
  position: number;
  lastRunStatus: string | null;
  lastRunAt: Date | null;
  lastRunError: string | null;
  link: { label: string };
};

function scenarioView({ link, lastRunAt, acceptanceCriteria, recipe, demo, ...row }: ScenarioRow): ScenarioView {
  return {
    ...row,
    linkLabel: link.label,
    acceptanceCriteria: acceptanceCriteria as AcceptanceCriterion[],
    recipe: recipe === null ? null : (recipe as ScenarioRecipe),
    startPath: recipe === null ? null : (recipe as ScenarioRecipe).start,
    demo: demo === null ? null : (demo as ScenarioDemo),
    lastRunAt: lastRunAt?.toISOString() ?? null
  };
}

function writable(team: TeamProject): void {
  if (!canEditFeedbackScenarios(team.access)) {
    throw new HttpError(403, NO_EDIT);
  }
  if (team.project.archivedAt !== null) {
    throw new HttpError(409, ARCHIVED);
  }
}

/** The project's scenario groups by position, each with its scenarios by position, for anyone on its team. */
export async function listScenarioGroups(db: Database, viewerOid: string, projectId: string): Promise<ScenarioGroupView[]> {
  await teamProject(db, viewerOid, projectId);
  const groups = await db.feedbackScenarioGroup.findMany({
    where: { projectId },
    select: { id: true, title: true, jiraKey: true, position: true, scenarios: { select: SCENARIO_SELECT, orderBy: [...SCENARIO_ORDER] } },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }]
  });
  return groups.map((group) => ({ ...group, scenarios: group.scenarios.map(scenarioView) }));
}

/** The project's live links, first made first, which is the order an import without a `linkLabel` picks the first of. */
export async function listLiveLinks(db: Database, viewerOid: string, projectId: string): Promise<{ id: string; label: string }[]> {
  await teamProject(db, viewerOid, projectId);
  return await db.feedbackLink.findMany({
    where: { projectId, revokedAt: null },
    select: { id: true, label: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }]
  });
}

/** The scenarios written for the link a token names, which is all a reviewer holding it may read; the team reads that link's too. */
export async function listScenariosForLink(db: Database, viewerOid: string, token: string): Promise<ScenarioView[]> {
  const { link } = await openFeedbackLink(db, viewerOid, token);
  const rows = await db.feedbackScenario.findMany({
    where: { linkId: link.id },
    select: SCENARIO_SELECT,
    orderBy: [{ group: { position: "asc" } }, ...SCENARIO_ORDER]
  });
  return rows.map(scenarioView);
}

const EPIC_PRESENT = "that epic is already here";

/** The highest position among `rows`, or -1 when there are none, so a new row goes after every one whatever gaps a delete left. */
function lastPosition(rows: readonly { position: number }[]): number {
  return rows.reduce((last, row) => Math.max(last, row.position), -1);
}

/** Refuses with a 400 naming the limit when the project, as the transaction now has it, holds more than it may. */
async function checkProjectLimits(tx: Database, projectId: string): Promise<void> {
  const groups = await tx.feedbackScenarioGroup.findMany({ where: { projectId }, select: { _count: { select: { scenarios: true } } } });
  if (groups.length > MAX_SCENARIO_GROUPS) {
    throw new HttpError(400, `at most ${MAX_SCENARIO_GROUPS} epics`);
  }
  if (groups.some((group) => group._count.scenarios > MAX_SCENARIOS_PER_GROUP)) {
    throw new HttpError(400, `at most ${MAX_SCENARIOS_PER_GROUP} stories in an epic`);
  }
  if (groups.reduce((total, group) => total + group._count.scenarios, 0) > MAX_SCENARIOS_PER_PROJECT) {
    throw new HttpError(400, `at most ${MAX_SCENARIOS_PER_PROJECT} stories in all`);
  }
}

/**
 * Brings the project's groups and scenarios to the import's, in place so that threads, recordings and runs stay on
 * the scenarios they were made on. A group matches by its Jira key, else its title; a scenario by its Jira key, else
 * its group's key and its title. Matched ones are updated, the rest created, and those the import lacks deleted.
 * A scenario's `linkLabel` names one of the project's live links; without one it is written for the first. Refused
 * whole, with nothing changed, for a label no live link has or more than one does. Answers how many of each it holds.
 *
 * A scenario the import gives no recipe keeps the one it has; one given a different recipe has its last run cleared. With `prune: false`, which the Assistant's pod uses so
 * that a push of some of the stories cannot delete the rest, nothing is deleted and matched rows keep their place and
 * every field the import leaves out (story, background, acceptance criteria, recipe, link): only what the import
 * names is written, and what is new goes after what is there, within the project's limits. A new scenario needs its story.
 */
export async function replaceScenarios(
  prisma: PrismaClient,
  viewerOid: string,
  projectId: string,
  input: ScenarioImportInput,
  { prune = true }: { prune?: boolean } = {}
): Promise<{ groups: number; scenarios: number }> {
  const team = await teamProject(prisma, viewerOid, projectId);
  writable(team);
  const epics = new Set<string>();
  for (const [groupIndex, group] of input.groups.entries()) {
    if (group.jiraKey !== null && epics.size === epics.add(group.jiraKey).size) {
      throw new HttpError(400, `groups.${groupIndex}.jiraKey: ${EPIC_PRESENT}`);
    }
  }
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM feedback_project WHERE id = ${projectId}::uuid FOR UPDATE`;
    const links = await tx.feedbackLink.findMany({
      where: { projectId, revokedAt: null },
      select: { id: true, label: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    const first = links[0];
    if (first === undefined) {
      throw new HttpError(400, "the project has no live link for the scenarios to be tried on");
    }
    const linkFor = (label: string | null, where: string): string | null => {
      if (label === null) {
        return null;
      }
      const found = links.filter((link) => link.label === label);
      if (found.length > 1) {
        throw new HttpError(400, `${where}: more than one live link is labelled "${label}"`);
      }
      if (found[0] === undefined) {
        throw new HttpError(400, `${where}: no live link is labelled "${label}"`);
      }
      return found[0].id;
    };
    const linkIds = input.groups.map((group, groupIndex) =>
      group.scenarios.map((scenario, index) => linkFor(scenario.linkLabel, `groups.${groupIndex}.scenarios.${index}.linkLabel`))
    );

    const existing = await tx.feedbackScenarioGroup.findMany({
      where: { projectId },
      select: {
        id: true,
        title: true,
        jiraKey: true,
        position: true,
        scenarios: { select: { id: true, title: true, jiraKey: true, position: true, recipe: true } }
      },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }]
    });
    const groupKey = (group: { title: string; jiraKey: string | null }) => (group.jiraKey === null ? `title:${group.title}` : `jira:${group.jiraKey}`);
    const scenarioKey = (group: { title: string; jiraKey: string | null }, scenario: { title: string; jiraKey: string | null }) =>
      scenario.jiraKey === null ? `title:${groupKey(group)}\n${scenario.title}` : `jira:${scenario.jiraKey}`;
    const storedRecipes = new Map(existing.flatMap((group) => group.scenarios.map((scenario) => [scenario.id, scenario.recipe] as const)));
    const rerun = (id: string, recipe: Prisma.InputJsonValue | undefined) => clearedRun(storedRecipes.get(id), recipe);
    const groupsByKey = new Map<string, string>();
    const scenariosByKey = new Map<string, string>();
    for (const group of existing) {
      if (!groupsByKey.has(groupKey(group))) {
        groupsByKey.set(groupKey(group), group.id);
      }
      for (const scenario of group.scenarios) {
        const scenarioAt = scenarioKey(group, scenario);
        if (!scenariosByKey.has(scenarioAt)) {
          scenariosByKey.set(scenarioAt, scenario.id);
        }
      }
    }
    const take = (map: Map<string, string>, key: string): string | undefined => {
      const id = map.get(key);
      map.delete(key);
      return id;
    };

    const writes: (() => Promise<{ id: string }>)[] = [];
    let nextGroupPosition = lastPosition(existing) + 1;
    const nextScenarioPosition = new Map(existing.map((group) => [group.id, lastPosition(group.scenarios) + 1]));
    const keptGroups = await Promise.all(
      input.groups.map(async (group, groupIndex) => {
        const matched = take(groupsByKey, groupKey(group));
        if (matched === undefined) {
          const created = { title: group.title, jiraKey: group.jiraKey, position: prune ? groupIndex : nextGroupPosition++ };
          return (await tx.feedbackScenarioGroup.create({ data: { projectId, ...created }, select: { id: true } })).id;
        }
        const data = { title: group.title, jiraKey: group.jiraKey, position: prune ? groupIndex : undefined, updatedAt: new Date() };
        return (await tx.feedbackScenarioGroup.update({ where: { id: matched }, data, select: { id: true } })).id;
      })
    );
    for (const [groupIndex, group] of input.groups.entries()) {
      const groupId = keptGroups[groupIndex] as string;
      for (const [index, scenario] of group.scenarios.entries()) {
        const at = `groups.${groupIndex}.scenarios.${index}`;
        const linkId = linkIds[groupIndex]?.[index] ?? null;
        const recipe = scenario.recipe === null ? undefined : json(scenario.recipe);
        const demo = demoColumn(scenario.demo);
        const whole = () => {
          if (scenario.story === undefined) {
            throw new HttpError(400, `${at}.story: needed for a scenario the project does not have, or when the import replaces the project's`);
          }
          return {
            linkId: linkId ?? first.id,
            title: scenario.title,
            jiraKey: scenario.jiraKey,
            story: scenario.story,
            background: scenario.background ?? "",
            acceptanceCriteria: json(scenario.acceptanceCriteria ?? []),
            recipe,
            demo
          };
        };
        const scenarioId = take(scenariosByKey, scenarioKey(group, scenario));
        if (scenarioId === undefined) {
          const position = prune ? index : (nextScenarioPosition.get(groupId) ?? 0);
          nextScenarioPosition.set(groupId, position + 1);
          const data = { ...whole(), groupId, position };
          writes.push(() => tx.feedbackScenario.create({ data, select: { id: true } }));
        } else if (prune) {
          const data = { ...whole(), groupId, position: index, updatedAt: new Date(), ...rerun(scenarioId, recipe) };
          writes.push(() => tx.feedbackScenario.update({ where: { id: scenarioId }, data, select: { id: true } }));
        } else {
          const data = {
            linkId: linkId ?? undefined,
            title: scenario.title,
            jiraKey: scenario.jiraKey,
            story: scenario.story,
            background: scenario.background,
            acceptanceCriteria: scenario.acceptanceCriteria === undefined ? undefined : json(scenario.acceptanceCriteria),
            recipe,
            demo,
            updatedAt: new Date(),
            ...rerun(scenarioId, recipe)
          };
          writes.push(() => tx.feedbackScenario.update({ where: { id: scenarioId }, data, select: { id: true } }));
        }
      }
    }
    const keptScenarios = (await Promise.all(writes.map((write) => write()))).map((row) => row.id);
    if (prune) {
      await tx.feedbackScenario.deleteMany({ where: { group: { projectId }, id: { notIn: keptScenarios } } });
      await tx.feedbackScenarioGroup.deleteMany({ where: { projectId, id: { notIn: keptGroups } } });
    } else {
      await checkProjectLimits(tx, projectId);
    }
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
  });
  return { groups: input.groups.length, scenarios: input.groups.reduce((total, group) => total + group.scenarios.length, 0) };
}

const RECORD_NOT_FOUND = "P2025";
const FOREIGN_KEY_VIOLATION = "P2003";

/**
 * Runs a write on a row that may have been deleted since it was looked up, answering that as not found with `gone`.
 * A write that inserts children of the row reports its deletion as `extra` instead, a foreign key violation.
 */
async function whileThere<T>(work: () => Promise<T>, gone: string, extra: readonly string[] = []): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === RECORD_NOT_FOUND || (code !== undefined && extra.includes(code))) {
      throw new HttpError(404, gone);
    }
    throw error;
  }
}

/** The scenario the viewer may change, with its project and group's, or why not. */
async function editableScenario(db: Database, viewerOid: string, id: string): Promise<{ projectId: string; groupId: string }> {
  const found = isUuid(id) ? await db.feedbackScenario.findUnique({ where: { id }, select: { group: { select: { id: true, projectId: true } } } }) : null;
  if (found === null) {
    throw new HttpError(404, NO_SCENARIO);
  }
  const { id: groupId, projectId } = found.group;
  writable(await teamProject(db, viewerOid, projectId));
  return { projectId, groupId };
}

/** The columns that forget the last run, for a write that gives a recipe other than the stored one. */
function clearedRun(stored: unknown, recipe: Prisma.InputJsonValue | undefined) {
  return recipe !== undefined && !isDeepStrictEqual(stored, recipe) ? { lastRunStatus: null, lastRunAt: null, lastRunError: null } : {};
}

/** Changes the fields of the scenario that `patch` gives; a different recipe clears the last run. */
export async function updateScenario(prisma: PrismaClient, viewerOid: string, id: string, patch: UpdateScenarioInput): Promise<ScenarioView> {
  const { projectId } = await editableScenario(prisma, viewerOid, id);
  return await whileThere(
    () =>
      prisma.$transaction(async (tx) => {
        const recipe = patch.recipe === undefined ? undefined : json(patch.recipe);
        const stored = recipe === undefined ? null : await tx.feedbackScenario.findUnique({ where: { id }, select: { recipe: true } });
        const row = await tx.feedbackScenario.update({
          where: { id },
          data: {
            title: patch.title,
            jiraKey: patch.jiraKey,
            story: patch.story,
            background: patch.background,
            acceptanceCriteria: patch.acceptanceCriteria === undefined ? undefined : json(patch.acceptanceCriteria),
            recipe,
            demo: demoColumn(patch.demo),
            updatedAt: new Date(),
            ...clearedRun(stored?.recipe, recipe)
          },
          select: SCENARIO_SELECT
        });
        await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
        return scenarioView(row);
      }),
    NO_SCENARIO
  );
}

const NO_PICTURE = "that picture is not part of the scenario's demo";

/**
 * Where a picture for the demo of one of the project's scenarios is written, for a viewer who may change the project's
 * scenarios: the scenario has to be the project's, so a path naming one project and another's scenario is not found.
 * A name the demo does not mention yet is allowed, so the pictures can go up before the script that shows them.
 */
export async function demoImageTarget(db: Database, viewerOid: string, projectId: string, scenarioId: string, name: string): Promise<string> {
  const found = await editableScenario(db, viewerOid, scenarioId);
  if (found.projectId !== projectId) {
    throw new HttpError(404, NO_SCENARIO);
  }
  if (!DEMO_IMAGE_NAME.test(name)) {
    throw new HttpError(400, "name: must be a file name of lower-case letters, digits and hyphens ending .png, .jpg, .jpeg or .webp");
  }
  return demoImagePath(projectId, scenarioId, name);
}

/**
 * Where a picture of a scenario's demo is, for a viewer reading the scenario through the link a token names: the
 * scenario has to be written for that link, and the picture one its demo shows, so nothing else under the scenario's
 * prefix can be read this way.
 */
export async function reviewerDemoImagePath(db: Database, viewerOid: string, token: string, scenarioId: string, name: string): Promise<string> {
  const { link } = await openFeedbackLink(db, viewerOid, token);
  const row = isUuid(scenarioId) ? await db.feedbackScenario.findFirst({ where: { id: scenarioId, linkId: link.id }, select: { demo: true } }) : null;
  if (row === null) {
    throw new HttpError(404, NO_SCENARIO);
  }
  if (row.demo === null || !demoImageNames(row.demo as unknown as ScenarioDemo).has(name)) {
    throw new HttpError(404, NO_PICTURE);
  }
  return demoImagePath(link.projectId, scenarioId, name);
}

const NO_DEMO = "that scenario has no demo script";

/**
 * The demo script of one of a link's scenarios, for a viewer reading it through the link a token names, so a presenter
 * can read it in a tab of its own: the scenario has to be written for that link and have a demo.
 */
export async function reviewerDemoScript(db: Database, viewerOid: string, token: string, scenarioId: string): Promise<{ title: string; demo: ScenarioDemo }> {
  const { link } = await openFeedbackLink(db, viewerOid, token);
  const row = isUuid(scenarioId)
    ? await db.feedbackScenario.findFirst({ where: { id: scenarioId, linkId: link.id }, select: { title: true, demo: true } })
    : null;
  if (row === null) {
    throw new HttpError(404, NO_SCENARIO);
  }
  if (row.demo === null) {
    throw new HttpError(404, NO_DEMO);
  }
  return { title: row.title, demo: row.demo as unknown as ScenarioDemo };
}

/** Deletes a scenario; the threads and recordings made on it stay, no longer on one. */
export async function deleteScenario(prisma: PrismaClient, viewerOid: string, id: string): Promise<void> {
  const { projectId } = await editableScenario(prisma, viewerOid, id);
  await whileThere(
    () =>
      prisma.$transaction(async (tx) => {
        await tx.feedbackScenario.delete({ where: { id } });
        await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
      }),
    NO_SCENARIO
  );
}

/** Moves a scenario one place up or down its group, and answers whether it moved: the first cannot go up, nor the last down. */
export async function moveScenario(prisma: PrismaClient, viewerOid: string, id: string, direction: "up" | "down"): Promise<boolean> {
  const { projectId, groupId } = await editableScenario(prisma, viewerOid, id);
  return await whileThere(
    () =>
      prisma.$transaction(async (tx) => {
        const siblings = await tx.feedbackScenario.findMany({ where: { groupId }, select: { id: true, position: true }, orderBy: [...SCENARIO_ORDER] });
        const from = siblings.findIndex((sibling) => sibling.id === id);
        const to = direction === "up" ? from - 1 : from + 1;
        if (from === -1 || to < 0 || to >= siblings.length) {
          return false;
        }
        const order = siblings.map((sibling) => sibling.id);
        [order[from], order[to]] = [order[to] as string, order[from] as string];
        await Promise.all(
          order.flatMap((scenarioId, position) =>
            siblings.find((sibling) => sibling.id === scenarioId)?.position === position
              ? []
              : [tx.feedbackScenario.update({ where: { id: scenarioId }, data: { position } })]
          )
        );
        await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
        return true;
      }),
    NO_SCENARIO
  );
}

const NO_GROUP = "that epic is not there";

const GROUP_ORDER = [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] as const;

/** The epic the viewer may change, with its project, or why not. */
async function editableGroup(db: Database, viewerOid: string, id: string): Promise<{ projectId: string }> {
  const found = isUuid(id) ? await db.feedbackScenarioGroup.findUnique({ where: { id }, select: { projectId: true } }) : null;
  if (found === null) {
    throw new HttpError(404, NO_GROUP);
  }
  writable(await teamProject(db, viewerOid, found.projectId));
  return found;
}

async function liveLinkIds(db: Database, projectId: string): Promise<string[]> {
  const links = await db.feedbackLink.findMany({ where: { projectId, revokedAt: null }, select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return links.map((link) => link.id);
}

/** The link a new story is written for: the one asked for if it is live, else the first of the project's live links. */
function linkForNewStory(live: readonly string[], linkId: string | undefined): string {
  if (linkId !== undefined) {
    if (!live.includes(linkId)) {
      throw new HttpError(400, "linkId: that is not one of the project's live links");
    }
    return linkId;
  }
  const first = live[0];
  if (first === undefined) {
    throw new HttpError(400, "the project has no live link for the scenarios to be tried on");
  }
  return first;
}

export interface StoryCounts {
  added: number;
  skipped: number;
  /** Stories that were new but did not fit, which only a partial add leaves. */
  left: number;
}

/**
 * Adds an epic after the project's others, and with `stories` the stories that fit in it, in the same transaction so an
 * epic is never left without the stories asked for. Its title is the caller's, already defaulted from Jira when none was
 * typed. An epic whose Jira key the project already has is refused.
 */
export async function addScenarioGroup(
  prisma: PrismaClient,
  viewerOid: string,
  projectId: string,
  input: Omit<AddScenarioGroupInput, "title"> & { title: string },
  stories: readonly NewStory[] = []
): Promise<{ id: string } & StoryCounts> {
  writable(await teamProject(prisma, viewerOid, projectId));
  return await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM feedback_project WHERE id = ${projectId}::uuid FOR UPDATE`;
    const groups = await tx.feedbackScenarioGroup.findMany({ where: { projectId }, select: { position: true, jiraKey: true } });
    if (groups.length >= MAX_SCENARIO_GROUPS) {
      throw new HttpError(400, `at most ${MAX_SCENARIO_GROUPS} epics`);
    }
    if (input.jiraKey !== undefined && groups.some((group) => group.jiraKey === input.jiraKey)) {
      throw new HttpError(400, EPIC_PRESENT);
    }
    const created = await tx.feedbackScenarioGroup.create({
      data: { projectId, title: input.title, jiraKey: input.jiraKey ?? null, position: lastPosition(groups) + 1 },
      select: { id: true }
    });
    const counts = await insertStories(tx, projectId, created.id, stories, true);
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
    return { ...created, ...counts };
  });
}

/** An epic's own details, for the page and the Jira import to start from. */
export async function scenarioGroupDetails(db: Database, viewerOid: string, id: string): Promise<{ projectId: string; title: string; jiraKey: string | null }> {
  await editableGroup(db, viewerOid, id);
  return await whileThere(
    () => db.feedbackScenarioGroup.findUniqueOrThrow({ where: { id }, select: { projectId: true, title: true, jiraKey: true } }),
    NO_GROUP
  );
}

export async function renameScenarioGroup(prisma: PrismaClient, viewerOid: string, id: string, title: string): Promise<void> {
  const { projectId } = await editableGroup(prisma, viewerOid, id);
  await whileThere(
    () =>
      prisma.$transaction(async (tx) => {
        await tx.feedbackScenarioGroup.update({ where: { id }, data: { title, updatedAt: new Date() } });
        await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
      }),
    NO_GROUP
  );
}

/** Deletes an epic and the stories in it; the threads and recordings made on those stay, no longer on one. */
export async function deleteScenarioGroup(prisma: PrismaClient, viewerOid: string, id: string): Promise<void> {
  const { projectId } = await editableGroup(prisma, viewerOid, id);
  await whileThere(
    () =>
      prisma.$transaction(async (tx) => {
        await tx.feedbackScenarioGroup.delete({ where: { id } });
        await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
      }),
    NO_GROUP
  );
}

/** Moves an epic one place up or down the project's, and answers whether it moved. */
export async function moveScenarioGroup(prisma: PrismaClient, viewerOid: string, id: string, direction: "up" | "down"): Promise<boolean> {
  const { projectId } = await editableGroup(prisma, viewerOid, id);
  return await whileThere(
    () =>
      prisma.$transaction(async (tx) => {
        const siblings = await tx.feedbackScenarioGroup.findMany({ where: { projectId }, select: { id: true, position: true }, orderBy: [...GROUP_ORDER] });
        const from = siblings.findIndex((sibling) => sibling.id === id);
        const to = direction === "up" ? from - 1 : from + 1;
        if (from === -1 || to < 0 || to >= siblings.length) {
          return false;
        }
        const order = siblings.map((sibling) => sibling.id);
        [order[from], order[to]] = [order[to] as string, order[from] as string];
        await Promise.all(
          order.flatMap((groupId, position) =>
            siblings.find((sibling) => sibling.id === groupId)?.position === position
              ? []
              : [tx.feedbackScenarioGroup.update({ where: { id: groupId }, data: { position } })]
          )
        );
        await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
        return true;
      }),
    NO_GROUP
  );
}

export interface NewStory extends Omit<AddScenarioInput, "linkId"> {
  linkId?: string;
}

/**
 * Writes the stories of `stories` the project does not have to the end of an epic, under the project's row lock the
 * caller holds. A story whose Jira key the project already has is skipped. With `partial`, as many as fit are written
 * and the rest counted as `left`; otherwise a limit reached refuses the lot.
 */
async function insertStories(tx: Database, projectId: string, groupId: string, stories: readonly NewStory[], partial: boolean): Promise<StoryCounts> {
  const present = new Set(
    (await tx.feedbackScenario.findMany({ where: { group: { projectId }, jiraKey: { not: null } }, select: { jiraKey: true } })).map((row) => row.jiraKey)
  );
  let elsewhere = 0;
  const fresh = stories.filter((story, index) => {
    if (story.jiraKey === undefined) {
      return true;
    }
    if (stories.findIndex((other) => other.jiraKey === story.jiraKey) !== index) {
      return false;
    }
    if (present.has(story.jiraKey)) {
      elsewhere += 1;
      return false;
    }
    return true;
  });
  let take = fresh;
  if (fresh.length > 0) {
    const inGroup = await tx.feedbackScenario.count({ where: { groupId } });
    const inProject = await tx.feedbackScenario.count({ where: { group: { projectId } } });
    if (!partial && inGroup + fresh.length > MAX_SCENARIOS_PER_GROUP) {
      throw new HttpError(400, `at most ${MAX_SCENARIOS_PER_GROUP} stories in an epic`);
    }
    if (!partial && inProject + fresh.length > MAX_SCENARIOS_PER_PROJECT) {
      throw new HttpError(400, `at most ${MAX_SCENARIOS_PER_PROJECT} stories in all`);
    }
    take = fresh.slice(0, Math.max(0, Math.min(MAX_SCENARIOS_PER_GROUP - inGroup, MAX_SCENARIOS_PER_PROJECT - inProject)));
  }
  if (take.length > 0) {
    const live = await liveLinkIds(tx, projectId);
    const last = await tx.feedbackScenario.findFirst({ where: { groupId }, select: { position: true }, orderBy: { position: "desc" } });
    const start = (last?.position ?? -1) + 1;
    await tx.feedbackScenario.createMany({
      data: take.map((story, index) => ({
        groupId,
        linkId: linkForNewStory(live, story.linkId),
        title: story.title,
        jiraKey: story.jiraKey ?? null,
        story: story.story,
        background: story.background ?? "",
        acceptanceCriteria: json(story.acceptanceCriteria ?? []),
        recipe: story.recipe === undefined ? undefined : json(story.recipe),
        position: start + index
      }))
    });
  }
  return { added: take.length, skipped: elsewhere, left: fresh.length - take.length };
}

/**
 * Adds stories to the end of an epic, each on the project's first live link unless it names another. A story whose
 * Jira key the project already has is left as it is and counted as skipped; a key repeated within `stories` is added
 * once and not counted. With `partial` the stories that fit are added and the rest counted as `left`; without it, all or
 * none: a limit reached refuses the lot.
 */
export async function addScenarios(
  prisma: PrismaClient,
  viewerOid: string,
  groupId: string,
  stories: readonly NewStory[],
  { partial = false }: { partial?: boolean } = {}
): Promise<StoryCounts> {
  const { projectId } = await editableGroup(prisma, viewerOid, groupId);
  return await whileThere(
    () =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM feedback_project WHERE id = ${projectId}::uuid FOR UPDATE`;
        const counts = await insertStories(tx, projectId, groupId, stories, partial);
        if (counts.added > 0) {
          await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
        }
        return counts;
      }),
    NO_GROUP
  );
}

export interface StoryRefresh extends StoryCounts {
  /** Stories already in the epic whose title, text or criteria Jira had changed. */
  updated: number;
}

const sameCriteria = (stored: unknown, incoming: readonly AcceptanceCriterion[]): boolean =>
  JSON.stringify((stored as AcceptanceCriterion[]).map(({ title, gherkin }) => [title, gherkin])) ===
  JSON.stringify(incoming.map(({ title, gherkin }) => [title, gherkin]));

/**
 * Brings an epic in line with its Jira stories in one transaction: a story whose key is already in the epic has its
 * title, text and criteria rewritten when they differ (its recipe, background, link and position stay, and its last
 * run is cleared when the text or criteria changed), a key in another epic of the project is skipped, and new keys are
 * added as `addScenarios` with `partial` does. Only stories with a Jira key are taken, since it reads Jira; stories
 * the epic has that Jira no longer lists are left alone.
 */
export async function refreshScenarios(prisma: PrismaClient, viewerOid: string, groupId: string, stories: readonly NewStory[]): Promise<StoryRefresh> {
  const { projectId } = await editableGroup(prisma, viewerOid, groupId);
  return await whileThere(
    () =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM feedback_project WHERE id = ${projectId}::uuid FOR UPDATE`;
        const rows = await tx.feedbackScenario.findMany({
          where: { group: { projectId }, jiraKey: { not: null } },
          select: { id: true, groupId: true, jiraKey: true, title: true, story: true, acceptanceCriteria: true }
        });
        const byKey = new Map(rows.map((row) => [row.jiraKey, row]));
        const seen = new Set<string>();
        const fresh: NewStory[] = [];
        const changed: { id: string; story: NewStory; retest: boolean }[] = [];
        let elsewhere = 0;
        for (const story of stories) {
          if (story.jiraKey === undefined || seen.has(story.jiraKey)) {
            continue;
          }
          seen.add(story.jiraKey);
          const row = byKey.get(story.jiraKey);
          if (row === undefined) {
            fresh.push(story);
          } else if (row.groupId !== groupId) {
            elsewhere += 1;
          } else {
            const retest = row.story !== story.story || !sameCriteria(row.acceptanceCriteria, story.acceptanceCriteria ?? []);
            if (retest || row.title !== story.title) {
              changed.push({ id: row.id, story, retest });
            }
          }
        }
        const now = new Date();
        await Promise.all(
          changed.map(({ id, story, retest }) =>
            tx.feedbackScenario.update({
              where: { id },
              data: {
                title: story.title,
                story: story.story,
                acceptanceCriteria: json(story.acceptanceCriteria ?? []),
                updatedAt: now,
                ...(retest ? { lastRunStatus: null, lastRunAt: null, lastRunError: null } : {})
              }
            })
          )
        );
        const counts = await insertStories(tx, projectId, groupId, fresh, true);
        if (counts.added > 0 || changed.length > 0) {
          await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
        }
        return { ...counts, skipped: elsewhere, updated: changed.length };
      }),
    NO_GROUP,
    [FOREIGN_KEY_VIOLATION]
  );
}
