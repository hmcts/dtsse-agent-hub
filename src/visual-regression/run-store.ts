import { canCancelVisualRegressionRun, canStartVisualRegressionRun } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import { orchestratorLeaseSeconds } from "../virtual-agents/settings.ts";
import { takeLease } from "../virtual-agents/store.ts";
import { MAX_RUN_LOG, MAX_RUNS_LISTED } from "./limits.ts";
import { canMove, type EndedStatus, hasEnded, isRunKind, isRunStatus, type RunKind, type RunStatus, runExpiry } from "./run.ts";
import { buildRunSpec, type RunSpec } from "./run-spec.ts";
import { mintRunToken, runTokenMatches } from "./run-token.ts";
import type { StartRunInput } from "./schemas.ts";
import { verificationSetup } from "./setup.ts";
import { runSecrets } from "./setup-store.ts";
import { announceVerification, teamVerification, type VerificationPerson } from "./store.ts";
import { type ReadVaultSecret, readVaultSecret } from "./vault-reader.ts";
import { type Environment, storedVaultSecrets, type VaultUse, vaultOffer, vaultSecretProblems } from "./vault-secrets.ts";
import { isScope, type Scope } from "./verification.ts";

/**
 * Runs of a verification: the team starts and reads them, and the owner or whoever started one cancels it. The
 * orchestrator claims queued runs one at a time per verification and the runner reports how each goes; those calls
 * come with their own credentials, so they take no viewer.
 */

export interface RunProgress {
  phase: string;
  done: number;
  total: number;
}

export interface RunSummary {
  id: string;
  kind: RunKind;
  status: RunStatus;
  startedBy: VerificationPerson;
  referenceUrl: string;
  targetUrl: string;
  scope: Scope;
  scopeValue: string | null;
  setupVersion: number;
  baselineRunId: string | null;
  /** Whether it is the baseline the verification's checks now compare with. */
  currentBaseline: boolean;
  progress: RunProgress | null;
  hasReport: boolean;
  error: string | null;
  cancelRequested: boolean;
  /** Whether the viewer may cancel it now (`canCancelVisualRegressionRun`). */
  cancellable: boolean;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  expiresAt: string | null;
}

export interface RunView extends RunSummary {
  logTail: string;
  summary: unknown;
}

/** A run the orchestrator has claimed, with what it needs to apply its Job. */
export interface ClaimedRun {
  id: string;
  verificationId: string;
  kind: RunKind;
  /** The runner's bearer, which the hub keeps only the hash of and hands out only here. */
  token: string;
}

/** What the runner says when a run ends. */
export interface RunEnd {
  status: EndedStatus;
  summary?: unknown;
  error?: string | null;
  reportPath?: string | null;
  logTail?: string;
}

const RUN_NOT_FOUND = "that run is not there";
const PERSON = { select: { oid: true, name: true, email: true } } as const;

const RUN_SELECT = {
  id: true,
  kind: true,
  status: true,
  referenceUrl: true,
  targetUrl: true,
  scope: true,
  scopeValue: true,
  setupVersion: true,
  baselineRunId: true,
  progress: true,
  reportPath: true,
  error: true,
  cancelRequestedAt: true,
  startedByOid: true,
  createdAt: true,
  startedAt: true,
  endedAt: true,
  expiresAt: true,
  startedBy: PERSON
} as const;

type RunRow = Prisma.VisualRegressionRunGetPayload<{ select: typeof RUN_SELECT }>;

function storedProgress(value: unknown): RunProgress | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { phase, done, total } = value as Record<string, unknown>;
  return typeof phase === "string" && typeof done === "number" && typeof total === "number" ? { phase, done, total } : null;
}

