import type { ClaimedRun, Hub, RunEndBody, RunningRun } from "./hub.ts";
import type { Job, Kube } from "./kube.ts";
import { describeError, type Log, withoutSecrets } from "./log.ts";
import { MANAGED_BY } from "./manifests.ts";
import type { RunnerSpec } from "./settings.ts";

/**
 * Visual regression runs: a Job per run, applied once the hub has claimed the run for this cluster. The runner reports
 * to the hub itself and ends its own run; the orchestrator ends one only when its Job shows the runner could not, and
 * deletes a Job whose runner has not stopped when its run was cancelled.
 */

export const RUN_ID_LABEL = "agent-hub.hmcts.net/visual-regression-run-id";
export const RUNNER_SELECTOR = `app.kubernetes.io/name=visual-regression-runner,app.kubernetes.io/managed-by=${MANAGED_BY}`;

/**
 * How long a claimed run may be without its Job before the Job is taken to be lost: the orchestrator applies it in the
 * pass that claims the run, so only one that died between the claim and the apply leaves a run without one.
 */
export const JOB_GRACE_MS = 2 * 60_000;
/** How long a cancelled run's runner has to stop itself, at the end of the phase it is in, before its Job is deleted. */
export const CANCEL_GRACE_MS = 10 * 60_000;
/** Time for the runner to play its clean-up once it is told to stop. */
const TERMINATION_GRACE_SECONDS = 300;
/**
 * What the Job's deadline allows beyond the run's limit. The deadline counts from when the Job is made, so it includes
 * waiting for a node and pulling the image, and the runner counts its own limit from when it starts; without this a
 * slow start would let Kubernetes kill the pod before the runner's clean-up margin came round.
 */
const START_ALLOWANCE_SECONDS = 15 * 60;
/**
 * How long a Job whose run the hub no longer has running is left before it is deleted: a runner that has just ended its
 * run is still exiting, and deleting its Job then loses the logs `ttlSecondsAfterFinished` keeps.
 */
export const ORPHAN_GRACE_MS = 2 * 60_000;
/** How long a finished Job stays for `kubectl logs`, after the run has ended. */
const FINISHED_TTL_SECONDS = 24 * 60 * 60;
/** The runner image's own user, made with this uid so that the pod can name it. */
const RUNNER_UID = 10001;
const WORK_DIR = "/work";
const MAX_RUN_END_ERROR = 2_000;

export function runJobName(runId: string): string {
  return `visual-regression-${runId}`;
}

function runLabels(runId: string): Record<string, string> {
  return { "app.kubernetes.io/name": "visual-regression-runner", "app.kubernetes.io/managed-by": MANAGED_BY, [RUN_ID_LABEL]: runId };
}

/**
 * The run's Job: one pod, never restarted, stopped at the run's limit and what it took to start. The runner's token is a plain value in the pod's
 * environment, as a virtual agent's launch token is, so the orchestrator needs no access to Secrets; it works only for
 * this run and only while it runs.
 */
export function runJob(spec: RunnerSpec, run: ClaimedRun, now: number = Date.now()): Job {
  const tagged = runLabels(run.id);
  const deadlineSeconds = run.limit_seconds + START_ALLOWANCE_SECONDS + TERMINATION_GRACE_SECONDS;
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name: runJobName(run.id), namespace: spec.namespace, labels: tagged },
    spec: {
      backoffLimit: 0,
      activeDeadlineSeconds: deadlineSeconds,
      ttlSecondsAfterFinished: FINISHED_TTL_SECONDS,
      template: {
        metadata: { labels: tagged },
        spec: {
          restartPolicy: "Never",
          serviceAccountName: spec.serviceAccount,
          automountServiceAccountToken: false,
          terminationGracePeriodSeconds: TERMINATION_GRACE_SECONDS,
          ...(spec.hostAliases.length === 0 ? {} : { hostAliases: spec.hostAliases }),
          securityContext: {
            runAsUser: RUNNER_UID,
            runAsGroup: RUNNER_UID,
            fsGroup: RUNNER_UID,
            runAsNonRoot: true,
            seccompProfile: { type: "RuntimeDefault" }
          },
          containers: [
            {
              name: "runner",
              image: spec.image,
              env: [
                { name: "HUB_URL", value: spec.hubUrl },
                { name: "RUN_ID", value: run.id },
                { name: "RUN_TOKEN", value: run.token },
                { name: "WORK_DIR", value: WORK_DIR },
                { name: "SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS", value: String(spec.allowPrivateTargets) },
                // When the deadline below stops the pod, counted from now as Kubernetes counts it from the Job being made,
                // so the runner can stop itself, and clean up, before it does.
                { name: "RUN_DEADLINE", value: new Date(now + deadlineSeconds * 1000).toISOString() }
              ],
              securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } },
              resources: {
                requests: { cpu: "1", memory: "2Gi", "ephemeral-storage": "2Gi" },
                limits: { memory: "4Gi", "ephemeral-storage": "10Gi" }
              },
              volumeMounts: [
                { name: "work", mountPath: WORK_DIR },
                { name: "shm", mountPath: "/dev/shm" }
              ]
            }
          ],
          volumes: [
            { name: "work", emptyDir: { sizeLimit: "8Gi" } },
            // Chromium shares rendered frames through /dev/shm, which is 64Mi in a container unless given more.
            { name: "shm", emptyDir: { medium: "Memory", sizeLimit: "1Gi" } }
          ]
        }
      }
    }
  };
}

