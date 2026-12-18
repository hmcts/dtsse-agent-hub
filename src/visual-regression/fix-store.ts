import { canRequestVisualRegressionFix } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import type { Database, PrismaClient } from "../store/prisma.ts";
import { runPrefix, visualRegressionBlobs } from "./blob.ts";
import {
  canAskAgain,
  FIX_DEFAULT_BRANCH,
  FIX_STATES,
  type FixState,
  type FixTarget,
  fixBranch,
  fixTargetsFile,
  isSettled,
  type PullRef,
  settle
} from "./fix.ts";
import { type FixGitHub, fixGitHub } from "./fix-github.ts";
import { getRun } from "./run-store.ts";
import { announceVerification, teamVerification, type VerificationPerson } from "./store.ts";

/**
 * The draft pull requests a check's page offers and the ones asked for. What a check found to fix is the runner's
 * `fix/targets.json`; what was asked for is a `visual_regression_fix` row per target; how each went is read back from
 * GitHub while it is unsettled, and kept once it is.
 */

export interface FixView {
  state: FixState;
  /** The findings asked for; empty when it was every one of the target's. */
  findingIds: string[];
  requestedBy: VerificationPerson;
  requestedAt: string;
  workflowUrl: string | null;
  pr: PullRef | null;
}

export interface FixTargetView extends FixTarget {
  fix: FixView | null;
  /** A fix pull request open from another run that already covers this target, which another would only repeat. */
  openPull: PullRef | null;
  /** Whether the viewer may ask for a fix of it now. */
  canAsk: boolean;
}

export interface RunFixes {
  /** Whether this deployment can start fixes: without the GitHub App, the page says so rather than offering them. */
  setUp: boolean;
  /** What went wrong reading GitHub, when it did; the states shown are the last ones kept. */
  problem: string | null;
  targets: FixTargetView[];
}

export interface FixDeps {
  github?: () => Promise<FixGitHub | undefined>;
  readTargets?: (verificationId: string, runId: string) => Promise<FixTarget[] | null>;
}

const FIXABLE_STATUSES = new Set(["passed", "differs"]);

/** What a check's page shows of its fixes, or `null` for a run that has none to offer: a baseline, or a check still going. */
export async function listRunFixes(db: Database, viewerOid: string, verificationId: string, runId: string, deps: FixDeps = {}): Promise<RunFixes | null> {
  const run = await getRun(db, viewerOid, verificationId, runId);
  if (run.kind !== "check" || !FIXABLE_STATUSES.has(run.status)) {
    return null;
  }
  const targets = await (deps.readTargets ?? readFixTargets)(verificationId, runId);
  if (targets === null || !targets.length) {
    return null;
  }
  const { access } = await teamVerification(db, viewerOid, verificationId);
  const github = await loadGitHub(deps);
  let problem = github.problem;
  let rows = await fixRows(db, runId);

  let openPulls: (PullRef & { targets: string[] })[] = [];
  if (github.client !== undefined) {
    try {
      openPulls = await github.client.openFixPulls();
      rows = await refresh(db, github.client, verificationId, runId, rows, targets, openPulls);
    } catch (error) {
      problem = `GitHub could not be read, so these may be out of date: ${messageOf(error)}`;
    }
  }

  const byTarget = new Map(rows.map((row) => [row.target, row]));
  return {
    setUp: github.client !== undefined,
    problem,
    targets: targets.map((target) => {
      const row = byTarget.get(target.id);
      const fix = row === undefined ? null : viewOf(row);
      const openPull = openFor(openPulls, target.id, fix?.pr ?? null);
      return {
        ...target,
        fix,
        openPull,
        canAsk: github.client !== undefined && canRequestVisualRegressionFix(access) && canAskAgain(fix?.state) && openPull === null
      };
    })
  };
}

/**
 * Starts the workflow for one target's ticked findings. The row is claimed before GitHub is called, so two people
 * pressing at once start one fix; it is let go again if GitHub refuses.
 */
export async function requestFix(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  runId: string,
  input: { target: string; findingIds: readonly string[] },
  deps: FixDeps = {}
): Promise<FixView> {
  const run = await getRun(prisma, viewerOid, verificationId, runId);
  const { access } = await teamVerification(prisma, viewerOid, verificationId);
  if (!canRequestVisualRegressionFix(access)) {
    throw new HttpError(403, "only the verification's team can ask for a fix");
  }
  if (run.kind !== "check" || !FIXABLE_STATUSES.has(run.status)) {
    throw new HttpError(409, "only a check that ran to the end has differences to fix");
  }
  const targets = (await (deps.readTargets ?? readFixTargets)(verificationId, runId)) ?? [];
  const target = targets.find((t) => t.id === input.target);
  if (target === undefined) {
    throw new HttpError(404, `this check found nothing to fix on ${input.target}`);
  }
  const findingIds = chosenFindings(target, input.findingIds);
  const { client } = await loadGitHub(deps);
  if (client === undefined) {
    throw new HttpError(503, "this deployment cannot start fixes: it has no GitHub App for cath-service");
  }
  const open = openFor(await client.openFixPulls(), target.id, null);
  if (open !== null) {
    throw new HttpError(409, `#${open.number} already fixes ${target.label}: merge or close it first`);
  }

  const previous = await prisma.visualRegressionFix.findUnique({ where: { runId_target: { runId, target: target.id } }, select: { state: true } });
  const claim = {
    findingIds,
    requestedByOid: viewerOid,
    baseBranch: FIX_DEFAULT_BRANCH,
    state: "requested",
    workflowRunId: null,
    workflowUrl: null,
    prNumber: null,
    prUrl: null
  };
  if (previous === null) {
    await prisma.visualRegressionFix.create({ data: { runId, target: target.id, ...claim } }).catch((error: unknown) => {
      throw (error as { code?: unknown }).code === "P2002" ? alreadyAsked(target) : error;
    });
  } else {
    const claimed = await prisma.visualRegressionFix.updateMany({
      where: { runId, target: target.id, state: { in: ["no-fix", "failed"] } },
      data: { ...claim, requestedAt: new Date(), updatedAt: new Date() }
    });
    if (claimed.count !== 1) {
      throw alreadyAsked(target);
    }
  }

  let started: { workflowRunId: number; url: string };
  try {
    started = await client.dispatch({
      "verification-id": verificationId,
      "run-id": runId,
      target: target.id,
      findings: findingIds.join(","),
      "base-branch": FIX_DEFAULT_BRANCH
    });
  } catch (error) {
    await prisma.visualRegressionFix.delete({ where: { runId_target: { runId, target: target.id } } });
    throw new HttpError(502, messageOf(error));
  }
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.visualRegressionFix.update({
      where: { runId_target: { runId, target: target.id } },
      data: { state: "running", workflowRunId: BigInt(started.workflowRunId), workflowUrl: started.url, updatedAt: new Date() },
      select: FIX_SELECT
    });
    await announceVerification(tx, verificationId);
    return updated;
  });
  return viewOf(row);
}

