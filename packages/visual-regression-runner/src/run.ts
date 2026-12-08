import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AddressGuardOptions } from "@hmcts-cft/scenario-runner/src/addresses.ts";
import {
  type CaptureBatch,
  type CompareOptions,
  type CompareSummary,
  captureBatches,
  compareFileRuns,
  compareJourneys,
  compareRuns,
  type FileCompareSummary,
  type JourneyCompareSummary,
  launchChromium,
  type ReportInput,
  runJourneySuite,
  writeReport
} from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import { downloadFiles, journeySuite, pageTargets } from "./captures.ts";
import type { HubClient, RunEndReport } from "./hub.ts";
import { createRunLog, type RunLog } from "./log.ts";
import { sideRuntime, signInAll } from "./side.ts";
import { capturedSide, type RunSpec, type Side, sideUrl } from "./spec.ts";
import { playSteps } from "./steps.ts";
import { downloadBaseline, uploadDirectory } from "./storage.ts";

/**
 * One run, from its spec to its report: play the side's set-up, sign in, capture its pages, journeys and files, and
 * for a check compare them with the baseline's; write the report and upload it, and a baseline's captures with it.
 * Clean-up plays however the run ends. The run stops between phases when the hub says it has been cancelled, when the
 * process is told to stop, or when it is close to its limit.
 */

/** What the engine does, injected so the run's own logic is tested without a browser. */
export interface Engine {
  launch: () => Promise<Browser>;
  captureBatches: (batches: CaptureBatch[], concurrency: number) => Promise<unknown>;
  runJourneySuite: typeof runJourneySuite;
  compareRuns: (options: CompareOptions) => Promise<CompareSummary>;
  compareJourneys: typeof compareJourneys;
  compareFileRuns: typeof compareFileRuns;
  writeReport: (input: ReportInput) => Promise<{ pages: number }>;
}

export const ENGINE: Engine = { launch: launchChromium, captureBatches, runJourneySuite, compareRuns, compareJourneys, compareFileRuns, writeReport };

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
  addresses?: AddressGuardOptions;
  /** How long before its limit the run stops itself, so clean-up and the report of how it ended still fit. */
  cleanUpMarginMs?: number;
  /** How often the run tells the hub how it is going between phases' own reports. */
  heartbeatMs?: number;
  now?: () => number;
  write?: (text: string) => void;
  /** Puts and gets the run's files in Blob Storage. */
  fetch?: typeof fetch;
}

/** Pages captured at once in the one browser; the services are test environments, and are not to be loaded hard. */
const CAPTURE_CONCURRENCY = 4;
const DEFAULT_MARGIN_MS = 10 * 60_000;
const DEFAULT_HEARTBEAT_MS = 30_000;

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

/** The parts of the report's input that come from the spec alone. */
function reportOutline(spec: RunSpec): Pick<ReportInput, "pages" | "journeys" | "files"> {
  return {
    pages: spec.pages.map((page) => ({
      id: page.id,
      description: page.description,
      listType: page.list_type,
      tickets: page.tickets,
      referencePath: page.reference,
      targetPath: page.target
    })),
    journeys: spec.journeys.map((journey) => ({ id: journey.id, description: journey.description })),
    files: spec.files.map((file) => ({ id: file.id, kind: file.kind, description: file.description, page: file.page }))
  };
}

/** Whether a check found its target to differ from the baseline anywhere. */
export function differs(compare: { pages: CompareSummary | null; journeys: JourneyCompareSummary | null; files: FileCompareSummary | null }): boolean {
  const pages = compare.pages?.totals;
  const journeys = compare.journeys?.totals;
  const files = compare.files?.totals;
  return (
    (pages !== undefined && pages.differs + pages.notCaptured > 0) ||
    (journeys !== undefined && journeys.differs + journeys.notRun > 0) ||
    (files !== undefined && files.differs + files.missing + files.extra > 0)
  );
}