function summaryOf(row: RunRow, viewerOid: string, access: "owner" | "member", baselineRunId: string | null): RunSummary {
  if (!isRunKind(row.kind) || !isRunStatus(row.status) || !isScope(row.scope)) {
    throw new Error(`a run holds a kind, status or scope this build does not know: ${row.kind}, ${row.status}, ${row.scope}`);
  }
  const status = row.status;
  return {
    id: row.id,
    kind: row.kind,
    status,
    startedBy: row.startedBy,
    referenceUrl: row.referenceUrl,
    targetUrl: row.targetUrl,
    scope: row.scope,
    scopeValue: row.scopeValue,
    setupVersion: row.setupVersion,
    baselineRunId: row.baselineRunId,
    currentBaseline: row.id === baselineRunId,
    progress: storedProgress(row.progress),
    hasReport: row.reportPath !== null,
    error: row.error,
    cancelRequested: row.cancelRequestedAt !== null,
    cancellable: !hasEnded(status) && row.cancelRequestedAt === null && canCancelVisualRegressionRun(viewerOid, access, row),
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null
  };
}

async function currentBaseline(db: Database, verificationId: string): Promise<string | null> {
  const row = await db.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { baselineRunId: true } });
  return row.baselineRunId;
}

/**
 * Queues a run. A check needs a baseline to compare with, and either needs a saved set-up; both are taken as they are
 * now, along with the verification's addresses and, unless `input` narrows it, its scope.
 */
export async function startRun(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  input: StartRunInput,
  now: Date = new Date(),
  environment: Environment = process.env
): Promise<RunView> {
  const { verification, access } = await teamVerification(prisma, viewerOid, verificationId);
  if (!canStartVisualRegressionRun(access)) {
    throw new HttpError(404, RUN_NOT_FOUND);
  }
  if (verification.archivedAt !== null) {
    throw new HttpError(409, "that verification is archived");
  }
  const id = await prisma.$transaction(async (tx) => {
    const current = await tx.visualRegressionVerification.findUniqueOrThrow({
      where: { id: verificationId },
      select: {
        referenceUrl: true,
        targetUrl: true,
        scope: true,
        scopeValue: true,
        setupVersion: true,
        baselineRunId: true,
        signInOrigins: true,
        vaultSecrets: true,
        setup: { select: { content: true } }
      }
    });
    if (current.setupVersion === null) {
      throw new HttpError(409, "save the verification's set-up before starting a run");
    }
    checkVaultUse(
      {
        refs: storedVaultSecrets(current.vaultSecrets),
        setup: current.setup === null ? null : verificationSetup.parse(current.setup.content),
        referenceUrl: current.referenceUrl,
        targetUrl: current.targetUrl,
        signInOrigins: current.signInOrigins
      },
      environment
    );
    if (input.kind === "check" && current.baselineRunId === null) {
      throw new HttpError(409, "record a baseline before checking against it");
    }
    const scope = input.scope ?? { scope: current.scope, scopeValue: current.scopeValue };
    const run = await tx.visualRegressionRun.create({
      data: {
        verificationId,
        kind: input.kind,
        startedByOid: viewerOid,
        referenceUrl: current.referenceUrl,
        targetUrl: current.targetUrl,
        scope: scope.scope,
        scopeValue: scope.scopeValue,
        setupVersion: current.setupVersion,
        baselineRunId: input.kind === "check" ? current.baselineRunId : null,
        createdAt: now,
        updatedAt: now
      },
      select: { id: true }
    });
    await announceVerification(tx, verificationId);
    return run.id;
  });
  return await getRun(prisma, viewerOid, verificationId, id);
}

/** The verification's runs, newest first. */
export async function listRuns(db: Database, viewerOid: string, verificationId: string): Promise<RunSummary[]> {
  const { access } = await teamVerification(db, viewerOid, verificationId);
  const baseline = await currentBaseline(db, verificationId);
  const rows = await db.visualRegressionRun.findMany({
    where: { verificationId },
    select: RUN_SELECT,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: MAX_RUNS_LISTED
  });
  return rows.map((row) => summaryOf(row, viewerOid, access, baseline));
}

