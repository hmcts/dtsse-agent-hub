import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import { open, seal } from "../auth/sealed.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import { projectSecrets, requiredSessionSecret } from "./scenario-run-store.ts";
import type { RunnerCookie, RunOutcome } from "./scenario-runner-client.ts";
import type { AcceptanceCriterion } from "./scenario-store.ts";
import { runRecipe, type TestableScenario } from "./scenario-test.ts";
import type { ScenarioRecipe } from "./schemas.ts";
import { openFeedbackLink } from "./store.ts";

/**
 * A reviewer working through a scenario: the stories written for their link, and the runs that set each one up. A run
 * is made for one reviewer, runs the recipe on the runner while its steps are recorded for the page to poll, and
 * keeps the cookies it ends with sealed until the viewer hands them to that reviewer's browser, once.
 */

export type ScenarioRunStatus = "queued" | "running" | "ready" | "failed" | "consumed";

/** A run still queued or running this long after it began is one whose pod went away, and no longer holds its reviewer's place. */
export const STALE_RUN_MS = 2 * 60_000;

/** How long a finished run's cookies may wait to be handed over. */
export const RUN_COOKIES_SECONDS = 10 * 60;

const MAX_RUN_ERROR = 2_000;
const NO_SCENARIO = "that scenario is not there";
const NO_RUN = "that run is not there";
const STALE_ERROR = "the run did not finish";
const UNEXPECTED_ERROR = "the scenario could not be run";

export interface ReviewerScenario {
  id: string;
  title: string;
  jiraKey: string | null;
  story: string;
  background: string;
  acceptanceCriteria: AcceptanceCriterion[];
}

export interface ReviewerScenarioGroup {
  id: string;
  title: string;
  jiraKey: string | null;
  scenarios: ReviewerScenario[];
}

export interface ScenarioRunView {
  id: string;
  scenarioId: string;
  status: ScenarioRunStatus;
  /** The label of each step begun, in order. */
  steps: string[];
  stepCount: number;
  error: string | null;
}

/** What the viewer sets in the reviewer's browser. */
export interface RunCookies {
  startPath: string;
  cookies: RunnerCookie[];
  signInCookies: Record<string, RunnerCookie[]>;
}

export interface StartedRun {
  id: string;
  scenario: TestableScenario;
  sessionSecret: string;
}

interface Progress {
  stepCount: number;
  labels: string[];
}

function keyFor(secret: string): string {
  return `${secret}\u0000agent-hub:scenario-run`;
}

async function sealRunCookies(runId: string, result: RunCookies, secret: string, now: Date): Promise<string> {
  return await seal({ purpose: "scenario-run", runId, ...result }, keyFor(secret), RUN_COOKIES_SECONDS, now);
}

async function openRunCookies(sealed: string, runId: string, secret: string): Promise<RunCookies | undefined> {
  const payload = await open(sealed, keyFor(secret));
  if (payload?.purpose !== "scenario-run" || payload.runId !== runId || typeof payload.startPath !== "string") {
    return undefined;
  }
  return { startPath: payload.startPath, cookies: payload.cookies as RunnerCookie[], signInCookies: payload.signInCookies as Record<string, RunnerCookie[]> };
}

/** The criteria column as the import's schema wrote it. */
const criteriaOf = (value: unknown): AcceptanceCriterion[] => value as AcceptanceCriterion[];

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

/** The groups of scenarios written for the link a token names, each with the scenarios of that link only, by position. */
export async function listReviewerScenarios(db: Database, viewerOid: string, token: string): Promise<ReviewerScenarioGroup[]> {
  const { link } = await openFeedbackLink(db, viewerOid, token);
  const groups = await db.feedbackScenarioGroup.findMany({
    where: { projectId: link.projectId, scenarios: { some: { linkId: link.id } } },
    select: {
      id: true,
      title: true,
      jiraKey: true,
      scenarios: {
        where: { linkId: link.id },
        select: { id: true, title: true, jiraKey: true, story: true, background: true, acceptanceCriteria: true },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      }
    },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }]
  });
  return groups.map((group) => ({
    ...group,
    scenarios: group.scenarios.map((scenario) => ({ ...scenario, acceptanceCriteria: criteriaOf(scenario.acceptanceCriteria) }))
  }));
}

/**
 * Makes the run of one of the link's scenarios for the viewer, refusing a second while one is running. A run that has
 * been going longer than `STALE_RUN_MS` is marked failed instead, so a pod that died mid-run does not lock its
 * reviewer out. One writer per reviewer at a time, so two tabs cannot both pass the check.
 */
