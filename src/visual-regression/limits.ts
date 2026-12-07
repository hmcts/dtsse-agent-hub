/** The bounds of a visual regression verification, shared by the request schemas, the store and the pages. The migration checks the same. */

export const MAX_VERIFICATION_NAME = 120;
export const MAX_SERVICE_URL = 2048;
export const MAX_SCOPE_VALUE = 200;
export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 365;
/** ui-baseline keeps a hosted run for 30 days, and a verification keeps its runs as long by default. */
export const DEFAULT_RETENTION_DAYS = 30;

/** Identity providers one verification's sign-ins may pass through; the migration checks the same. */
export const MAX_SIGN_IN_ORIGINS = 5;

/** People on one verification's team besides its owner. */
export const MAX_MEMBERS = 50;

/** How long an archived verification is kept before the sweep deletes it. */
export const ARCHIVED_VERIFICATION_DAYS = 7;

/** Verifications the tool's landing page lists, most recently changed first. */
export const MAX_VERIFICATIONS_LISTED = 200;

/** The most a set-up holds of each part, and of the whole when it is written out as JSON. */
export const MAX_SETUP_PAGES = 1_000;
export const MAX_SETUP_JOURNEYS = 100;
export const MAX_SETUP_FILES = 500;
export const MAX_SETUP_SIGN_INS = 20;
export const MAX_SETUP_TAGS = 20;
export const MAX_SETUP_ID = 120;
export const MAX_SETUP_DESCRIPTION = 500;
export const MAX_SETUP_BYTES = 512 * 1024;

/** Runs the Runs tab lists, newest first. */
export const MAX_RUNS_LISTED = 100;
/** How long a run may take before it is timed out: ui-baseline's whole-service check takes up to two hours. */
export const RUN_LIMIT_SECONDS = 3 * 60 * 60;
/** How much of the end of a run's log the hub keeps for its page. */
export const MAX_RUN_LOG = 64 * 1024;
/** The longest error a run keeps; the migration checks the same. */
export const MAX_RUN_ERROR = 2_000;