/** One run, with the end of its log and what it found. */
export async function getRun(db: Database, viewerOid: string, verificationId: string, runId: string): Promise<RunView> {
  const { access } = await teamVerification(db, viewerOid, verificationId);
  if (!isUuid(runId)) {
    throw new HttpError(404, RUN_NOT_FOUND);
  }
  const row = await db.visualRegressionRun.findFirst({ where: { id: runId, verificationId }, select: { ...RUN_SELECT, logTail: true, summary: true } });
  if (row === null) {
    throw new HttpError(404, RUN_NOT_FOUND);
  }
  return { ...summaryOf(row, viewerOid, access, await currentBaseline(db, verificationId)), logTail: row.logTail, summary: row.summary };
}

/** Where a run's report is, for the team alone: a 404 for anyone else, or while it has none. */
export async function runReportPath(db: Database, viewerOid: string, verificationId: string, runId: string): Promise<string> {
  const run = await getRun(db, viewerOid, verificationId, runId);
  const row = await db.visualRegressionRun.findUniqueOrThrow({ where: { id: run.id }, select: { reportPath: true } });
  if (row.reportPath === null) {
    throw new HttpError(404, "that run has no report");
  }
  return row.reportPath;
}

/**
 * Cancels a run. A queued one ends at once; a running one is asked to stop, and ends once the orchestrator has stopped
 * its Job, which plays clean-up on the way out.
 */
export async function cancelRun(prisma: PrismaClient, viewerOid: string, verificationId: string, runId: string, now: Date = new Date()): Promise<RunView> {
  const run = await getRun(prisma, viewerOid, verificationId, runId);
  const { access } = await teamVerification(prisma, viewerOid, verificationId);
  if (!canCancelVisualRegressionRun(viewerOid, access, { startedByOid: run.startedBy.oid })) {
    throw new HttpError(403, "only the verification's owner or whoever started the run can cancel it");
  }
  if (hasEnded(run.status)) {
    throw new HttpError(409, "that run has ended");
  }
  await prisma.$transaction(async (tx) => {
    const retention = await tx.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { retentionDays: true } });
    const queued = await tx.visualRegressionRun.updateMany({
      where: { id: runId, status: "queued" },
      data: { status: "cancelled", endedAt: now, expiresAt: runExpiry(now, retention.retentionDays), updatedAt: now }
    });
    if (queued.count === 0) {
      await tx.visualRegressionRun.updateMany({
        where: { id: runId, status: "running", cancelRequestedAt: null },
        data: { cancelRequestedAt: now, updatedAt: now }
      });
    }
    await announceVerification(tx, verificationId);
  });
  return await getRun(prisma, viewerOid, verificationId, runId);
}

/**
 * Claims the oldest queued run of each verification that has none running, oldest first and at most `limit`, and
 * marks each running on `cluster`. Only the orchestrator that holds the lease claims, and the unique index on running
 * runs refuses a second turn for a verification should two ever overlap.
 */
export async function claimRuns(prisma: PrismaClient, limit: number, now: Date = new Date(), cluster: string | null = null): Promise<ClaimedRun[]> {
  return await prisma.$transaction(async (tx) => await claimQueued(tx, cluster, limit, now));
}

async function claimQueued(tx: Database, cluster: string | null, limit: number, now: Date): Promise<ClaimedRun[]> {
  const rows = await tx.$queryRaw<{ id: string; verificationId: string; kind: string }[]>`
      WITH next AS (
        SELECT DISTINCT ON (q.verification_id) q.id, q.created_at
          FROM visual_regression_run q
          JOIN visual_regression_verification v ON v.id = q.verification_id
         WHERE q.status = 'queued'
           AND v.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM visual_regression_run x WHERE x.verification_id = q.verification_id AND x.status = 'running')
         ORDER BY q.verification_id, q.created_at, q.id
      ), chosen AS (
        SELECT id FROM next ORDER BY created_at, id LIMIT ${limit}
      )
      UPDATE visual_regression_run r
         SET status = 'running', started_at = ${now}, updated_at = ${now}, cluster = ${cluster}
        FROM chosen
       WHERE r.id = chosen.id AND r.status = 'queued'
      RETURNING r.id::text AS id, r.verification_id::text AS "verificationId", r.kind`;
  for (const verificationId of new Set(rows.map((row) => row.verificationId))) {
    await announceVerification(tx, verificationId);
  }
  const claimed: ClaimedRun[] = [];
  for (const row of rows) {
    if (!isRunKind(row.kind)) {
      throw new Error(`a run holds a kind this build does not know: ${row.kind}`);
    }
    const { token, hash } = mintRunToken();
    await tx.visualRegressionRun.update({ where: { id: row.id }, data: { runTokenHash: hash } });
    claimed.push({ id: row.id, verificationId: row.verificationId, kind: row.kind, token });
  }
  return claimed;
}

