import { clientPrisma } from "../store/client-namespace.ts";
import type { PrismaClient } from "../store/prisma.ts";
import { AUTO_START_UNUSED_DAYS } from "../virtual-agents/schedule.ts";
import { eveningStop, type WallClock } from "../virtual-agents/settings.ts";
import { usedAssistantSince } from "../virtual-agents/start.ts";
import { ukIsoDate } from "../web/format.ts";
import { runInstant, runWindows, SCHEDULED_RUN_KEEP_DAYS, SCHEDULED_STARTING_TIMEOUT_MS } from "./scheduled.ts";
import { type ClaimedRun, performRun } from "./scheduled-store.ts";

/**
 * Runs scheduled prompts when they are due. Each tick, under an advisory lock so one hub pod acts:
 *
 * - a prompt whose window is open, on one of its days, that has not been acted on today is claimed for today, and
 *   runs, or is skipped when its owner has not used the Assistant for `AUTO_START_UNUSED_DAYS`, as auto start is;
 * - one whose window closed today without the sweep reaching it is recorded as missed, and not caught up, since a
 *   morning digest at four in the afternoon is not what was asked for. Not one created or changed after the window
 *   opened, which was never due;
 * - a run still starting after `SCHEDULED_STARTING_TIMEOUT_MS` lost the process making it and is failed;
 * - runs older than `SCHEDULED_RUN_KEEP_DAYS` are deleted.
 *
 * The claims commit before any run starts, so a run's chat and message, which take transactions of their own, never
 * hold the lock, and a prompt is never run twice for one day whatever happens to the tick after it claimed.
 */

const SCHEDULED_SWEEP_INTERVAL_MS = 60_000;

/** "schdprmt". Distinct from the migration and every other sweep's lock. */
const SCHEDULED_SWEEP_LOCK_KEY = 0x73636864_70726d74n;

const DAY_MS = 24 * 60 * 60_000;

export interface ScheduledSweepOptions {
  now?: Date;
  eveningStop?: WallClock;
}

export interface ScheduledSweepResult {
  started: number;
  skipped: number;
  missed: number;
  timedOut: number;
}

interface DueRow {
  id: string;
  owner_oid: string;
  name: string;
  body: string;
  product: string;
  folder_id: string | null;
  used: boolean;
  last_sent_at: Date | null;
}

/** One tick. `undefined` means another pod held the lock. */
export async function sweepScheduledPrompts(prisma: PrismaClient, options: ScheduledSweepOptions = {}): Promise<ScheduledSweepResult | undefined> {
  const now = options.now ?? new Date();
  const stop = options.eveningStop ?? eveningStop();
  const day = ukIsoDate(now);
  const { weekday, open, closed } = runWindows(now, stop);
  const claimed = await prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${SCHEDULED_SWEEP_LOCK_KEY}) AS locked`;
    if (lock?.locked !== true) {
      return undefined;
    }
    const timedOut = await tx.$executeRaw`
      UPDATE assistant_scheduled_run SET status = 'failed', detail = 'the chat took too long to start'
       WHERE status = 'starting' AND created_at <= ${new Date(now.getTime() - SCHEDULED_STARTING_TIMEOUT_MS)}
    `;
    await tx.$executeRaw`DELETE FROM assistant_scheduled_run WHERE created_at <= ${new Date(now.getTime() - SCHEDULED_RUN_KEEP_DAYS * DAY_MS)}`;

    const usedSince = new Date(now.getTime() - AUTO_START_UNUSED_DAYS * DAY_MS);
    const due =
      open.length === 0
        ? []
        : await tx.$queryRaw<DueRow[]>`
      UPDATE assistant_scheduled_prompt p
         SET last_run_on = ${day}::date
       WHERE p.paused_at IS NULL AND p.run_time = ANY(${open}) AND ${weekday}::smallint = ANY(p.days)
         AND (p.last_run_on IS NULL OR p.last_run_on <> ${day}::date)
      RETURNING p.id::text AS id, p.owner_oid, p.name, p.body, p.product, p.folder_id::text AS folder_id,
                ${usedAssistantSince(clientPrisma().sql`p.owner_oid`, usedSince)} AS used,
                (SELECT max(r.sent_at) FROM assistant_scheduled_run r WHERE r.prompt_id = p.id AND r.status = 'sent') AS last_sent_at
    `;
    const runs: ClaimedRun[] = [];
    let skipped = 0;
    for (const row of due) {
      const run = await tx.assistantScheduledRun.create({
        data: {
          promptId: row.id,
          ownerOid: row.owner_oid,
          status: row.used ? "starting" : "skipped",
          detail: row.used ? null : `you had not used CFT Workspace for ${AUTO_START_UNUSED_DAYS} days`,
          createdAt: now
        },
        select: { id: true }
      });
      if (row.used) {
        runs.push({
          runId: run.id,
          ownerOid: row.owner_oid,
          name: row.name,
          body: row.body,
          product: row.product,
          folderId: row.folder_id,
          lastSentAt: row.last_sent_at
        });
      } else {
        skipped += 1;
      }
    }

    let missed = 0;
    for (const time of closed) {
      const opened = runInstant(now, time);
      const rows = await tx.$queryRaw<{ id: string; owner_oid: string }[]>`
        UPDATE assistant_scheduled_prompt
           SET last_run_on = ${day}::date
         WHERE paused_at IS NULL AND run_time = ${time} AND ${weekday}::smallint = ANY(days)
           AND (last_run_on IS NULL OR last_run_on <> ${day}::date) AND updated_at < ${opened}
        RETURNING id::text AS id, owner_oid
      `;
      for (const row of rows) {
        await tx.assistantScheduledRun.create({
          data: { promptId: row.id, ownerOid: row.owner_oid, status: "missed", detail: "the CFT Workspace could not run it in time", createdAt: now }
        });
      }
      missed += rows.length;
    }
    return { runs, skipped, missed, timedOut };
  });
  if (claimed === undefined) {
    return undefined;
  }
  // One at a time: each wakes a pod, and a burst at a popular time is better spread over the tick than all at once.
  for (const run of claimed.runs) {
    await performRun(prisma, run, now);
  }
  return { started: claimed.runs.length, skipped: claimed.skipped, missed: claimed.missed, timedOut: claimed.timedOut };
}

export interface ScheduledSweeper {
  stop: () => Promise<void>;
}

/** Runs `sweepScheduledPrompts` every minute, with the timer unreferenced as the other sweeps' are. */
export function startScheduledPromptSweep(prisma: PrismaClient, intervalMs: number = SCHEDULED_SWEEP_INTERVAL_MS): ScheduledSweeper {
  let running = false;
  let tick: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = true;
    tick = sweepScheduledPrompts(prisma)
      .then((result) => {
        if (result !== undefined && result.started + result.skipped + result.missed + result.timedOut > 0) {
          console.info(
            `scheduled-prompt sweep: ${result.started} run, ${result.skipped} skipped as unused, ${result.missed} missed, ${result.timedOut} timed out`
          );
        }
      })
      .catch((error: unknown) => {
        console.warn(`the scheduled-prompt sweep failed: ${error instanceof Error ? error.message : String(error)}`);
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
