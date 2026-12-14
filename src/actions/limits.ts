/** What an action upload may carry, and how long the hub keeps what it stored. */

export const MAX_BATCH_ACTIONS = 200;

export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const MAX_TOOL_NAME = 200;
export const MAX_SUMMARY = 500;

/** An action's `input` as JSON, in UTF-8 bytes. The client scrubs and truncates anything longer. */
export const MAX_INPUT_BYTES = 4096;

/** The years an action may say it happened in, so a client's wild clock cannot make a timestamp Postgres or `toISOString` refuses. */
export const MIN_YEAR = 2000;
export const MAX_YEAR = 2999;

export const MAX_CWD = 1024;
export const MAX_REPO = 200;
export const MAX_HOST = 255;

/** Actions are deleted this long after the hub stored them, whatever their own `occurred_at` says. */
export const RETENTION_DAYS = 90;
