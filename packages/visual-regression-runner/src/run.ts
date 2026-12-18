import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AddressGuardOptions } from "@hmcts-cft/scenario-runner/src/addresses.ts";
import {
  type CompareSummary,
  captureBatches,
  collectFiles,
  compareFileRuns,
  compareRuns,
  type FileCompareSummary,
  launchChromium,
  openBlobContainer,
  type ReportInput,
  writeReport
} from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import { checkCath } from "./cath/check.ts";
import { writeFixBundles } from "./fix/bundle.ts";
import { DATA_DIR, loadFixtures } from "./fixtures/fixtures.ts";
import type { Engine, FlowContext, FlowResult } from "./flow.ts";
import type { HubClient, RunEndReport } from "./hub.ts";
import { createRunLog, type RunLog } from "./log.ts";
import { recordBaseline } from "./pip/record.ts";
import { apiOrigins, confinedFetch } from "./reach.ts";
import { mergeCompare, reportFiles, reportPages, reportSides } from "./report-input.ts";
import { seedLedger } from "./seeds.ts";
import { capturedUrl, scopeLabel } from "./spec.ts";
import { uploadDirectory } from "./storage.ts";

/**
 * One run, from its spec to its report. A baseline records pip staging and a check compares CaTH AAT with it, each as
 * ui-baseline does (`pip/record.ts`, `cath/check.ts`); the run writes the report and uploads it, and a baseline's
 * captures with it. What a run seeded is removed however it ends. The run stops at the next phase when the hub says it
 * has been cancelled or it is close to its deadline, and at once when the process is told to stop, ending the work it
 * was doing first.
 */

export type { Engine } from "./flow.ts";

export const ENGINE: Engine = { launch: launchChromium, captureBatches, compareRuns, compareFileRuns, collectFiles, openBlobContainer, writeReport };

export interface RunOptions {
  hub: HubClient;
  workDir: string;
  engine?: Engine;
  /** Aborted when the process is told to stop: the orchestrator deleting the Job. */
  signal?: AbortSignal;
  /**
   * When the Job's own deadline stops the pod, as epoch milliseconds (`RUN_DEADLINE`). The runner stops itself by the
   * earlier of this and its own limit, less its clean-up margin either way, so a pod that started late still cleans up.
   */
  jobDeadline?: number;
  /** How long work given up when the pod is told to stop is waited for, before clean-up. */
  stopWaitMs?: number;
  addresses?: AddressGuardOptions;
  /** How long before its limit the run stops itself, so clean-up and the report of how it ended still fit. */
  cleanUpMarginMs?: number;
  /** How often the run tells the hub how it is going between phases' own reports. */
  heartbeatMs?: number;
  now?: () => number;
  write?: (text: string) => void;
  /** Puts and gets the run's files in Blob Storage. */
  fetch?: typeof fetch;
  /** Calls pip's and CaTH's APIs and Entra ID; it is held to the spec's endpoints whatever it is. */
  apiFetch?: typeof fetch;
  /** The fixtures and route data the run seeds and captures; the runner's own `data/` by default. */
  dataDir?: string;
  signInTimeoutMs?: number;
  filesWaitSeconds?: number;
}

const DEFAULT_MARGIN_MS = 10 * 60_000;
const DEFAULT_HEARTBEAT_MS = 30_000;
/** How long, once the pod is told to stop, the work given up is waited for before clean-up: its browser is being closed. */
const STOP_WAIT_MS = 15_000;
/** How long the one last word with the hub after clean-up may take: the pod's grace is spent by then. */
const LAST_WORD_MS = 10_000;