export async function runVerification(options: RunOptions): Promise<RunEndReport> {
  const engine = options.engine ?? ENGINE;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const spec = await options.hub.spec();
  const log: RunLog = createRunLog(() => Object.values(spec.secrets).filter((value) => value !== ""), options.write);
  const side: Side = capturedSide(spec);
  const runtime = sideRuntime(spec, side, options.addresses);
  const margin = options.cleanUpMarginMs ?? DEFAULT_MARGIN_MS;
  const deadline = Math.min(startedAt + spec.limit_seconds * 1000, options.jobDeadline ?? Number.POSITIVE_INFINITY) - margin;
  const dirs = {
    captured: path.join(options.workDir, side),
    reference: path.join(options.workDir, "reference"),
    compare: path.join(options.workDir, "compare"),
    report: path.join(options.workDir, "report")
  };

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
   * Why the run is to stop, or null when it is not. The deadline comes first: the Job's own deadline sends the SIGTERM
   * that stops it, and by then the runner is past its deadline too. A SIGTERM is a cancel only when the hub says so,
   * which is asked once more before deciding, since the heartbeat that last asked may be 30 seconds old: deleting a
   * cancelled run's Job sends one. Any other is the pod stopped under the run, as a node drain does.
   */
  const stopReason = async (): Promise<Stopped | null> => {
    if (now() > deadline) {
      return new Stopped("timed-out", `the run reached its limit of ${Math.round(spec.limit_seconds / 60)} minutes`);
    }
    if (options.signal?.aborted && !cancelled) {
      await report();
    }
    if (cancelled) {
      return new Stopped("cancelled", "the run was cancelled");
    }
    if (options.signal?.aborted) {
      return new Stopped("interrupted", "the runner's pod was stopped before the run finished, such as for a node drain");
    }
    return null;
  };
  const stopIfAsked = async () => {
    const reason = await stopReason();
    if (reason !== null) {
      throw reason;
    }
  };
  /**
   * `work`, given up as soon as the pod is told to stop, so clean-up starts within the pod's grace rather than after a
   * phase that can outlast it. What `work` was doing goes on until the browser is closed, which ends it.
   */
  const unlessStopped = <T>(work: Promise<T>): Promise<T> => {
    const signal = options.signal;
    if (signal === undefined) {
      return work;
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new Aborted());
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
  };
  const phase = async (name: string, total = 0) => {
    await stopIfAsked();
    progress = { phase: name, done: 0, total };
    log.line(total > 0 ? `${name} (${total})` : name);
    await report();
    await stopIfAsked();
  };
  const step = (done: number, total: number) => {
    progress = { ...progress, done, total };
  };
  const heartbeat = setInterval(() => void report(), options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  heartbeat.unref();

  const scope = spec.scope_value ? `${spec.scope} ${spec.scope_value}` : spec.scope;
  log.line(`${spec.kind} of ${sideUrl(spec, side)} with set-up version ${spec.setup_version}, scope ${scope}`);
  let browser: Browser | undefined;
  let outcome: RunEndReport;
  try {
    browser = await engine.launch();
    const open = browser;
    await phase("set-up", spec.set_up[side].length);
    const setUpContext = await open.newContext();
    try {
      await unlessStopped(playSteps(setUpContext, spec.set_up[side], runtime));
    } finally {
      await setUpContext.close();
    }

    await phase("sign-in", spec.sign_ins.length);
    const signIns = await unlessStopped(signInAll(open, spec, side, runtime));

    const targets = pageTargets(spec, side, runtime, signIns);
    await phase("pages", targets.length);
    await mkdir(dirs.captured, { recursive: true });
    const targetsFile = path.join(options.workDir, `${side}-targets.json`);
    await writeFile(targetsFile, JSON.stringify(targets));
    await unlessStopped(
      engine.captureBatches([{ targetsFile, settings: { outDir: path.join(dirs.captured, "pages") }, onCaptured: step }], CAPTURE_CONCURRENCY)
    );

    await phase("journeys", spec.journeys.length);
    await unlessStopped(
      engine.runJourneySuite(journeySuite(spec, side, runtime, signIns), { outDir: path.join(dirs.captured, "journeys"), locales: ["en"], onRun: step })
    );

    await phase("files", spec.files.length);
    const files = await unlessStopped(downloadFiles(open, spec, side, runtime, signIns, path.join(dirs.captured, "files")));
    if (files.missing.length > 0) {
      log.line(`not given by the service: ${files.missing.join(", ")}`);
    }

    let compare: ReportInput["compare"] = null;
    if (spec.kind === "check") {
      await phase("baseline");
      const count = await unlessStopped(downloadBaseline(options.hub, dirs.reference, options.fetch));
      log.line(`${count} baseline files`);
      await phase("compare", 3);
      // The baseline holds the verification's whole scope, and a check captures only its own, so each comparison keeps
      // to what this check captured; the rest of the baseline is not missing from it.
      const pages = await unlessStopped(
        engine.compareRuns({
          source: path.join(dirs.reference, "pages"),
          target: path.join(dirs.captured, "pages"),
          out: path.join(dirs.compare, "pages"),
          only: spec.pages.map((page) => page.id)
        })
      );
      step(1, 3);
      const journeys = await unlessStopped(
        engine.compareJourneys({
          source: path.join(dirs.reference, "journeys"),
          target: path.join(dirs.captured, "journeys"),
          out: path.join(dirs.compare, "journeys"),
          only: spec.journeys.map((journey) => journey.id)
        })
      );
      step(2, 3);
      const filesDir = path.join(dirs.compare, "files");
      const compared = await unlessStopped(
        engine.compareFileRuns({
          source: path.join(dirs.reference, "files"),
          target: path.join(dirs.captured, "files"),
          out: filesDir,
          only: spec.files.map((file) => file.id)
        })
      );
      compare = { pages, journeys, files: compared, filesDir };
    }

    await phase("report");
    const written = await engine.writeReport({
      out: dirs.report,
      title: `${spec.kind === "baseline" ? "Baseline" : "Check"} of ${new URL(sideUrl(spec, side)).host}`,
      kind: spec.kind,
      reference: { url: spec.reference_url, dir: dirs.reference },
      target: spec.kind === "check" ? { url: spec.target_url, dir: dirs.captured } : null,
      compare,
      ...reportOutline(spec),
      about: {
        generatedAt: new Date(now()).toISOString(),
        setupVersion: spec.setup_version,
        scope: spec.scope_value ? `${spec.scope} ${spec.scope_value}` : spec.scope,
        baselineRecordedAt: null
      }
    });

    await phase("upload");
    const uploaded = await uploadDirectory(options.hub, dirs.report, "report", options.fetch);
    log.line(`${written.pages} report pages, ${uploaded} files uploaded`);
    if (spec.kind === "baseline") {
      log.line(`${await uploadDirectory(options.hub, dirs.captured, "capture", options.fetch)} baseline files uploaded`);
    }

    const summary = { pages: compare?.pages?.totals ?? null, journeys: compare?.journeys?.totals ?? null, files: compare?.files?.totals ?? null };
    const found = compare !== null && differs(compare);
    outcome = { status: found ? "differs" : "passed", summary, reportPath: "report/index.html" };
  } catch (caught) {
    const error = caught instanceof Aborted ? ((await stopReason()) ?? caught) : caught;
    const message = error instanceof Error ? error.message : String(error);
    log.line(`stopped: ${message}`);
    outcome = error instanceof Stopped ? { status: error.status, error: message } : { status: "failed", error: message };
  } finally {
    clearInterval(heartbeat);
  }

  await cleanUp(browser, spec, side, runtime, log);
  await browser?.close().catch(() => undefined);
  return { ...outcome, error: outcome.error ?? null, logTail: log.tail() };
}

/** Plays the side's clean-up in a context of its own; a failure is logged, as the run has ended already. */
async function cleanUp(browser: Browser | undefined, spec: RunSpec, side: Side, runtime: ReturnType<typeof sideRuntime>, log: RunLog): Promise<void> {
  const steps = spec.clean_up[side];
  if (browser === undefined || steps.length === 0) {
    return;
  }
  log.line(`clean-up (${steps.length})`);
  let context: Awaited<ReturnType<Browser["newContext"]>> | undefined;
  try {
    context = await browser.newContext();
    await playSteps(context, steps, runtime);
  } catch (error) {
    log.line(`clean-up failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context?.close().catch(() => undefined);
  }
}