export async function startScenarioRun(
  prisma: PrismaClient,
  viewerOid: string,
  token: string,
  scenarioId: string,
  now: Date = new Date()
): Promise<StartedRun> {
  const { link } = await openFeedbackLink(prisma, viewerOid, token);
  const row = isUuid(scenarioId) ? await prisma.feedbackScenario.findFirst({ where: { id: scenarioId, linkId: link.id }, select: { recipe: true } }) : null;
  if (row === null) {
    throw new HttpError(404, NO_SCENARIO);
  }
  const sessionSecret = requiredSessionSecret();
  const recipe = row.recipe as ScenarioRecipe;
  const secrets = await projectSecrets(prisma, link.projectId);
  const progress: Progress = { stepCount: recipe.steps.length, labels: [] };
  const id = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('feedback_scenario_run'), hashtext(${viewerOid}))`;
    await tx.feedbackScenarioRun.updateMany({
      where: { reviewerOid: viewerOid, status: { in: ["queued", "running"] }, startedAt: { lt: new Date(now.getTime() - STALE_RUN_MS) } },
      data: { status: "failed", error: STALE_ERROR, finishedAt: now }
    });
    const active = await tx.feedbackScenarioRun.count({ where: { reviewerOid: viewerOid, status: { in: ["queued", "running"] } } });
    if (active > 0) {
      throw new HttpError(409, "you already have a scenario being set up; wait for it to finish");
    }
    const created = await tx.feedbackScenarioRun.create({
      data: { scenarioId, linkId: link.id, reviewerOid: viewerOid, status: "queued", progress: json(progress), startedAt: now },
      select: { id: true }
    });
    return created.id;
  });
  return { id, scenario: { recipe, target: link.origin, secrets }, sessionSecret };
}

export interface ExecuteOverrides {
  run: typeof runRecipe;
  now: () => Date;
}

/**
 * Runs a started run's recipe, recording each step as it begins and how it ended. Never throws: whatever stops the run
 * is the run's error, which the page polling it shows. Only a run still running is changed, so one the stale check
 * already failed stays failed.
 */
export async function executeScenarioRun(prisma: PrismaClient, run: StartedRun, overrides: Partial<ExecuteOverrides> = {}): Promise<void> {
  const { run: execute = runRecipe, now = () => new Date() } = overrides;
  const progress: Progress = { stepCount: run.scenario.recipe.steps.length, labels: [] };
  const where = { id: run.id, status: "running" } as const;
  let writing: Promise<unknown> = prisma.feedbackScenarioRun
    .updateMany({ where: { id: run.id, status: "queued" }, data: { status: "running" } })
    .catch(() => undefined);
  const onProgress = ({ index, label }: { index: number; label: string }) => {
    progress.labels = [...progress.labels.slice(0, index), label];
    const snapshot = json(progress);
    writing = writing.then(() => prisma.feedbackScenarioRun.updateMany({ where, data: { progress: snapshot } })).catch(() => undefined);
  };
  let outcome: RunOutcome;
  try {
    outcome = await execute(run.scenario, onProgress);
  } catch (error) {
    outcome = { status: "failed", index: null, error: error instanceof HttpError ? error.message : UNEXPECTED_ERROR };
  }
  await writing;
  const finishedAt = now();
  try {
    if (outcome.status === "done") {
      const { startPath, cookies, signInCookies } = outcome;
      const sealed = await sealRunCookies(run.id, { startPath, cookies, signInCookies }, run.sessionSecret, finishedAt);
      await prisma.feedbackScenarioRun.updateMany({ where, data: { status: "ready", cookies: sealed, finishedAt } });
    } else {
      await prisma.feedbackScenarioRun.updateMany({ where, data: { status: "failed", error: outcome.error.slice(0, MAX_RUN_ERROR), finishedAt } });
    }
  } catch {
    await prisma.feedbackScenarioRun.updateMany({ where, data: { status: "failed", error: UNEXPECTED_ERROR, finishedAt } }).catch(() => undefined);
  }
}

/** One of the viewer's own runs on the link, as the page polling it reads it. A stale one reads, and is left, as failed. */
export async function getScenarioRun(prisma: PrismaClient, viewerOid: string, token: string, runId: string, now: Date = new Date()): Promise<ScenarioRunView> {
  const { link } = await openFeedbackLink(prisma, viewerOid, token);
  const row = isUuid(runId)
    ? await prisma.feedbackScenarioRun.findFirst({
        where: { id: runId, linkId: link.id, reviewerOid: viewerOid },
        select: { id: true, scenarioId: true, status: true, progress: true, error: true, startedAt: true }
      })
    : null;
  if (row === null) {
    throw new HttpError(404, NO_RUN);
  }
  let { status, error } = row;
  if ((status === "queued" || status === "running") && row.startedAt.getTime() < now.getTime() - STALE_RUN_MS) {
    await prisma.feedbackScenarioRun.updateMany({
      where: { id: row.id, status: { in: ["queued", "running"] } },
      data: { status: "failed", error: STALE_ERROR, finishedAt: now }
    });
    status = "failed";
    error = STALE_ERROR;
  }
  const progress = row.progress as Partial<Progress>;
  return {
    id: row.id,
    scenarioId: row.scenarioId,
    status: status as ScenarioRunStatus,
    steps: progress.labels ?? [],
    stepCount: progress.stepCount ?? 0,
    error
  };
}

/**
 * Takes the cookies of the oid's own ready run on the link a token names, once: the first call marks the run consumed
 * and clears what it held, and any later call, a run that expired, or one of someone else's or another link's, gets
 * nothing.
 */
export async function consumeScenarioRun(
  prisma: PrismaClient,
  request: { token: string; runId: string; oid: string; sessionSecret: string },
  now: Date = new Date()
): Promise<RunCookies | undefined> {
  const { token, runId, oid, sessionSecret } = request;
  if (!isUuid(runId)) {
    return undefined;
  }
  const row = await prisma.feedbackScenarioRun.findFirst({
    where: {
      id: runId,
      reviewerOid: oid,
      status: "ready",
      finishedAt: { gte: new Date(now.getTime() - RUN_COOKIES_SECONDS * 1000) },
      scenario: { link: { token } }
    },
    select: { cookies: true }
  });
  const result = row?.cookies ? await openRunCookies(row.cookies, runId, sessionSecret) : undefined;
  if (result === undefined) {
    return undefined;
  }
  const { count } = await prisma.feedbackScenarioRun.updateMany({ where: { id: runId, status: "ready" }, data: { status: "consumed", cookies: null } });
  return count === 1 ? result : undefined;
}
