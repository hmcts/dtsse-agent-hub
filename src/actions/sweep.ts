import type { PrismaClient } from "../store/prisma.ts";
import { RETENTION_DAYS } from "./limits.ts";

const ACTION_SWEEP_INTERVAL_MS = 10 * 60_000;

/** Actions deleted per sweep, so a backlog drains over a few ticks rather than in one long transaction. */
const ACTION_SWEEP_BATCH = 10_000;

/** "actnswep". Distinct from the migration and the other sweeps' locks. */
const ACTION_SWEEP_LOCK_KEY = 0x6163746e_73776570n;

export interface ActionSweepOptions {
  retentionDays?: number;
  batch?: number;
}

/**
 * Deletes a batch of the actions the hub stored longer ago than `retentionDays`, by `created_at` and not by what an
 * action says about itself: `occurred_at` is whatever the client's clock said, so retention measured against it would
 * keep or drop an action by a host's clock rather than by how long the hub has held it.
 *
 * The same transaction-scoped `pg_try_advisory_xact_lock` as the other sweeps, so one pod sweeps per tick.
 * `undefined` means another pod held the lock.
 */
export async function sweepActions(prisma: PrismaClient, options: ActionSweepOptions = {}): Promise<number | undefined> {
  const { retentionDays = RETENTION_DAYS, batch = ACTION_SWEEP_BATCH } = options;
  return await prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${ACTION_SWEEP_LOCK_KEY}) AS locked`;
    if (lock?.locked !== true) {
      return undefined;
    }
    return await tx.$executeRaw`
      DELETE FROM agent_action
       WHERE id IN (
         SELECT id FROM agent_action
          WHERE created_at < now() - make_interval(days => ${retentionDays}::int)
          LIMIT ${batch}::int
       )
    `;
  });
}

export interface ActionSweeper {
  stop: () => Promise<void>;
}

/** Runs `sweepActions` on an interval, with the timer unreferenced as the other sweeps' are. */
export function startActionSweep(prisma: PrismaClient, intervalMs: number = ACTION_SWEEP_INTERVAL_MS): ActionSweeper {
  let running = false;
  let tick: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = true;
    tick = sweepActions(prisma)
      .then((deleted) => {
        if (deleted !== undefined && deleted > 0) {
          console.info(`action sweep: ${deleted} actions past retention deleted`);
        }
      })
      .catch((error: unknown) => {
        console.warn(`the action sweep failed: ${error instanceof Error ? error.message : String(error)}`);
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