/**
 * The ticked findings to send: none means all of them, and an id the target does not have is refused, so a stale page
 * cannot ask for something the bundle no longer holds.
 */
function chosenFindings(fixTarget: FixTarget, ids: readonly string[]): string[] {
  const known = new Set(fixTarget.findings.map((f) => f.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) {
    throw new HttpError(400, `${fixTarget.label} has no finding ${unknown.join(", ")}`);
  }
  const unique = [...new Set(ids)];
  return unique.length === known.size ? [] : unique;
}

/** `fix/targets.json` from the run's folder, or `null` when the check left none. */
export async function readFixTargets(verificationId: string, runId: string): Promise<FixTarget[] | null> {
  const blobs = visualRegressionBlobs();
  if (blobs === undefined) {
    return null;
  }
  const response = await fetch(await blobs.readUrl(`${runPrefix(verificationId, runId)}fix/targets.json`), { signal: AbortSignal.timeout(15_000) });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`the check's fix targets could not be read (${response.status})`);
  }
  return fixTargetsFile.parse(await response.json()).targets;
}

const FIX_SELECT = {
  target: true,
  findingIds: true,
  state: true,
  workflowRunId: true,
  workflowUrl: true,
  prNumber: true,
  prUrl: true,
  requestedAt: true,
  requestedBy: { select: { oid: true, name: true, email: true } }
} as const;

type FixRow = Awaited<ReturnType<typeof fixRows>>[number];

async function fixRows(db: Database, runId: string) {
  return await db.visualRegressionFix.findMany({ where: { runId }, select: FIX_SELECT, orderBy: { target: "asc" } });
}

async function loadGitHub(deps: FixDeps): Promise<{ client: FixGitHub | undefined; problem: string | null }> {
  try {
    return { client: await (deps.github ?? fixGitHub)(), problem: null };
  } catch (error) {
    return { client: undefined, problem: `the GitHub App's secrets could not be read: ${messageOf(error)}` };
  }
}

/** Reads each unsettled fix's workflow run and branch, and keeps any that has changed. */
async function refresh(
  db: Database,
  github: FixGitHub,
  verificationId: string,
  runId: string,
  rows: FixRow[],
  targets: readonly FixTarget[],
  openPulls: readonly (PullRef & { targets: string[] })[]
): Promise<FixRow[]> {
  const slugs = new Map(targets.map((target) => [target.id, target.slug]));
  let changed = false;
  for (const row of rows) {
    const state = storedState(row.state);
    const slug = slugs.get(row.target);
    if (isSettled(state) || row.workflowRunId === null || slug === undefined) {
      continue;
    }
    const [workflowRun, pull] = await Promise.all([github.workflowRun(Number(row.workflowRunId)), github.pullOnBranch(fixBranch(slug, runId))]);
    const next = settle(workflowRun, pull, openFor(openPulls, row.target, null));
    if (next.state !== state || next.pr?.number !== (row.prNumber ?? undefined)) {
      await db.visualRegressionFix.update({
        where: { runId_target: { runId, target: row.target } },
        data: { state: next.state, prNumber: next.pr?.number ?? null, prUrl: next.pr?.url ?? null, updatedAt: new Date() }
      });
      changed = true;
    }
  }
  if (!changed) {
    return rows;
  }
  await announceVerification(db, verificationId);
  return await fixRows(db, runId);
}

function openFor(openPulls: readonly (PullRef & { targets: string[] })[], target: string, own: PullRef | null): PullRef | null {
  const pull = openPulls.find((p) => p.targets.includes(target) && p.number !== own?.number);
  return pull === undefined ? null : { number: pull.number, url: pull.url };
}

function viewOf(row: FixRow): FixView {
  return {
    state: storedState(row.state),
    findingIds: row.findingIds,
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt.toISOString(),
    workflowUrl: row.workflowUrl,
    pr: row.prNumber === null || row.prUrl === null ? null : { number: row.prNumber, url: row.prUrl }
  };
}

function storedState(state: string): FixState {
  if (!(FIX_STATES as readonly string[]).includes(state)) {
    throw new Error(`a fix holds a state this build does not know: ${state}`);
  }
  return state as FixState;
}

function alreadyAsked(target: FixTarget): HttpError {
  return new HttpError(409, `a fix of ${target.label} has already been asked for`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
