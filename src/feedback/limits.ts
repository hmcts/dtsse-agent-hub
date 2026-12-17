/** The bounds of prototype feedback, shared by the request schemas, the stores and the pages. The migration checks the same. */

export const MAX_PROJECT_NAME = 120;
export const MAX_LINK_LABEL = 80;
export const MAX_TARGET_URL = 2048;
export const MAX_PROTOTYPE_VERSION = 100;
export const MAX_PAGE_PATH = 2048;
export const MAX_COMMENT = 10_000;
export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 365;
export const DEFAULT_RETENTION_DAYS = 90;

/** Links one project holds, live and revoked alike. */
export const MAX_LINKS_PER_PROJECT = 20;
/** People on one project's team besides its owner. */
export const MAX_MEMBERS = 50;
/** Sign-in services one project allows besides the hub-wide ones. */
export const MAX_SIGN_IN_ORIGINS = 10;

/** The longest recording, which also bounds every offset into one. */
export const MAX_RECORDING_MS = 2 * 60 * 60 * 1000;
/** Segment numbers run 0–9999 per kind, about 28 hours of 10-second audio, so `MAX_RECORDING_MS` is what binds. */
export const MAX_SEGMENT_SEQ = 9999;
/** One uploaded segment, which the upload SAS does not bound, so the row and the player do. */
export const MAX_SEGMENT_BYTES = 25 * 1024 * 1024;

/**
 * What one person may do through one link in `FEEDBACK_RATE_WINDOW_MS`, taken under a lock on the link's row so two
 * tabs cannot both find room. Per person rather than per link, so a whole research session sharing one link is not
 * limited by its busiest reviewer; each is far beyond what someone typing or clicking makes.
 */
export const FEEDBACK_RATE_WINDOW_MS = 10 * 60 * 1000;
export const MAX_THREADS_PER_WINDOW = 60;
export const MAX_COMMENTS_PER_WINDOW = 120;
export const MAX_RECORDINGS_PER_WINDOW = 10;
/** Scenario runs one person may start through one link in the window: each drives a browser on the runner. */
export const MAX_RUNS_PER_WINDOW = 10;
/** Segments one person may ask to upload through one link in the window: 10-second audio and replay chunks for it all. */
export const MAX_SEGMENTS_PER_WINDOW = 400;

export const FEEDBACK_RATE_LIMITED = "that is a lot at once; wait a moment and try again";

/** How long an archived project is kept, links already dead, before the sweep deletes it and its blobs. */
export const ARCHIVED_PROJECT_DAYS = 7;

/** Most of a page title a thread keeps, which is far past any title a person reads in a list. The widget sends no more. */
export const MAX_PAGE_TITLE = 300;

/** What one project's scenarios may hold: the import is refused past any of these. */
export const MAX_SCENARIO_GROUPS = 50;
export const MAX_SCENARIOS_PER_GROUP = 100;
export const MAX_SCENARIOS_PER_PROJECT = 500;
export const MAX_SCENARIO_TITLE = 200;
export const MAX_JIRA_KEY = 40;
export const MAX_SCENARIO_TEXT = 20_000;
export const MAX_ACCEPTANCE_CRITERIA = 50;
/** One scenario's serialised recipe, so a pasted file cannot make a row a runner has to hold in memory. */
export const MAX_RECIPE_BYTES = 64 * 1024;
export const MAX_RECIPE_STEPS = 200;
export const MAX_BROWSER_ACTIONS = 100;

/** One scenario's demo script, so a pasted file cannot make a row the review page has to hold more of than a presenter reads. */
export const MAX_DEMO_BYTES = 64 * 1024;
export const MAX_DEMO_SECTIONS = 20;
/** Steps in all of a demo's sections together. */
export const MAX_DEMO_STEPS = 60;
export const MAX_DEMO_IMAGES_PER_STEP = 8;
export const MAX_DEMO_GO_LIVE = 8;
export const MAX_DEMO_GO_LIVE_LINE = 300;
export const MAX_DEMO_SECTION_TITLE = 120;
export const MAX_DEMO_CHECK = 500;
export const MAX_DEMO_CAPTION = 300;
export const MAX_DEMO_IMAGE_NAME = 100;
/** One picture a demo step shows, uploaded through the hub rather than by SAS, so the hub reads it whole. */
export const MAX_DEMO_IMAGE_BYTES = 2 * 1024 * 1024;