/** Records the Job the orchestrator applied for a running run. */
export async function recordRunJob(prisma: PrismaClient, runId: string, jobName: string, now: Date = new Date()): Promise<void> {
  await prisma.visualRegressionRun.updateMany({ where: { id: runId, status: "running" }, data: { jobName, updatedAt: now } });
}

/** What the runner last said: how far it has got, and the end of its log. Answers whether it has been asked to stop. */
export async function reportRunProgress(
  prisma: PrismaClient,
  runId: string,
  report: { progress: RunProgress; logTail: string },
  now: Date = new Date()
): Promise<{ cancelRequested: boolean }> {
  return await prisma.$transaction(async (tx) => {
    const run = await tx.visualRegressionRun.findUnique({ where: { id: runId }, select: { verificationId: true, status: true, cancelRequestedAt: true } });
    if (run === null || run.status !== "running") {
      throw new HttpError(409, "that run is not running");
    }
    await tx.visualRegressionRun.update({
      where: { id: runId },
      data: { progress: { ...report.progress }, logTail: report.logTail.slice(-MAX_RUN_LOG), updatedAt: now }
    });
    await announceVerification(tx, run.verificationId);
    return { cancelRequested: run.cancelRequestedAt !== null };
  });
}

/**
 * Ends a run. A baseline that passed becomes the verification's baseline, and the one it replaces starts to expire;
 * every other ended run expires after the verification's retention.
 */
export async function endRun(prisma: PrismaClient, runId: string, end: RunEnd, now: Date = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => await endRunIn(tx, runId, end, now));
}

async function endRunIn(tx: Database, runId: string, end: RunEnd, now: Date): Promise<void> {
  const [run] = await tx.$queryRaw<{ verificationId: string; kind: string; status: string }[]>`
      SELECT verification_id::text AS "verificationId", kind, status FROM visual_regression_run WHERE id = ${runId}::uuid FOR UPDATE`;
  if (run === undefined) {
    throw new HttpError(404, RUN_NOT_FOUND);
  }
  if (!isRunStatus(run.status) || !canMove(run.status, end.status)) {
    throw new HttpError(409, `a run that is ${run.status} cannot become ${end.status}`);
  }
  const verification = await tx.visualRegressionVerification.findUniqueOrThrow({
    where: { id: run.verificationId },
    select: { retentionDays: true, baselineRunId: true }
  });
  const becomesBaseline = run.kind === "baseline" && end.status === "passed";
  await tx.visualRegressionRun.update({
    where: { id: runId },
    data: {
      status: end.status,
      endedAt: now,
      expiresAt: becomesBaseline ? null : runExpiry(now, verification.retentionDays),
      ...(end.summary === undefined ? {} : { summary: end.summary as Prisma.InputJsonValue }),
      ...(end.logTail === undefined ? {} : { logTail: end.logTail.slice(-MAX_RUN_LOG) }),
      error: end.error ?? null,
      reportPath: end.reportPath ?? null,
      runTokenHash: null,
      updatedAt: now
    }
  });
  if (becomesBaseline) {
    if (verification.baselineRunId !== null) {
      await tx.visualRegressionRun.update({
        where: { id: verification.baselineRunId },
        data: { expiresAt: runExpiry(now, verification.retentionDays), updatedAt: now }
      });
    }
    await tx.visualRegressionVerification.update({ where: { id: run.verificationId }, data: { baselineRunId: runId, updatedAt: now } });
  }
  await announceVerification(tx, run.verificationId);
}

