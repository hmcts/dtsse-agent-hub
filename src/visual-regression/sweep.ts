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

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes each run's files, and answers the runs whose files went. One that cannot be deleted is said and left, for its
 * row to stay until a later sweep manages it, and the others still go.
 */
async function deleteFilesOf(runs: readonly { id: string; verificationId: string }[], deleteRunFiles: RunFilesDeleter): Promise<Set<string>> {
  const deleted = new Set<string>();
  for (const run of runs) {
    try {
      await deleteRunFiles(runPrefix(run.verificationId, run.id));
      deleted.add(run.id);
    } catch (error) {
      console.warn(
        `visual regression sweep: could not delete the files of run ${run.id}, kept for the next sweep: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  return deleted;
}

/** What one sweep removes: verifications archived long enough, with their runs, and runs whose report has expired. */
interface Due {
  verifications: string[];
  archivedRuns: { id: string; verificationId: string }[];
  expiredRuns: { id: string; verificationId: string }[];
}

/**
 * Deletes a batch of the verifications archived longer ago than `archivedDays`, their team, pins, set-ups and runs with
 * them, and then a batch of runs whose report has expired. A current baseline has no expiry and is kept until another
 * replaces it. Nothing is announced: an archived verification is in nobody's list already, and nor is an expired run.
 *
 * What is due is chosen under the transaction-scoped `pg_try_advisory_xact_lock` the other sweeps use, in a transaction
 * that does nothing else; `undefined` means another pod held the lock. The files go after it, outside any transaction,
 * since a baseline can hold thousands of them and deleting them would outlast a transaction's timeout. Each row goes
 * once its files have: a run whose files cannot be deleted is kept, and its expiry put back a day so it is tried again
 * without holding a place in every batch, with its verification when it is archived, and the rest of the batch goes on. Both deletes are idempotent, so a
 * sweep on another pod that chose the same rows does no harm.
 */
export async function sweepVisualRegression(prisma: PrismaClient, options: VisualRegressionSweepOptions = {}): Promise<number | undefined> {
  const { batch = VISUAL_REGRESSION_SWEEP_BATCH, archivedDays = ARCHIVED_VERIFICATION_DAYS, now = new Date(), deleteRunFiles = storedRunFiles() } = options;
  const due = await prisma.$transaction(async (tx): Promise<Due | undefined> => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${VISUAL_REGRESSION_SWEEP_LOCK_KEY}) AS locked`;
    if (lock?.locked !== true) {
      return undefined;
    }
    const archived = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM visual_regression_verification
       WHERE archived_at < ${now}::timestamptz - make_interval(days => ${archivedDays}::int)
       ORDER BY archived_at, id
       LIMIT ${batch}::int
    `;
    const verifications = archived.map((row) => row.id);
    const archivedRuns = await tx.visualRegressionRun.findMany({
      where: { verificationId: { in: verifications } },
      select: { id: true, verificationId: true }
    });
    const expiredRuns = await tx.visualRegressionRun.findMany({
      where: { expiresAt: { lt: now } },
      select: { id: true, verificationId: true },
      orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
      take: batch
    });
    return { verifications, archivedRuns, expiredRuns };
  });
  if (due === undefined) {
    return undefined;
  }
  const archivedGone = await deleteFilesOf(due.archivedRuns, deleteRunFiles);
  const kept = new Set(due.archivedRuns.filter((run) => !archivedGone.has(run.id)).map((run) => run.verificationId));
  const deleted = await prisma.visualRegressionVerification.deleteMany({
    where: { id: { in: due.verifications.filter((id) => !kept.has(id)) }, archivedAt: { lt: new Date(now.getTime() - archivedDays * DAY_MS) } }
  });
  const expiredGone = await deleteFilesOf(due.expiredRuns, deleteRunFiles);
  await prisma.visualRegressionRun.deleteMany({ where: { id: { in: [...expiredGone] }, expiresAt: { lt: now } } });
  // A run whose files would not go is put back a day, so the batch, taken oldest first, is not filled by runs that
  // fail every time and nothing newer is left unswept.
  const failed = due.expiredRuns.filter((run) => !expiredGone.has(run.id)).map((run) => run.id);
  if (failed.length > 0) {
    await prisma.visualRegressionRun.updateMany({ where: { id: { in: failed } }, data: { expiresAt: new Date(now.getTime() + DAY_MS) } });
  }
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
