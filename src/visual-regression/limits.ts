/** The bounds of a visual regression verification, shared by the request schemas, the store and the pages. The migration checks the same. */

export const MAX_VERIFICATION_NAME = 120;
export const MAX_SCOPE_VALUE = 200;
export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 365;
/** ui-baseline keeps a hosted run for 30 days, and a verification keeps its runs as long by default. */
export const DEFAULT_RETENTION_DAYS = 30;

/** People on one verification's team besides its owner. */
export const MAX_MEMBERS = 50;

/** How long an archived verification is kept before the sweep deletes it. */
export const ARCHIVED_VERIFICATION_DAYS = 7;

/** Verifications the tool's landing page lists, most recently changed first. */
export const MAX_VERIFICATIONS_LISTED = 200;

/** Runs the Runs tab lists, newest first. */
export const MAX_RUNS_LISTED = 100;
/** How long a run may take before it is timed out: ui-baseline's whole-service check takes up to two hours. */
export const RUN_LIMIT_SECONDS = 3 * 60 * 60;
/** How much of the end of a run's log the hub keeps for its page. */
export const MAX_RUN_LOG = 64 * 1024;
/** The longest error a run keeps; the migration checks the same. */
export const MAX_RUN_ERROR = 2_000;

/** Seeds the runner reports at once, of each of recorded and removed. */
export const MAX_SEEDS_REPORTED = 50;
/** The longest run token a seed is recorded under; the migration checks the same. */
export const MAX_SEED_TOKEN = 40;
/** How long a seed may go unremoved after it was recorded before the sweep says so. */
export const SEED_LEFTOVER_WARN_MS = 24 * 60 * 60 * 1000;