const NOT_THIS_RUN = "send this run's own token while it is running";

/** The running run `token` was minted for, or a 401 for any other token, an ended run or a run that is not there. */
export async function runnerRun(db: Database, runId: string, token: string | null): Promise<{ id: string; verificationId: string }> {
  const run = isUuid(runId)
    ? await db.visualRegressionRun.findUnique({ where: { id: runId }, select: { id: true, verificationId: true, status: true, runTokenHash: true } })
    : null;
  if (run === null || token === null || run.status !== "running" || !runTokenMatches(token, run.runTokenHash)) {
    throw new HttpError(401, NOT_THIS_RUN);
  }
  return { id: run.id, verificationId: run.verificationId };
}

/** Refuses a verification's use of its vault secrets, with every reason, when the hub's configuration does not allow it. */
function checkVaultUse(use: VaultUse, environment: Environment): void {
  if (Object.keys(use.refs).length === 0) {
    return;
  }
  const offer = vaultOffer(environment);
  if (!offer.ok) {
    throw new HttpError(503, `this hub cannot read Key Vault secrets for now: ${offer.error}`);
  }
  const problems = vaultSecretProblems(use, offer.entries);
  if (problems.length > 0) {
    throw new HttpError(409, problems.join("\n"));
  }
}

export interface RunSpecOptions {
  read?: ReadVaultSecret;
  environment?: Environment;
}

/**
 * What the runner of a running run plays and captures, with the verification's secrets opened for it and its vault
 * secrets read, once it has been checked again that the verification may use them: the hub's configuration, or the
 * verification, may have changed since the run was started.
 */
export async function runSpec(db: Database, runId: string, sessionSecret: string, options: RunSpecOptions = {}): Promise<RunSpec> {
  const { read = readVaultSecret, environment = process.env } = options;
  const run = await db.visualRegressionRun.findUniqueOrThrow({
    where: { id: runId },
    select: {
      id: true,
      verificationId: true,
      kind: true,
      referenceUrl: true,
      targetUrl: true,
      scope: true,
      scopeValue: true,
      setupVersion: true,
      setup: { select: { content: true } },
      baseline: { select: { id: true, reportPath: true } }
    }
  });
  if (!isRunKind(run.kind) || !isScope(run.scope)) {
    throw new Error(`a run holds a kind or scope this build does not know: ${run.kind}, ${run.scope}`);
  }
  if (run.kind === "check" && run.baseline?.reportPath == null) {
    throw new HttpError(409, "the baseline this check compares with is gone");
  }
  const baseline = run.baseline?.reportPath == null ? null : { runId: run.baseline.id, reportPath: run.baseline.reportPath };
  const setup = verificationSetup.parse(run.setup.content);
  const secrets = await runSecrets(db, run.verificationId, sessionSecret);
  checkVaultUse({ refs: secrets.vault, setup, referenceUrl: run.referenceUrl, targetUrl: run.targetUrl, signInOrigins: secrets.signInOrigins }, environment);
  const fromVaults = await Promise.all(Object.entries(secrets.vault).map(async ([name, ref]) => [name, await read(ref)] as const));
  return buildRunSpec({
    runId: run.id,
    verificationId: run.verificationId,
    kind: run.kind,
    referenceUrl: run.referenceUrl,
    targetUrl: run.targetUrl,
    scope: run.scope,
    scopeValue: run.scopeValue,
    setupVersion: run.setupVersion,
    setup,
    signInOrigins: secrets.signInOrigins,
    secrets: { ...secrets.values, ...Object.fromEntries(fromVaults) },
    baseline
  });
}

