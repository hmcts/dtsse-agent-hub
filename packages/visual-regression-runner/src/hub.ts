import { type RunSpec, runSpecSchema, type SeedToken, withoutTrailingSlashes } from "./spec.ts";

/**
 * The runner's calls to the hub, each with the run's own token: `/api/visual-regression-runs/{runId}/…`. A run lasts
 * hours and the hub may restart in that time, so a call that finds it unreachable or answering 5xx is tried again
 * before it fails.
 */

export interface RunProgressReport {
  phase: string;
  done: number;
  total: number;
  logTail: string;
}

export interface RunEndReport {
  status: "passed" | "differs" | "failed" | "cancelled" | "timed-out" | "interrupted";
  summary?: Record<string, unknown>;
  error?: string | null;
  reportPath?: string | null;
  logTail?: string;
}

export interface SignedFile {
  path: string;
  url: string;
}

export interface HubClient {
  spec: () => Promise<RunSpec>;
  /** Answers whether the run has been asked to stop. */
  progress: (report: RunProgressReport) => Promise<{ cancelRequested: boolean }>;
  end: (report: RunEndReport) => Promise<void>;
  /** Write-only addresses for files under the run's own folder, by their path in it. */
  uploadUrls: (paths: readonly string[]) => Promise<Record<string, string>>;
  /** One page of the baseline's captured files, with read-only addresses, and where the next page starts. */
  baselineFiles: (cursor: string | null) => Promise<{ files: SignedFile[]; next: string | null }>;
  /**
   * Tells the hub of seed tokens: `recorded`, the run's own, before anything is seeded under it, so nothing it seeds
   * goes untracked; `removed`, any whose removal the run has confirmed, its own or another's.
   */
  seeds: (body: SeedsReport) => Promise<void>;
}

export interface SeedsReport {
  recorded?: readonly SeedToken[];
  removed?: readonly SeedToken[];
}

export interface HubClientOptions {
  hubUrl: string;
  runId: string;
  token: string;
  fetch?: typeof fetch;
  attempts?: number;
  pause?: (ms: number) => Promise<void>;
}

export class HubRefused extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const RETRY_MS = 2_000;
/** The most of each list the hub's seeds route takes at once. */
const SEEDS_BATCH = 50;
/**
 * The longest error the hub keeps (`MAX_RUN_ERROR` in the hub's src/visual-regression/limits.ts), which refuses a
 * longer one. A Playwright error with its call log passes it easily, so the end is cut to fit rather than refused.
 */
const MAX_RUN_ERROR = 2_000;

/** The hub's refusal of a call, with the reason it gave, or its status when it gave none. */
async function refusal(response: Response, route: string): Promise<HubRefused> {
  const answer = (await response.json().catch(() => ({}))) as { error?: unknown };
  return new HubRefused(response.status, `the hub refused ${route}: ${typeof answer.error === "string" ? answer.error : response.status}`);
}

export function createHubClient(options: HubClientOptions): HubClient {
  const send = options.fetch ?? fetch;
  const attempts = options.attempts ?? 5;
  const pause = options.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const base = `${withoutTrailingSlashes(options.hubUrl)}/api/visual-regression-runs/${encodeURIComponent(options.runId)}`;
  const headers = (body: unknown) => ({ authorization: `Bearer ${options.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) });

  async function call(method: "GET" | "POST", route: string, body?: unknown): Promise<unknown> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let response: Response;
      try {
        response = await send(`${base}/${route}`, {
          method,
          headers: headers(body),
          body: body === undefined ? undefined : JSON.stringify(body),
          // A route the hub's sign-in check does not exempt is sent to the sign-in page, which fetch would follow and
          // hand back as a 200 HTML page.
          redirect: "manual"
        });
      } catch (error) {
        lastError = error;
        await pause(RETRY_MS * attempt);
        continue;
      }
      if (response.status >= 500) {
        lastError = new HubRefused(response.status, `the hub answered ${response.status}`);
        await pause(RETRY_MS * attempt);
        continue;
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location")?.split("?")[0] ?? "nowhere";
        throw new HubRefused(response.status, `the hub redirected ${route} to ${location}, rather than answering it`);
      }
      if (!response.ok) {
        throw await refusal(response, route);
      }
      return response.status === 204 ? undefined : await response.json();
    }
    throw lastError instanceof Error ? lastError : new Error(`the hub could not be reached for ${route}`);
  }

  return {
    spec: async () => runSpecSchema.parse(await call("GET", "spec")),
    progress: async (report) => {
      const answer = (await call("POST", "progress", {
        phase: report.phase,
        done: report.done,
        total: report.total,
        log_tail: report.logTail
      })) as { cancel_requested?: unknown };
      return { cancelRequested: answer.cancel_requested === true };
    },
    end: async (report) => {
      await call("POST", "end", {
        status: report.status,
        summary: report.summary,
        error: report.error == null ? null : report.error.slice(0, MAX_RUN_ERROR),
        report_path: report.reportPath ?? null,
        log_tail: report.logTail
      });
    },
    uploadUrls: async (paths) => ((await call("POST", "uploads", { paths })) as { urls: Record<string, string> }).urls,
    baselineFiles: async (cursor) =>
      (await call("GET", cursor === null ? "baseline" : `baseline?cursor=${encodeURIComponent(cursor)}`)) as Awaited<ReturnType<HubClient["baselineFiles"]>>,
    seeds: async (body) => {
      const recorded = body.recorded ?? [];
      const removed = body.removed ?? [];
      for (let start = 0; start < Math.max(recorded.length, removed.length, 1); start += SEEDS_BATCH) {
        await call("POST", "seeds", { recorded: recorded.slice(start, start + SEEDS_BATCH), removed: removed.slice(start, start + SEEDS_BATCH) });
      }
    }
  };
}
