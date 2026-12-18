import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";

/**
 * Draft pull requests that fix a check's differences. The check's runner sorts what it found into targets (a list type,
 * another page, or the findings shared by several) and leaves a bundle for each under `fix/` in the run's folder; a
 * team member ticks a target's findings on the run's page and the hub starts cath-service's ui-baseline-fix workflow
 * for them, which reads the bundle with its own identity, lets Claude fix what should match pip, and opens a draft
 * pull request on `fixBranch`. The hub keeps nothing of the workflow's but its run id, and reads how it went back from
 * GitHub: the workflow run's conclusion, and whether a pull request is open on the branch. Pure, so the run's page and
 * the store share the one set of states.
 */

export const FIX_REPOSITORY = "hmcts/cath-service";
export const FIX_WORKFLOW = "ui-baseline-fix.yml";
/** The branch the workflow file is read from, and the one fixes go into. */
export const FIX_DEFAULT_BRANCH = "master";
/** The label every fix pull request carries, whose bodies name the targets they cover in `fixMarker`'s form. */
export const FIX_LABEL = "claude:ui-baseline-fix";

export const FIX_STATES = ["requested", "running", "pr", "open", "no-fix", "failed"] as const;
export type FixState = (typeof FIX_STATES)[number];

/** What each state tells the team, on the run's page. */
export const FIX_STATE_LABELS: Readonly<Record<FixState, string>> = {
  requested: "Started",
  running: "Fixing",
  pr: "Draft pull request open",
  open: "Already being fixed",
  "no-fix": "Nothing to fix",
  failed: "The fix failed"
};

/** A target's id as cath-service takes it: `shared`, a list type, or a route with no step out of it. */
export const FIX_TARGET = /^(shared|[A-Z][A-Z0-9_]{2,}|(?!.*\.\.)\/[A-Za-z0-9[\]._/-]*)$/;
export const FINDING_ID = /^f-[0-9a-f]{10}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Bounds on what a check's `targets.json` may hold, well above any check of every page: it is read on every page load. */
const MAX_TARGETS = 1000;
const MAX_FINDINGS = 2000;
const MAX_PAGES = 5000;

const finding = z.object({
  id: z.string().regex(FINDING_ID),
  area: z.enum(["lists", "pages"]),
  category: z.string(),
  change: z.string(),
  detail: z.string(),
  wcag: z.string().optional(),
  pages: boundedArray(z.string(), MAX_PAGES)
});

const target = z.object({
  id: z.string().regex(FIX_TARGET),
  kind: z.enum(["list-type", "page", "shared"]),
  label: z.string(),
  slug: z.string().regex(SLUG),
  paths: z.object({ pip: z.string().nullable(), cath: z.string().nullable() }).nullable(),
  locales: boundedArray(z.string(), 2),
  findings: boundedArray(finding, MAX_FINDINGS, { min: 1 })
});

/** `fix/targets.json`, as the runner writes it. */
export const fixTargetsFile = z.object({ targets: boundedArray(target, MAX_TARGETS) });

export type FixFinding = z.infer<typeof finding>;
export type FixTarget = z.infer<typeof target>;

/** The branch the workflow pushes a target's fix to, which the hub finds its pull request by. */
export function fixBranch(slug: string, runId: string): string {
  return `ui-baseline-fix/${slug}/run-${runId}`;
}

/** The targets an open fix pull request covers, from the marker in its body. */
export function targetsInMarker(body: string | null | undefined): string[] {
  return body?.match(/<!-- ui-baseline-fix: run=\S+ targets=(\S+) -->/)?.[1]?.split(",") ?? [];
}

/** Whether nothing more will change about a fix without someone asking for it again. */
export function isSettled(state: FixState): boolean {
  return state !== "requested" && state !== "running";
}

/** Whether a target may be asked for again: never while a fix is going or its pull request is open. */
export function canAskAgain(state: FixState | undefined): boolean {
  return state === undefined || state === "no-fix" || state === "failed";
}

export interface WorkflowRunState {
  status: string;
  conclusion: string | null;
  url: string;
}

export interface PullRef {
  number: number;
  url: string;
}

/**
 * A fix's state from what GitHub says: still going while its workflow run is, then a draft pull request on its branch,
 * another fix already covering the target, nothing to fix, or a failure. A run GitHub has lost is a failure, as nothing
 * will come of it.
 */
export function settle(workflowRun: WorkflowRunState | null, pull: PullRef | null, openElsewhere: PullRef | null): { state: FixState; pr: PullRef | null } {
  if (pull !== null) {
    return { state: "pr", pr: pull };
  }
  if (workflowRun === null) {
    return { state: "failed", pr: null };
  }
  if (workflowRun.status !== "completed") {
    return { state: "running", pr: null };
  }
  if (workflowRun.conclusion !== "success") {
    return { state: "failed", pr: null };
  }
  return openElsewhere === null ? { state: "no-fix", pr: null } : { state: "open", pr: openElsewhere };
}
