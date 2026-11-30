import { canEditFeedbackScenarios } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import { notify } from "../realtime/notify.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import { MAX_SCENARIO_GROUPS, MAX_SCENARIOS_PER_GROUP, MAX_SCENARIOS_PER_PROJECT } from "./limits.ts";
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
  position: number;
  lastRunStatus: string | null;
  lastRunAt: Date | null;
  lastRunError: string | null;
  link: { label: string };
};

function scenarioView({ link, lastRunAt, acceptanceCriteria, recipe, ...row }: ScenarioRow): ScenarioView {
  return {
    ...row,
    linkLabel: link.label,
    acceptanceCriteria: acceptanceCriteria as AcceptanceCriterion[],
    recipe: recipe === null ? null : (recipe as ScenarioRecipe),
    startPath: recipe === null ? null : (recipe as ScenarioRecipe).start,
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

/**
 * Brings the project's groups and scenarios to the import's, in place so that threads, recordings and runs stay on
 * the scenarios they were made on. A group matches by its Jira key, else its title; a scenario by its Jira key, else
 * its group's key and its title. Matched ones are updated, the rest created, and those the import lacks deleted.
 * A scenario's `linkLabel` names one of the project's live links; without one it is written for the first. Refused
 * whole, with nothing changed, for a label no live link has or more than one does. Answers how many of each it holds.
 *
 * A scenario the import gives no recipe keeps the one it has. With `prune: false`, which the Assistant's pod uses so
 * that a push of some of the stories cannot delete the rest, nothing is deleted and matched rows keep their place:
 * only what the import names is written, and what is new goes after what is there.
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
  await prisma.$transaction(async (tx) => {
    const links = await tx.feedbackLink.findMany({
      where: { projectId, revokedAt: null },
      select: { id: true, label: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    const first = links[0];
    if (first === undefined) {
      throw new HttpError(400, "the project has no live link for the scenarios to be tried on");
    }
    const linkFor = (label: string | null, where: string): string => {
      if (label === null) {
        return first.id;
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
      select: { id: true, title: true, jiraKey: true, scenarios: { select: { id: true, title: true, jiraKey: true } } },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }]
    });
    const groupKey = (group: { title: string; jiraKey: string | null }) => (group.jiraKey === null ? `title:${group.title}` : `jira:${group.jiraKey}`);
    const scenarioKey = (group: { title: string; jiraKey: string | null }, scenario: { title: string; jiraKey: string | null }) =>
      scenario.jiraKey === null ? `title:${groupKey(group)}\n${scenario.title}` : `jira:${scenario.jiraKey}`;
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

    const keptGroups: string[] = [];
    const keptScenarios: string[] = [];
    let nextGroupPosition = existing.length;
    const nextScenarioPosition = new Map(existing.map((group) => [group.id, group.scenarios.length]));
    for (const [groupIndex, group] of input.groups.entries()) {
      const matched = take(groupsByKey, groupKey(group));
      const groupPosition = prune ? groupIndex : undefined;
      let groupId: string;
      if (matched === undefined) {
        const created = { title: group.title, jiraKey: group.jiraKey, position: prune ? groupIndex : nextGroupPosition++ };
        groupId = (await tx.feedbackScenarioGroup.create({ data: { projectId, ...created }, select: { id: true } })).id;
      } else {
        const data = { title: group.title, jiraKey: group.jiraKey, position: groupPosition, updatedAt: new Date() };
        groupId = (await tx.feedbackScenarioGroup.update({ where: { id: matched }, data, select: { id: true } })).id;
      }
      keptGroups.push(groupId);
      for (const [index, scenario] of group.scenarios.entries()) {
        const data = {
          linkId: linkIds[groupIndex]?.[index] as string,
          title: scenario.title,
          jiraKey: scenario.jiraKey,
          story: scenario.story,
          background: scenario.background,
          acceptanceCriteria: json(scenario.acceptanceCriteria),
          recipe: scenario.recipe === null ? undefined : json(scenario.recipe)
        };
        const scenarioId = take(scenariosByKey, scenarioKey(group, scenario));
        let id: string;
        if (scenarioId === undefined) {
          const position = prune ? index : (nextScenarioPosition.get(groupId) ?? 0);
          nextScenarioPosition.set(groupId, position + 1);
          id = (await tx.feedbackScenario.create({ data: { ...data, groupId, position }, select: { id: true } })).id;
        } else {
          const placed = prune ? { groupId, position: index } : {};
          id = (await tx.feedbackScenario.update({ where: { id: scenarioId }, data: { ...data, ...placed, updatedAt: new Date() }, select: { id: true } })).id;
        }
        keptScenarios.push(id);
      }
    }
    if (prune) {
      await tx.feedbackScenario.deleteMany({ where: { group: { projectId }, id: { notIn: keptScenarios } } });
      await tx.feedbackScenarioGroup.deleteMany({ where: { projectId, id: { notIn: keptGroups } } });
    }
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
  });
  return { groups: input.groups.length, scenarios: input.groups.reduce((total, group) => total + group.scenarios.length, 0) };
}

const RECORD_NOT_FOUND = "P2025";

/** Runs a write on a scenario that may have been deleted since it was looked up, answering that as not found. */
async function whileThere<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if ((error as { code?: string }).code === RECORD_NOT_FOUND) {
      throw new HttpError(404, NO_SCENARIO);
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

/** Changes the fields of the scenario that `patch` gives. */
export async function updateScenario(prisma: PrismaClient, viewerOid: string, id: string, patch: UpdateScenarioInput): Promise<ScenarioView> {
  const { projectId } = await editableScenario(prisma, viewerOid, id);
  return await whileThere(() =>
    prisma.$transaction(async (tx) => {
      const row = await tx.feedbackScenario.update({
        where: { id },
        data: {
          title: patch.title,
          jiraKey: patch.jiraKey,
          story: patch.story,
          background: patch.background,
          acceptanceCriteria: patch.acceptanceCriteria === undefined ? undefined : json(patch.acceptanceCriteria),
          recipe: patch.recipe === undefined ? undefined : json(patch.recipe),
          updatedAt: new Date()
        },
        select: SCENARIO_SELECT
      });
      await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
      return scenarioView(row);
    })
  );
}

/** Deletes a scenario; the threads and recordings made on it stay, no longer on one. */
export async function deleteScenario(prisma: PrismaClient, viewerOid: string, id: string): Promise<void> {
  const { projectId } = await editableScenario(prisma, viewerOid, id);
  await whileThere(() =>
    prisma.$transaction(async (tx) => {
      await tx.feedbackScenario.delete({ where: { id } });
      await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
    })
  );
}

/** Moves a scenario one place up or down its group, and answers whether it moved: the first cannot go up, nor the last down. */
export async function moveScenario(prisma: PrismaClient, viewerOid: string, id: string, direction: "up" | "down"): Promise<boolean> {
  const { projectId, groupId } = await editableScenario(prisma, viewerOid, id);
  return await whileThere(() =>
    prisma.$transaction(async (tx) => {
      const siblings = await tx.feedbackScenario.findMany({ where: { groupId }, select: { id: true, position: true }, orderBy: [...SCENARIO_ORDER] });
      const from = siblings.findIndex((sibling) => sibling.id === id);
      const to = direction === "up" ? from - 1 : from + 1;
      if (from === -1 || to < 0 || to >= siblings.length) {
        return false;
      }
      const order = siblings.map((sibling) => sibling.id);
      [order[from], order[to]] = [order[to] as string, order[from] as string];
      for (const [position, scenarioId] of order.entries()) {
        if (siblings.find((sibling) => sibling.id === scenarioId)?.position !== position) {
          await tx.feedbackScenario.update({ where: { id: scenarioId }, data: { position } });
        }
      }
      await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
      return true;
    })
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

/** The link a new story is written for: the one asked for if it is live, else the project's first live link. */
async function linkForNewStory(db: Database, projectId: string, linkId: string | undefined): Promise<string> {
  const live = await liveLinkIds(db, projectId);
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

/** Adds an epic after the project's others. Its title is the caller's, already defaulted from Jira when none was typed. */
export async function addScenarioGroup(
  prisma: PrismaClient,
  viewerOid: string,
  projectId: string,
  input: Omit<AddScenarioGroupInput, "title"> & { title: string }
): Promise<{ id: string }> {
  writable(await teamProject(prisma, viewerOid, projectId));
  return await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM feedback_project WHERE id = ${projectId}::uuid FOR UPDATE`;
    const count = await tx.feedbackScenarioGroup.count({ where: { projectId } });
    if (count >= MAX_SCENARIO_GROUPS) {
      throw new HttpError(400, `at most ${MAX_SCENARIO_GROUPS} epics`);
    }
    const created = await tx.feedbackScenarioGroup.create({
      data: { projectId, title: input.title, jiraKey: input.jiraKey ?? null, position: count },
      select: { id: true }
    });
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
    return created;
  });
}

/** An epic's own details, for the page and the Jira import to start from. */
export async function scenarioGroupDetails(db: Database, viewerOid: string, id: string): Promise<{ projectId: string; title: string; jiraKey: string | null }> {
  await editableGroup(db, viewerOid, id);
  return await db.feedbackScenarioGroup.findUniqueOrThrow({ where: { id }, select: { projectId: true, title: true, jiraKey: true } });
}

export async function renameScenarioGroup(prisma: PrismaClient, viewerOid: string, id: string, title: string): Promise<void> {
  const { projectId } = await editableGroup(prisma, viewerOid, id);
  await whileThere(() =>
    prisma.$transaction(async (tx) => {
      await tx.feedbackScenarioGroup.update({ where: { id }, data: { title, updatedAt: new Date() } });
      await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
    })
  );
}

/** Deletes an epic and the stories in it; the threads and recordings made on those stay, no longer on one. */
export async function deleteScenarioGroup(prisma: PrismaClient, viewerOid: string, id: string): Promise<void> {
  const { projectId } = await editableGroup(prisma, viewerOid, id);
  await whileThere(() =>
    prisma.$transaction(async (tx) => {
      await tx.feedbackScenarioGroup.delete({ where: { id } });
      await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
    })
  );
}

/** Moves an epic one place up or down the project's, and answers whether it moved. */
export async function moveScenarioGroup(prisma: PrismaClient, viewerOid: string, id: string, direction: "up" | "down"): Promise<boolean> {
  const { projectId } = await editableGroup(prisma, viewerOid, id);
  return await whileThere(() =>
    prisma.$transaction(async (tx) => {
      const siblings = await tx.feedbackScenarioGroup.findMany({ where: { projectId }, select: { id: true, position: true }, orderBy: [...GROUP_ORDER] });
      const from = siblings.findIndex((sibling) => sibling.id === id);
      const to = direction === "up" ? from - 1 : from + 1;
      if (from === -1 || to < 0 || to >= siblings.length) {
        return false;
      }
      const order = siblings.map((sibling) => sibling.id);
      [order[from], order[to]] = [order[to] as string, order[from] as string];
      for (const [position, groupId] of order.entries()) {
        if (siblings.find((sibling) => sibling.id === groupId)?.position !== position) {
          await tx.feedbackScenarioGroup.update({ where: { id: groupId }, data: { position } });
        }
      }
      await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
      return true;
    })
  );
}

export interface NewStory extends Omit<AddScenarioInput, "linkId"> {
  linkId?: string | undefined;
}

/**
 * Adds stories to the end of an epic, each on the project's first live link unless it names another. A story whose
 * Jira key the project already has is left as it is and counted as skipped, so importing an epic's stories again adds
 * only the new ones. All or none: a limit reached refuses the lot.
 */
export async function addScenarios(
  prisma: PrismaClient,
  viewerOid: string,
  groupId: string,
  stories: readonly NewStory[]
): Promise<{ added: number; skipped: number }> {
  const { projectId } = await editableGroup(prisma, viewerOid, groupId);
  return await whileThere(() =>
    prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM feedback_project WHERE id = ${projectId}::uuid FOR UPDATE`;
      const present = new Set(
        (await tx.feedbackScenario.findMany({ where: { group: { projectId }, jiraKey: { not: null } }, select: { jiraKey: true } })).map((row) => row.jiraKey)
      );
      const fresh = stories.filter((story, index) => {
        if (story.jiraKey === undefined) {
          return true;
        }
        const first = stories.findIndex((other) => other.jiraKey === story.jiraKey) === index;
        return first && !present.has(story.jiraKey);
      });
      if (fresh.length > 0) {
        const inGroup = await tx.feedbackScenario.count({ where: { groupId } });
        if (inGroup + fresh.length > MAX_SCENARIOS_PER_GROUP) {
          throw new HttpError(400, `at most ${MAX_SCENARIOS_PER_GROUP} stories in an epic`);
        }
        if ((await tx.feedbackScenario.count({ where: { group: { projectId } } })) + fresh.length > MAX_SCENARIOS_PER_PROJECT) {
          throw new HttpError(400, `at most ${MAX_SCENARIOS_PER_PROJECT} stories in all`);
        }
        const last = await tx.feedbackScenario.findFirst({ where: { groupId }, select: { position: true }, orderBy: { position: "desc" } });
        let position = (last?.position ?? -1) + 1;
        for (const story of fresh) {
          await tx.feedbackScenario.create({
            data: {
              groupId,
              linkId: await linkForNewStory(tx, projectId, story.linkId),
              title: story.title,
              jiraKey: story.jiraKey ?? null,
              story: story.story,
              background: story.background ?? "",
              acceptanceCriteria: json(story.acceptanceCriteria ?? []),
              recipe: story.recipe === undefined ? undefined : json(story.recipe),
              position: position++
            }
          });
        }
        await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
      }
      return { added: fresh.length, skipped: stories.length - fresh.length };
    })
  );
}