/** What to do about one running run, from its Job as it is now. */
export type Verdict = { act: "wait" } | { act: "delete-job" } | ({ act: "end" } & RunEndBody);

function condition(job: Job, type: "Complete" | "Failed") {
  return job.status?.conditions?.find((entry) => entry.type === type && entry.status === "True");
}

const NO_CLEAN_UP = "its clean-up may not have played";

export function judgeRun(run: RunningRun, job: Job | undefined, now: number): Verdict {
  const cancelledAt = run.cancel_requested_at === null ? null : Date.parse(run.cancel_requested_at);
  if (job === undefined) {
    if (now - Date.parse(run.started_at) < JOB_GRACE_MS) {
      return { act: "wait" };
    }
    if (cancelledAt !== null) {
      return { act: "end", status: "cancelled", error: `the run was cancelled and its Job is gone; ${NO_CLEAN_UP}` };
    }
    return { act: "end", status: "interrupted", error: `the run's Job was lost; ${NO_CLEAN_UP}` };
  }
  const failed = condition(job, "Failed");
  if (failed !== undefined) {
    if (failed.reason === "DeadlineExceeded") {
      return { act: "end", status: "timed-out", error: `the run's Job reached its limit before the runner ended the run; ${NO_CLEAN_UP}` };
    }
    const why = [failed.reason, failed.message].filter((part) => part !== undefined && part !== "").join(": ");
    const failure = why === "" ? "the run's Job failed" : `the run's Job failed (${why})`;
    return { act: "end", status: "interrupted", error: `${failure}; ${NO_CLEAN_UP}` };
  }
  if (condition(job, "Complete") !== undefined) {
    return { act: "end", status: "interrupted", error: "the runner stopped without saying how the run ended" };
  }
  if (cancelledAt !== null && job.metadata.deletionTimestamp === undefined && now - cancelledAt >= CANCEL_GRACE_MS) {
    return { act: "delete-job" };
  }
  return { act: "wait" };
}

function finished(job: Job): boolean {
  return condition(job, "Complete") !== undefined || condition(job, "Failed") !== undefined;
}

export interface RunsDeps {
  kube: Kube;
  hub: Hub;
  runner: RunnerSpec;
  cluster: string;
  log: Log;
  now: () => number;
  /** When each Job was first seen with no running run, by Job name, kept across passes. */
  orphanedSince?: Map<string, number>;
}

export interface RunsResult {
  started: number;
  ended: number;
  errors: number;
  orphans: number;
}

function errorText(error: unknown, token: string): string {
  return fitted(withoutSecrets(describeError(error), [token]));
}

/** The run's token, which its Job carries in the runner's environment, or none when there is no Job to read it from. */
function tokenOf(job: Job | undefined): string[] {
  const template = job?.spec?.template as { spec?: { containers?: { env?: { name: string; value?: string }[] }[] } } | undefined;
  const token = template?.spec?.containers?.[0]?.env?.find((entry) => entry.name === "RUN_TOKEN")?.value;
  return token === undefined || token === "" ? [] : [token];
}

/** An error cut to the length the hub keeps, since it refuses a longer one. */
function fitted(text: string): string {
  const trimmed = text.trim() || "unknown error";
  return trimmed.length > MAX_RUN_END_ERROR ? `${trimmed.slice(0, MAX_RUN_END_ERROR - 1)}…` : trimmed;
}

/** Applies a claimed run's Job and tells the hub its name; a Job that cannot be applied ends the run. */
async function startRun({ kube, hub, runner, log, now }: RunsDeps, run: ClaimedRun): Promise<boolean> {
  const name = runJobName(run.id);
  try {
    const existing = await kube.get("jobs", name);
    if (existing !== null) {
      throw new Error(`a Job called ${name} is there already`);
    }
    await kube.apply("jobs", runJob(runner, run, now()));
    await hub.recordRunJob(run.id, name);
    log("info", "started a visual regression run", { run: run.id, kind: run.kind, job: name });
    return true;
  } catch (error) {
    const text = errorText(error, run.token);
    log("error", "could not start a visual regression run", { run: run.id, error: text });
    await hub.endRun(run.id, { status: "interrupted", error: `its Job could not be started: ${text}` }).catch((error_: unknown) => {
      log("error", "could not end a visual regression run", { run: run.id, error: describeError(error_) });
    });
    return false;
  }
}

