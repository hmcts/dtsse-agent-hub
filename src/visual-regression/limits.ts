/** The bounds of a visual regression verification, shared by the request schemas, the store and the pages. The migration checks the same. */

export const MAX_VERIFICATION_NAME = 120;
export const MAX_SERVICE_URL = 2048;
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
