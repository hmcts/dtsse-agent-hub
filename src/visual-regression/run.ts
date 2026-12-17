/**
 * A visual regression run: what it is, the statuses it goes through, and when its report goes. Pure, so the store, the
 * orchestrator and the pages agree on them.
 *
 * A baseline run captures the reference service and, once it passes, becomes the verification's baseline. A check
 * captures the target and compares it with the baseline current when it was started.
 */

export const RUN_KINDS = ["baseline", "check"] as const;

export type RunKind = (typeof RUN_KINDS)[number];

export const RUN_STATUSES = ["queued", "running", "passed", "differs", "failed", "cancelled", "timed-out", "interrupted"] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export type EndedStatus = Exclude<RunStatus, "queued" | "running">;

export const RUN_KIND_LABELS: Readonly<Record<RunKind, string>> = { baseline: "Baseline", check: "Check" };

export const RUN_STATUS_LABELS: Readonly<Record<RunStatus, string>> = {
  queued: "Queued",
  running: "Running",
  passed: "Passed",
  differs: "Differences found",
  failed: "Failed",
  cancelled: "Cancelled",
  "timed-out": "Timed out",
  interrupted: "Interrupted"
};

/**
 * What each status tells the team, as the Runs tab explains them. "Differs" and "failed" are kept apart
 * because they call for different things: a difference is for the team to judge, and a failure is a run to fix and
 * start again.
 */
export const RUN_STATUS_MEANINGS: Readonly<Record<RunStatus, string>> = {
  queued: "Waiting for its turn. A verification runs one run at a time.",
  running: "Capturing, comparing or writing its report.",
  passed: "A baseline that captured the reference service, or a check that found the new service matches it.",
  differs: "A check that ran to the end and found pages, generated files or downloads that differ from the baseline. Open its report to see where.",
  failed: "The run could not finish, such as when a service did not answer or seeding it failed. Its error says why.",
  cancelled: "The verification's owner, or whoever started the run, stopped it.",
  "timed-out": "It reached its time limit before it finished.",
  interrupted: "It stopped before it finished for a reason outside the run, such as its pod being moved off a node or its Job being lost. Start it again."
};

export function isRunKind(value: unknown): value is RunKind {
  return (RUN_KINDS as readonly unknown[]).includes(value);
}

export function isRunStatus(value: unknown): value is RunStatus {
  return (RUN_STATUSES as readonly unknown[]).includes(value);
}

/** Whether a run in `status` has ended, and so no longer holds its verification's turn. */
export function hasEnded(status: RunStatus): status is EndedStatus {
  return status !== "queued" && status !== "running";
}

/** The statuses a run may move to from `status`: a queued run starts or is cancelled; a running one ends any way; an ended one stays as it is. */
export function canMove(from: RunStatus, to: RunStatus): boolean {
  if (from === "queued") {
    return to === "running" || to === "cancelled" || to === "interrupted";
  }
  return from === "running" && hasEnded(to);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** When an ended run's report is deleted: `retentionDays` after it ended. A current baseline has none, because it is kept until it is replaced. */
export function runExpiry(endedAt: Date, retentionDays: number): Date {
  return new Date(endedAt.getTime() + retentionDays * DAY_MS);
}

/** How long a run took, as the Runs tab shows it: "4 min", "1 h 12 min", or null while it has not started. */
export function durationText(startedAt: Date | null, endedAt: Date | null, now: Date = new Date()): string | null {
  if (startedAt === null) {
    return null;
  }
  const minutes = Math.max(0, Math.round(((endedAt ?? now).getTime() - startedAt.getTime()) / 60_000));
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}
