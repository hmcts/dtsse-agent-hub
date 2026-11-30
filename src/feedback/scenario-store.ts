import { canEditFeedbackScenarios, canViewFeedbackScenario } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import { notify } from "../realtime/notify.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import type { ScenarioImportInput, ScenarioRecipe, UpdateScenarioInput } from "./schemas.ts";
import { openFeedbackLink, type TeamProject, teamProject } from "./store.ts";

/**
 * A project's scenarios: groups of user stories, each with the recipe that sets its case up and the link's prototype
 * it is worked through on. The team writes them, by importing a file and then editing a scenario at a time; who may is
 * `canEditFeedbackScenarios`, and a reviewer reads those written for their own link (`canViewFeedbackScenario`).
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
  recipe: ScenarioRecipe;
  startPath: string;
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
  startPath: true,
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
  startPath: string;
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
    recipe: recipe as ScenarioRecipe,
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

/** The scenarios written for the link a token names, which is all a reviewer holding it may read; the team reads that link's too. */
export async function listScenariosForLink(db: Database, viewerOid: string, token: string): Promise<ScenarioView[]> {
  const { link, access } = await openFeedbackLink(db, viewerOid, token);
  const rows = await db.feedbackScenario.findMany({
    where: { linkId: link.id },
    select: SCENARIO_SELECT,
    orderBy: [{ group: { position: "asc" } }, ...SCENARIO_ORDER]
  });
  return rows.filter((row) => canViewFeedbackScenario(access, link.id, row)).map(scenarioView);
}

/**
 * Replaces every group and scenario of the project with the import's. A scenario's `linkLabel` names one of the
 * project's live links; without one it is written for the first. Refused whole, with nothing changed, for a label no
 * live link has. Answers the project's groups as they now are.
 */
export async function replaceScenarios(prisma: PrismaClient, viewerOid: string, projectId: string, input: ScenarioImportInput): Promise<ScenarioGroupView[]> {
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
      const found = links.find((link) => link.label === label);
      if (found === undefined) {
        throw new HttpError(400, `${where}: no live link is labelled "${label}"`);
      }
      return found.id;
    };
    const groups = input.groups.map((group, groupIndex) => ({
      group,
      groupIndex,
      links: group.scenarios.map((scenario, index) => linkFor(scenario.linkLabel, `groups.${groupIndex}.scenarios.${index}.linkLabel`))
    }));
    await tx.feedbackScenarioGroup.deleteMany({ where: { projectId } });
    for (const { group, groupIndex, links: linkIds } of groups) {
      const { id: groupId } = await tx.feedbackScenarioGroup.create({
        data: { projectId, title: group.title, jiraKey: group.jiraKey, position: groupIndex },
        select: { id: true }
      });
      await tx.feedbackScenario.createMany({
        data: group.scenarios.map((scenario, index) => ({
          groupId,
          linkId: linkIds[index] as string,
          title: scenario.title,
          jiraKey: scenario.jiraKey,
          story: scenario.story,
          background: scenario.background,
          acceptanceCriteria: json(scenario.acceptanceCriteria),
          recipe: json(scenario.recipe),
          startPath: scenario.startPath,
          position: index
        }))
      });
    }
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
  });
  return await listScenarioGroups(prisma, viewerOid, projectId);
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
  return await prisma.$transaction(async (tx) => {
    const row = await tx.feedbackScenario.update({
      where: { id },
      data: {
        title: patch.title,
        jiraKey: patch.jiraKey,
        story: patch.story,
        background: patch.background,
        acceptanceCriteria: patch.acceptanceCriteria === undefined ? undefined : json(patch.acceptanceCriteria),
        startPath: patch.startPath,
        recipe: patch.recipe === undefined ? undefined : json(patch.recipe),
        updatedAt: new Date()
      },
      select: SCENARIO_SELECT
    });
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
    return scenarioView(row);
  });
}

/** Deletes a scenario; the threads and recordings made on it stay, no longer on one. */
export async function deleteScenario(prisma: PrismaClient, viewerOid: string, id: string): Promise<void> {
  const { projectId } = await editableScenario(prisma, viewerOid, id);
  await prisma.$transaction(async (tx) => {
    await tx.feedbackScenario.delete({ where: { id } });
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
  });
}

/** Moves a scenario one place up or down its group, and answers whether it moved: the first cannot go up, nor the last down. */
export async function moveScenario(prisma: PrismaClient, viewerOid: string, id: string, direction: "up" | "down"): Promise<boolean> {
  const { projectId, groupId } = await editableScenario(prisma, viewerOid, id);
  return await prisma.$transaction(async (tx) => {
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
  });
}