/** The baseline a check compares with, for its runner to download; null for a baseline run, or once it is gone. */
export async function runBaseline(db: Database, runId: string): Promise<{ verificationId: string; baselineRunId: string } | null> {
  const run = await db.visualRegressionRun.findUniqueOrThrow({ where: { id: runId }, select: { verificationId: true, baselineRunId: true } });
  return run.baselineRunId === null ? null : { verificationId: run.verificationId, baselineRunId: run.baselineRunId };
}

/** A running run on the claiming cluster, for its orchestrator to judge against its Job. */
export interface RunningRun {
  id: string;
  jobName: string | null;
  startedAt: Date;
  cancelRequestedAt: Date | null;
}

export type OrchestratorRunClaim = { active: true; runs: ClaimedRun[]; running: RunningRun[] } | { active: false; lease: { cluster: string; renewedAt: Date } };

export interface OrchestratorRunClaimOptions {
  limit?: number;
  now?: Date;
  leaseSeconds?: number;
  /** How long a running run may go without a word from its runner before it is taken to be lost. */
  silentMs?: number;
}

/** A run's Job may wait for a node and pull the runner's image before the runner first reports. */
export const RUNNER_SILENCE_MS = 15 * 60_000;
const RUNS_CLAIMED = 5;

/**
 * The orchestrator's turn at runs, for the cluster that holds the lease: runs whose runner has gone silent are ended
 * as interrupted, wherever they are; then queued runs are claimed onto `cluster`; and the runs running there are
 * listed, the new ones with them, so the orchestrator can match each with its Job.
 */
export async function claimRunsForOrchestrator(
  prisma: PrismaClient,
  cluster: string,
  options: OrchestratorRunClaimOptions = {}
): Promise<OrchestratorRunClaim> {
  const { limit = RUNS_CLAIMED, now = new Date(), leaseSeconds = orchestratorLeaseSeconds(), silentMs = RUNNER_SILENCE_MS } = options;
  return await prisma.$transaction(async (tx) => {
    const holder = await takeLease(tx, cluster, now, leaseSeconds);
    if (holder !== undefined) {
      return { active: false, lease: { cluster: holder.cluster, renewedAt: holder.renewed_at } };
    }
    const silent = await tx.visualRegressionRun.findMany({
      where: { status: "running", updatedAt: { lt: new Date(now.getTime() - silentMs) } },
      select: { id: true }
    });
    for (const run of silent) {
      await endRunIn(tx, run.id, { status: "interrupted", error: `the runner had not reported for ${Math.round(silentMs / 60_000)} minutes` }, now);
    }
    const runs = await claimQueued(tx, cluster, limit, now);
    const running = await tx.visualRegressionRun.findMany({
      where: { status: "running", cluster },
      select: { id: true, jobName: true, startedAt: true, cancelRequestedAt: true },
      orderBy: [{ startedAt: "asc" }, { id: "asc" }]
    });
    return {
      active: true,
      runs,
      running: running.map((run) => ({ id: run.id, jobName: run.jobName, startedAt: run.startedAt ?? now, cancelRequestedAt: run.cancelRequestedAt }))
    };
  });
}

/** How the orchestrator ends a run whose runner could not: its Job was lost, failed, or ran out of time. */
export async function endRunForOrchestrator(
  prisma: PrismaClient,
  runId: string,
  end: { status: "interrupted" | "timed-out" | "cancelled"; error: string },
  now: Date = new Date()
): Promise<void> {
  if (!isUuid(runId)) {
    throw new HttpError(404, RUN_NOT_FOUND);
  }
  await endRun(prisma, runId, end, now);
}

/** The verification of a run whose report `viewerOid` may read: they are on its team and it has one. */
export async function readableReport(db: Database, viewerOid: string, runId: string): Promise<{ verificationId: string } | undefined> {
  if (!isUuid(runId)) {
    return undefined;
  }
  const run = await db.visualRegressionRun.findUnique({ where: { id: runId }, select: { verificationId: true } });
  if (run === null) {
    return undefined;
  }
  try {
    await runReportPath(db, viewerOid, run.verificationId, runId);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      return undefined;
    }
    throw error;
  }
  return { verificationId: run.verificationId };
}
