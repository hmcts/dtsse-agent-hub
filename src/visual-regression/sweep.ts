import type { PrismaClient } from "../store/prisma.ts";
import { runPrefix, visualRegressionBlobs } from "./blob.ts";
import { ARCHIVED_VERIFICATION_DAYS } from "./limits.ts";

/** Archiving is counted in days, so a sweep every 10 minutes is far more often than anything becomes due. */
const VISUAL_REGRESSION_SWEEP_INTERVAL_MS = 10 * 60_000;

/** Verifications deleted per sweep, so a backlog drains over a few ticks. */
const VISUAL_REGRESSION_SWEEP_BATCH = 100;

/** "vregswep". Distinct from every other sweep's lock and the migration's. */
const VISUAL_REGRESSION_SWEEP_LOCK_KEY = 0x76_72_65_67_73_77_65_70n;

/**
 * Deletes everything in one run's folder: its report, a baseline's captures, and whatever a run that failed part-way
 * uploaded. A folder already empty is not an error, because a sweep that fails part-way deletes it again.
 */
export type RunFilesDeleter = (prefix: string) => Promise<void>;

/** With no storage configured no run could upload anything, so there is nothing to delete. */
function storedRunFiles(): RunFilesDeleter {
  const blobs = visualRegressionBlobs();
  return blobs === undefined
    ? async () => undefined
    : async (prefix) => {
        await blobs.deletePrefix(prefix);
      };
}

export interface VisualRegressionSweepOptions {
  batch?: number;
  archivedDays?: number;
  now?: Date;
  deleteRunFiles?: RunFilesDeleter;
}

type Transaction = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

async function deleteFilesOf(runs: readonly { id: string; verificationId: string }[], deleteRunFiles: RunFilesDeleter): Promise<void> {
  for (const run of runs) {
    await deleteRunFiles(runPrefix(run.verificationId, run.id));
  }
}

/**
 * Deletes a batch of the verifications archived longer ago than `archivedDays`, their team, pins, set-ups and runs with
 * them, and then a batch of expired runs; each run's files go before its row. Nothing is announced: an archived
 * verification is in nobody's list already, and nor is an expired run.
 *
 * One pod sweeps per tick, under the transaction-scoped `pg_try_advisory_xact_lock` the other sweeps use. `undefined`
 * means another pod held the lock.
 */
export async function sweepVisualRegression(prisma: PrismaClient, options: VisualRegressionSweepOptions = {}): Promise<number | undefined> {
  const { batch = VISUAL_REGRESSION_SWEEP_BATCH, archivedDays = ARCHIVED_VERIFICATION_DAYS, now = new Date(), deleteRunFiles = storedRunFiles() } = options;
  return await prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${VISUAL_REGRESSION_SWEEP_LOCK_KEY}) AS locked`;
    if (lock?.locked !== true) {
      return undefined;
    }
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM visual_regression_verification
       WHERE archived_at < ${now}::timestamptz - make_interval(days => ${archivedDays}::int)
       ORDER BY archived_at, id
       LIMIT ${batch}::int
    `;
    const ids = due.map((row) => row.id);
    const runs = await tx.visualRegressionRun.findMany({ where: { verificationId: { in: ids } }, select: { id: true, verificationId: true } });
    await deleteFilesOf(runs, deleteRunFiles);
    const deleted = await tx.visualRegressionVerification.deleteMany({ where: { id: { in: ids } } });
    await sweepExpiredRuns(tx, { batch, now, deleteRunFiles });
    return deleted.count;
  });
}

/**
 * Deletes a batch of runs whose report has expired, each one's files first, so a run whose files cannot be deleted is
 * kept for the next sweep. A current baseline has no expiry and is kept until another replaces it.
 */
async function sweepExpiredRuns(
  tx: Transaction,
  { batch, now, deleteRunFiles }: { batch: number; now: Date; deleteRunFiles: RunFilesDeleter }
): Promise<number> {
  const expired = await tx.visualRegressionRun.findMany({
    where: { expiresAt: { lt: now } },
    select: { id: true, verificationId: true },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    take: batch
  });
  const ids = expired.map((run) => run.id);
  await deleteFilesOf(expired, deleteRunFiles);
  const deleted = await tx.visualRegressionRun.deleteMany({ where: { id: { in: ids } } });
  return deleted.count;
}

export interface VisualRegressionSweeper {
  stop: () => Promise<void>;
}

/** Runs `sweepVisualRegression` on an interval, with the timer unreferenced as the other sweeps' are. */
export function startVisualRegressionSweep(prisma: PrismaClient, intervalMs: number = VISUAL_REGRESSION_SWEEP_INTERVAL_MS): VisualRegressionSweeper {
  let running = false;
  let tick: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = true;
    tick = sweepVisualRegression(prisma)
      .then((deleted) => {
        if (deleted !== undefined && deleted > 0) {
          console.info(`visual regression sweep: ${deleted} archived verifications deleted`);
        }
      })
      .catch((error: unknown) => {
        console.warn(`the visual regression sweep failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return {
    stop: async () => {
      clearInterval(timer);
      await tick;
    }
  };
}
