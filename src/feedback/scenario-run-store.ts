import { canEditFeedbackScenarios } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import { sessionSecret } from "../auth/settings.ts";
import { notify } from "../realtime/notify.ts";
import type { Database, PrismaClient } from "../store/prisma.ts";
import { MAX_SECRETS_PER_PROJECT, openScenarioSecrets, sealScenarioSecrets } from "./scenario-secrets.ts";
import type { ScenarioTestResult, TestableScenario } from "./scenario-test.ts";
import type { ScenarioRecipe } from "./schemas.ts";
import { teamProject } from "./store.ts";

/**
 * What trying a scenario needs from Postgres and what it leaves there: the recipe with its link's origin and the
 * project's secrets, the outcome of the last try, and the secrets themselves. Only the project's team may do any of it.
 */

const NO_EDIT = "only the project's team can change or try its scenarios";
const NO_SCENARIO = "that scenario is not there";
const NO_SET_UP = "this story has no set-up yet";
const ARCHIVED = "that project is archived";
const NO_SECRET = "SESSION_SECRET is not set on this deployment, so secrets cannot be kept";

/** The longest error a try keeps; what a run reports can be a whole browser failure. */
export const MAX_RUN_ERROR = 2_000;

function teamMayEdit(access: Parameters<typeof canEditFeedbackScenarios>[0], archivedAt: Date | null): void {
  if (!canEditFeedbackScenarios(access)) {
    throw new HttpError(403, NO_EDIT);
  }
  if (archivedAt !== null) {
    throw new HttpError(409, ARCHIVED);
  }
}

export function requiredSessionSecret(): string {
  const secret = sessionSecret();
  if (secret === undefined) {
    throw new HttpError(503, NO_SECRET);
  }
  return secret;
}

export async function projectSecrets(db: Database, projectId: string): Promise<Record<string, string>> {
  const row = await db.feedbackProject.findUniqueOrThrow({ where: { id: projectId }, select: { scenarioSecrets: true } });
  const secret = sessionSecret();
  return row.scenarioSecrets === null || secret === undefined ? {} : await openScenarioSecrets(row.scenarioSecrets, secret);
}

/** The scenario a team member may try: its recipe, the origin of its link and its project's secrets. */
export async function scenarioForTest(db: Database, viewerOid: string, scenarioId: string): Promise<TestableScenario & { projectId: string }> {
  const row = isUuid(scenarioId)
    ? await db.feedbackScenario.findUnique({
        where: { id: scenarioId },
        select: {
          recipe: true,
          link: { select: { origin: true, revokedAt: true } },
          group: { select: { projectId: true, project: { select: { signInOrigins: true } } } }
        }
      })
    : null;
  if (row === null) {
    throw new HttpError(404, NO_SCENARIO);
  }
  const { projectId, project } = row.group;
  const team = await teamProject(db, viewerOid, projectId);
  teamMayEdit(team.access, team.project.archivedAt);
  if (row.link.revokedAt !== null) {
    throw new HttpError(409, "that scenario's link has been revoked");
  }
  if (row.recipe === null) {
    throw new HttpError(409, NO_SET_UP);
  }
  return {
    projectId,
    recipe: row.recipe as ScenarioRecipe,
    target: row.link.origin,
    signInOrigins: project.signInOrigins,
    secrets: await projectSecrets(db, projectId)
  };
}

/** Keeps how the last try went, for the Scenarios page to show. */
export async function recordScenarioTest(prisma: PrismaClient, projectId: string, scenarioId: string, result: ScenarioTestResult): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.feedbackScenario.updateMany({
      where: { id: scenarioId },
      data: { lastRunStatus: result.status, lastRunAt: new Date(), lastRunError: result.error === null ? null : result.error.slice(0, MAX_RUN_ERROR) }
    });
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
  });
}

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The names of the project's secrets, sorted, for anyone on its team; never a value. */
export async function listScenarioSecretNames(db: Database, viewerOid: string, projectId: string): Promise<string[]> {
  await teamProject(db, viewerOid, projectId);
  return Object.keys(await projectSecrets(db, projectId)).sort(byCodePoint);
}

/** Sets a secret, or clears it when `value` is null. One writer at a time, so two changes do not undo each other. */
export async function changeScenarioSecret(prisma: PrismaClient, viewerOid: string, projectId: string, name: string, value: string | null): Promise<string[]> {
  const team = await teamProject(prisma, viewerOid, projectId);
  teamMayEdit(team.access, team.project.archivedAt);
  const secret = requiredSessionSecret();
  return await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM feedback_project WHERE id = ${projectId}::uuid FOR UPDATE`;
    // A Map, because a name such as `__proto__` is allowed and a plain object would drop it.
    const secrets = new Map(Object.entries(await projectSecrets(tx, projectId)));
    if (value === null) {
      secrets.delete(name);
    } else if (!secrets.has(name) && secrets.size >= MAX_SECRETS_PER_PROJECT) {
      throw new HttpError(400, `at most ${MAX_SECRETS_PER_PROJECT} secrets in a project`);
    } else {
      secrets.set(name, value);
    }
    await tx.feedbackProject.update({
      where: { id: projectId },
      data: { scenarioSecrets: secrets.size === 0 ? null : await sealScenarioSecrets(Object.fromEntries(secrets), secret) }
    });
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
    return [...secrets.keys()].sort(byCodePoint);
  });
}