/** Acts on one running run's verdict; `true` when it ended the run. */
async function settle({ kube, hub, log }: RunsDeps, run: RunningRun, job: Job | undefined, verdict: Verdict): Promise<boolean> {
  if (verdict.act === "delete-job" && job !== undefined) {
    await kube.delete("jobs", job.metadata.name, "Foreground");
    log("warn", "deleted the Job of a cancelled visual regression run whose runner had not stopped", { run: run.id, job: job.metadata.name });
    return false;
  }
  if (verdict.act === "end") {
    // A Job's failure message is Kubernetes', which may quote the Job and so the run's token, and can be long; one the
    // hub refused would be sent again every pass. The running list is read before the Jobs, so a runner that ended its
    // run in between looks like one that could not.
    const error = fitted(withoutSecrets(verdict.error, tokenOf(job)));
    if (!(await hub.endRun(run.id, { status: verdict.status, error }))) {
      return false;
    }
    log("warn", "ended a visual regression run its runner could not", { run: run.id, status: verdict.status, error });
    return true;
  }
  return false;
}

/**
 * One pass over runs: claim and start new ones, settle the running ones by their Jobs, and delete the Jobs of runs
 * the hub no longer has running here, which the hub has ended for want of a word from their runner. Does nothing while
 * another cluster holds the lease: a Job it started reports to the hub itself and is left to finish there.
 */
export async function reconcileRuns(deps: RunsDeps): Promise<RunsResult> {
  const result: RunsResult = { started: 0, ended: 0, errors: 0, orphans: 0 };
  const claim = await deps.hub.claimRuns(deps.cluster);
  if (!claim.active) {
    // Another cluster watches these Jobs now; a grace this one began would be spent by the time it held the lease again.
    deps.orphanedSince?.clear();
    return result;
  }
  const notStarted = new Set<string>();
  for (const run of claim.runs) {
    if (await startRun(deps, run)) {
      result.started += 1;
    } else {
      result.errors += 1;
      notStarted.add(run.id);
    }
  }
  const jobs = await runnerJobs(deps);
  await settleRunning(deps, claim.running, jobs, notStarted, result);
  await deleteOrphans(deps, claim.running, jobs, result);
  return result;
}

/** The runner Jobs this orchestrator made, by the id of the run each runs. */
async function runnerJobs(deps: RunsDeps): Promise<Map<string, Job>> {
  const jobs = new Map<string, Job>();
  for (const job of await deps.kube.list("jobs", RUNNER_SELECTOR)) {
    const runId = job.metadata.labels?.[RUN_ID_LABEL];
    if (runId !== undefined && job.metadata.labels?.["app.kubernetes.io/managed-by"] === MANAGED_BY) {
      jobs.set(runId, job);
    }
  }
  return jobs;
}

/** Ends each running run its Job says is over, but for those this pass could not start. */
async function settleRunning(
  deps: RunsDeps,
  running: readonly RunningRun[],
  jobs: ReadonlyMap<string, Job>,
  notStarted: ReadonlySet<string>,
  result: RunsResult
): Promise<void> {
  for (const run of running) {
    if (notStarted.has(run.id)) {
      continue;
    }
    const job = jobs.get(run.id);
    try {
      if (await settle(deps, run, job, judgeRun(run, job, deps.now()))) {
        result.ended += 1;
      }
    } catch (error) {
      result.errors += 1;
      deps.log("error", "could not settle a visual regression run", { run: run.id, error: describeError(error) });
    }
  }
}

/** Deletes the Jobs of runs the hub no longer has running here, which it has ended for want of a word from their runner. */
async function deleteOrphans(deps: RunsDeps, runningRuns: readonly RunningRun[], jobs: ReadonlyMap<string, Job>, result: RunsResult): Promise<void> {
  const running = new Set(runningRuns.map((run) => run.id));
  const since = deps.orphanedSince ?? new Map<string, number>();
  const orphans = new Set<string>();
  for (const [runId, job] of jobs) {
    if (running.has(runId) || finished(job) || job.metadata.deletionTimestamp !== undefined) {
      continue;
    }
    orphans.add(job.metadata.name);
    const first = since.get(job.metadata.name) ?? deps.now();
    since.set(job.metadata.name, first);
    if (deps.now() - first < ORPHAN_GRACE_MS) {
      continue;
    }
    try {
      await deps.kube.delete("jobs", job.metadata.name, "Foreground");
      result.orphans += 1;
      deps.log("warn", "deleted the Job of a visual regression run the hub no longer has running", { run: runId, job: job.metadata.name });
    } catch (error) {
      result.errors += 1;
      deps.log("error", "could not delete an orphaned visual regression Job", { run: runId, error: describeError(error) });
    }
  }
  for (const name of [...since.keys()].filter((name) => !orphans.has(name))) {
    since.delete(name);
  }
}