/** For a promise whose outcome no longer matters: what it was for has ended or been given up. */
function ignored(): undefined {
  return undefined;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

/** The pod was told to stop while a step was going: what the stop means is worked out afterwards. */
class Aborted extends Error {}

class Stopped extends Error {
  readonly status: "cancelled" | "timed-out" | "interrupted";

  constructor(status: "cancelled" | "timed-out" | "interrupted", message: string) {
    super(message);
    this.status = status;
  }
}

interface Progress {
  phase: string;
  done: number;
  total: number;
}

/** Whether a check found its target to differ from the baseline anywhere. */
export function differs(compare: { pages: CompareSummary | null; files: FileCompareSummary | null }): boolean {
  const pages = compare.pages?.totals;
  const files = compare.files?.totals;
  return (pages !== undefined && pages.differs + pages.notCaptured > 0) || (files !== undefined && files.differs + files.missing + files.extra > 0);
}

export async function runVerification(options: RunOptions): Promise<RunEndReport> {
  const engine = options.engine ?? ENGINE;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const spec = await options.hub.spec();
  const log: RunLog = createRunLog(() => Object.values(spec.secrets).filter((value) => value !== ""), options.write);
  const margin = options.cleanUpMarginMs ?? DEFAULT_MARGIN_MS;
  const deadline = Math.min(startedAt + spec.limit_seconds * 1000, options.jobDeadline ?? Number.POSITIVE_INFINITY) - margin;
  const reportDir = path.join(options.workDir, "report");

  let progress: Progress = { phase: "starting", done: 0, total: 0 };
  let cancelled = false;
  const report = async () => {
    try {
      const answer = await options.hub.progress({ ...progress, logTail: log.tail() });
      cancelled ||= answer.cancelRequested;
    } catch (error) {
      log.line(`the hub did not take the run's progress: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  /**
   * Why the run is to stop, or null when it is not, from what is known now, so deciding never waits on the hub. A cancel
   * the hub has asked for comes first, then the deadline, which the Job's own deadline is past by the time it sends its
   * SIGTERM, and then any other SIGTERM, which is the pod stopped under the run, as a node drain does. A cancel the last
   * heartbeat had not yet heard of is asked for once clean-up has run (`settled`).
   */
  const stopReason = (): Stopped | null => {
    if (cancelled) {
      return new Stopped("cancelled", "the run was cancelled");
    }
    if (now() > deadline) {
      return new Stopped("timed-out", `the run reached its limit of ${Math.round(spec.limit_seconds / 60)} minutes`);
    }
    if (options.signal?.aborted) {
      return new Stopped("interrupted", "the runner's pod was stopped before the run finished, such as for a node drain");
    }
    return null;
  };
  const stopIfAsked = () => {
    const reason = stopReason();
    if (reason !== null) {
      throw reason;
    }
  };
  /**
   * `work`, given up as soon as the pod is told to stop, so clean-up starts within the pod's grace rather than after a
   * phase that can outlast it. The engine's own browsers close on the same signal, and the run's is closed before
   * clean-up, which ends what `work` was doing; it is waited for a little while that happens, so nothing it does lands
   * after clean-up has removed what the run seeded.
   */
  const unlessStopped = <T>(work: Promise<T>): Promise<T> => {
    const signal = options.signal;
    if (signal === undefined) {
      return work;
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        void Promise.race([work.then(ignored, ignored), pause(options.stopWaitMs ?? STOP_WAIT_MS)]).then(() => reject(new Aborted()));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      // Once the pod is told to stop, the work given up fails as its browser closes; that is the stop, not the run failing.
      work.then(
        (value) => (signal.aborted ? undefined : resolve(value)),
        (error: unknown) => (signal.aborted ? undefined : reject(error))
      );
      work.finally(() => signal.removeEventListener("abort", onAbort)).catch(ignored);
    });
  };
  /**
   * The outcome once clean-up has run: a run stopped as interrupted or timed out by a SIGTERM may have been cancelled
   * since the last heartbeat, as deleting a cancelled run's Job sends one, so the hub is asked once, briefly.
   */
  const settled = async (stopped: RunEndReport): Promise<RunEndReport> => {
    if (!options.signal?.aborted || cancelled || (stopped.status !== "interrupted" && stopped.status !== "timed-out")) {
      return stopped;
    }
    await Promise.race([report(), pause(LAST_WORD_MS)]);
    return cancelled ? { ...stopped, status: "cancelled", error: "the run was cancelled" } : stopped;
  };
  const phase = async (name: string, total = 0) => {
    stopIfAsked();
    progress = { phase: name, done: 0, total };
    log.line(total > 0 ? `${name} (${total})` : name);
    await report();
    stopIfAsked();
  };
  const step = (done: number, total: number) => {
    progress = { ...progress, done, total };
  };
  const heartbeat = setInterval(() => void report(), options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  heartbeat.unref();

  log.line(`${spec.kind} of ${capturedUrl(spec)}, scope ${scopeLabel(spec)}`);
  const cleanUps: { label: string; work: () => Promise<void> }[] = [];
  let browser: Browser | undefined;
  let outcome: RunEndReport;
  try {
    const fixtures = await loadFixtures(options.dataDir ?? DATA_DIR);
    browser = await engine.launch();
    const context: FlowContext = {
      spec,
      fixtures,
      engine,
      hub: options.hub,
      browser,
      send: confinedFetch(apiOrigins(spec), options.apiFetch ?? fetch),
      ...(options.fetch === undefined ? {} : { blobFetch: options.fetch }),
      addresses: options.addresses ?? {},
      workDir: options.workDir,
      ledger: seedLedger(options.hub, log.line),
      log: log.line,
      phase,
      step,
      unlessStopped,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      cleanUp: (label, work) => cleanUps.push({ label, work }),
      now,
      ...(options.signInTimeoutMs === undefined ? {} : { signInTimeoutMs: options.signInTimeoutMs }),
      ...(options.filesWaitSeconds === undefined ? {} : { filesWaitSeconds: options.filesWaitSeconds })
    };
    const result = spec.kind === "baseline" ? await recordBaseline(context) : await checkCath(context);

    await phase("report");
    const sides = await reportSides(result, path.join(options.workDir, "report-input"));
    const pages = result.compare === null ? null : mergeCompare(result.compare.lists, result.compare.pages);
    const compare: ReportInput["compare"] =
      result.compare === null ? null : { pages, journeys: null, files: result.compare.files, filesDir: result.compare.filesDir };
    const written = await unlessStopped(
      engine.writeReport({
        out: reportDir,
        title: `${spec.kind === "baseline" ? "Baseline" : "Check"} of ${new URL(capturedUrl(spec)).host}`,
        kind: spec.kind,
        reference: { url: spec.reference_url, dir: sides.reference },
        target: sides.target === null ? null : { url: spec.target_url, dir: sides.target },
        compare,
        pages: reportPages(fixtures, result.ids),
        journeys: [],
        files: await reportFiles(sides.reference),
        about: {
          generatedAt: new Date(now()).toISOString(),
          scope: scopeLabel(spec),
          baselineRecordedAt: spec.kind === "check" ? await recordedAt(result) : null
        }
      })
    );

    await phase("upload");
    const uploaded = await unlessStopped(uploadDirectory(options.hub, reportDir, "report", options.fetch));
    log.line(`${written.pages} report pages, ${uploaded} files uploaded`);
    if (result.incomplete !== null) {
      // A baseline a check cannot use is not kept as one: its report says what it holds, and the run fails.
      throw new Error(result.incomplete);
    }
    if (spec.kind === "baseline") {
      log.line(`${await unlessStopped(uploadDirectory(options.hub, result.reference, "capture", options.fetch))} baseline files uploaded`);
    }
    if (spec.kind === "check" && result.compare !== null && result.target !== null) {
      await unlessStopped(uploadFixBundles(options, { spec, fixtures, result: { ...result, target: result.target, compare: result.compare } }, log));
    }

    const summary = { pages: pages?.totals ?? null, journeys: null, files: result.compare?.files?.totals ?? null, skipped: result.skipped.length };
    const found = compare !== null && differs(compare);
    outcome = { status: found ? "differs" : "passed", summary, reportPath: "report/index.html" };
  } catch (caught) {
    // After a SIGTERM, whatever failed failed because of it: the stop is the outcome, not the error it caused.
    const error = caught instanceof Aborted || options.signal?.aborted ? (stopReason() ?? caught) : caught;
    const message = error instanceof Error ? error.message : String(error);
    log.line(`stopped: ${message}`);
    outcome = error instanceof Stopped ? { status: error.status, error: message } : { status: "failed", error: message };
  } finally {
    clearInterval(heartbeat);
  }

  // Closing the browser ends any step a stop gave up, so nothing it does lands after clean-up has removed the seeds.
  await browser?.close().catch(ignored);
  await cleanUp(cleanUps, log);
  outcome = await settled(outcome);
  return { ...outcome, error: outcome.error ?? null, logTail: log.tail() };
}

/**
 * What the run's page offers draft pull requests for: a check whose differences cannot be bundled still has its report,
 * so a failure here is logged rather than failing the run.
 */
async function uploadFixBundles(
  options: RunOptions,
  {
    spec,
    fixtures,
    result
  }: { spec: FlowContext["spec"]; fixtures: FlowContext["fixtures"]; result: FlowResult & { target: string; compare: NonNullable<FlowResult["compare"]> } },
  log: RunLog
): Promise<void> {
  try {
    const out = path.join(options.workDir, "fix");
    const targets = await writeFixBundles({
      runId: spec.run_id,
      verificationId: spec.verification_id,
      compared: { lists: result.compare.lists, pages: result.compare.pages },
      fixtures,
      reference: result.reference,
      target: result.target,
      out
    });
    if (targets.length) {
      log.line(`${await uploadDirectory(options.hub, out, "fix", options.fetch)} fix files uploaded, for ${targets.length} list types and pages`);
    }
  } catch (error) {
    log.line(`the differences could not be bundled for fixing: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Runs each clean-up, the last registered first; a failure is logged and the rest still run, as the run has ended. */
async function cleanUp(cleanUps: readonly { label: string; work: () => Promise<void> }[], log: RunLog): Promise<void> {
  if (!cleanUps.length) {
    return;
  }
  log.line(`clean-up (${cleanUps.length})`);
  for (const { label, work } of cleanUps.toReversed()) {
    try {
      await work();
    } catch (error) {
      log.line(`clean-up of ${label} failed: ${error instanceof Error ? error.message : String(error)}; the next run removes it`);
    }
  }
}

/** When the baseline a check compared with was recorded, from its run.json. */
async function recordedAt(result: FlowResult): Promise<string | null> {
  return readFile(path.join(result.reference, "run.json"), "utf-8").then(
    (text) => (JSON.parse(text) as { finishedAt?: string }).finishedAt ?? null,
    () => null
  );
}
