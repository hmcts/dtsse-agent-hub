import type { PrismaClient } from "../store/prisma.ts";
import { ARCHIVED_VERIFICATION_DAYS } from "./limits.ts";

/** Archiving is counted in days, so a sweep every 10 minutes is far more often than anything becomes due. */
const VISUAL_REGRESSION_SWEEP_INTERVAL_MS = 10 * 60_000;

/** Verifications deleted per sweep, so a backlog drains over a few ticks. */
const VISUAL_REGRESSION_SWEEP_BATCH = 100;

/** "vregswep". Distinct from every other sweep's lock and the migration's. */
const VISUAL_REGRESSION_SWEEP_LOCK_KEY = 0x76_72_65_67_73_77_65_70n;

export interface VisualRegressionSweepOptions {
  batch?: number;
  archivedDays?: number;
  now?: Date;
}

/**
 * Deletes a batch of the verifications archived longer ago than `archivedDays`, their team and pins with them. Nothing
 * is announced: an archived verification is in nobody's list already.
 *
 * One pod sweeps per tick, under the transaction-scoped `pg_try_advisory_xact_lock` the other sweeps use. `undefined`
 * means another pod held the lock.
 */
export async function sweepVisualRegression(prisma: PrismaClient, options: VisualRegressionSweepOptions = {}): Promise<number | undefined> {
  const { batch = VISUAL_REGRESSION_SWEEP_BATCH, archivedDays = ARCHIVED_VERIFICATION_DAYS, now = new Date() } = options;
  return await prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${VISUAL_REGRESSION_SWEEP_LOCK_KEY}) AS locked`;
    if (lock?.locked !== true) {
      return undefined;
    }
    return await tx.$executeRaw`
      DELETE FROM visual_regression_verification
       WHERE id IN (
         SELECT id FROM visual_regression_verification
          WHERE archived_at < ${now}::timestamptz - make_interval(days => ${archivedDays}::int)
          ORDER BY archived_at, id
          LIMIT ${batch}::int
       )
    `;
  });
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
