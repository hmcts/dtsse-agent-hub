import { describe, expect, it } from "vitest";
import type { ClaimedRun, Hub, RunClaim, RunEndBody, RunningRun } from "./hub.ts";
import { type Job, type Kube, KubeError } from "./kube.ts";
import type { Log } from "./log.ts";
import { CANCEL_GRACE_MS, JOB_GRACE_MS, judgeRun, ORPHAN_GRACE_MS, RUN_ID_LABEL, reconcileRuns, runJob, runJobName } from "./runs.ts";
import type { RunnerSpec } from "./settings.ts";

const RUN = "0f8a6a1e-1234-4000-8000-000000000001";
const OTHER = "1a2b3c4d-1234-4000-8000-000000000002";
const T0 = Date.parse("2026-12-03T10:00:00.000Z");

const RUNNER: RunnerSpec = {
  namespace: "dtsse",
  image: `registry/runner@sha256:${"d".repeat(64)}`,
  serviceAccount: "default",
  hubUrl: "https://hub",
  allowPrivateTargets: true,
  hostAliases: [{ ip: "10.10.73.250", hostnames: ["build.hmcts.net"] }]
};

function claimed(overrides: Partial<ClaimedRun> = {}): ClaimedRun {
  return { id: RUN, kind: "check", token: "ahr_secret-token", limit_seconds: 10_800, ...overrides };
}

function running(overrides: Partial<RunningRun> = {}): RunningRun {
  return { id: RUN, job_name: runJobName(RUN), started_at: new Date(T0).toISOString(), cancel_requested_at: null, ...overrides };
}

function job(runId: string, status: Job["status"] = { active: 1 }, extra: Partial<Job["metadata"]> = {}): Job {
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: runJobName(runId),
      labels: { "app.kubernetes.io/name": "visual-regression-runner", "app.kubernetes.io/managed-by": "agent-hub-orchestrator", [RUN_ID_LABEL]: runId },
      ...extra
    },
    status
  };
}

const failed = (reason: string, message?: string): Job["status"] => ({ failed: 1, conditions: [{ type: "Failed", status: "True", reason, message }] });

function envOf(manifest: Job): Record<string, string> {
  const template = manifest.spec?.template as { spec: { containers: { env: { name: string; value: string }[] }[] } };
  const container = template.spec.containers[0];
  return Object.fromEntries((container?.env ?? []).map((entry) => [entry.name, entry.value]));
}

describe("runJob", () => {
  it("should run the runner once, as its own user, stopped at the run's limit and kept a day after", () => {
    // Act
    const manifest = runJob(RUNNER, claimed());

    // Assert
    expect(manifest.metadata).toEqual({
      name: `visual-regression-${RUN}`,
      namespace: "dtsse",
      labels: { "app.kubernetes.io/name": "visual-regression-runner", "app.kubernetes.io/managed-by": "agent-hub-orchestrator", [RUN_ID_LABEL]: RUN }
    });
    expect(manifest.spec).toMatchObject({
      backoffLimit: 0,
      activeDeadlineSeconds: 10_800 + 15 * 60 + 300,
      ttlSecondsAfterFinished: 86_400,
      template: {
        spec: {
          restartPolicy: "Never",
          automountServiceAccountToken: false,
          hostAliases: RUNNER.hostAliases,
          securityContext: { runAsUser: 10001, runAsNonRoot: true },
          containers: [{ image: RUNNER.image, securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } } }]
        }
      }
    });
    expect(runJobName(RUN).length).toBeLessThanOrEqual(63);
  });

  it("should tell the runner its hub, run, token, whether it may reach private addresses and when its Job stops it", () => {
    expect(envOf(runJob(RUNNER, claimed(), Date.parse("2026-12-08T09:00:00.000Z")))).toEqual({
      HUB_URL: "https://hub",
      RUN_ID: RUN,
      RUN_TOKEN: "ahr_secret-token",
      WORK_DIR: "/work",
      SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true",
      RUN_DEADLINE: "2026-12-08T12:20:00.000Z"
    });
  });

  it("should leave out host aliases when there are none", () => {
    const manifest = runJob({ ...RUNNER, hostAliases: [] }, claimed());

    expect(manifest.spec?.template).not.toHaveProperty("spec.hostAliases");
  });
});

describe("judgeRun", () => {
  it("should wait for a run whose Job is running", () => {
    expect(judgeRun(running(), job(RUN), T0 + 60 * 60_000)).toEqual({ act: "wait" });
  });

  it("should wait a little for the Job of a run just claimed", () => {
    expect(judgeRun(running(), undefined, T0 + JOB_GRACE_MS - 1)).toEqual({ act: "wait" });
  });

  it("should end a run as interrupted when its Job is lost", () => {
    expect(judgeRun(running(), undefined, T0 + JOB_GRACE_MS)).toEqual({
      act: "end",
      status: "interrupted",
      error: "the run's Job was lost; its clean-up may not have played"
    });
  });

  it("should end a cancelled run as cancelled when its Job is gone", () => {
    const run = running({ cancel_requested_at: new Date(T0).toISOString() });

    expect(judgeRun(run, undefined, T0 + JOB_GRACE_MS)).toMatchObject({ act: "end", status: "cancelled" });
  });

  it("should end a run as timed out when its Job reached its deadline", () => {
    expect(judgeRun(running(), job(RUN, failed("DeadlineExceeded")), T0)).toMatchObject({ act: "end", status: "timed-out" });
  });

  it("should end a run as interrupted when its Job failed, saying why", () => {
    expect(judgeRun(running(), job(RUN, failed("BackoffLimitExceeded", "Job has reached the specified backoff limit")), T0)).toEqual({
      act: "end",
      status: "interrupted",
      error: "the run's Job failed (BackoffLimitExceeded: Job has reached the specified backoff limit); its clean-up may not have played"
    });
    expect(judgeRun(running(), job(RUN, { conditions: [{ type: "Failed", status: "True" }] }), T0)).toMatchObject({
      error: "the run's Job failed; its clean-up may not have played"
    });
  });

  it("should end a run as interrupted when its runner finished without ending it", () => {
    const complete = job(RUN, { succeeded: 1, conditions: [{ type: "Complete", status: "True" }] });

    expect(judgeRun(running(), complete, T0)).toEqual({ act: "end", status: "interrupted", error: "the runner stopped without saying how the run ended" });
  });

  it("should ignore a condition that is not true", () => {
    expect(judgeRun(running(), job(RUN, { active: 1, conditions: [{ type: "Failed", status: "False" }] }), T0)).toEqual({ act: "wait" });
  });

  it("should give a cancelled run's runner time to stop itself, then delete its Job, once", () => {
    const run = running({ cancel_requested_at: new Date(T0).toISOString() });

    expect(judgeRun(run, job(RUN), T0 + CANCEL_GRACE_MS - 1)).toEqual({ act: "wait" });
    expect(judgeRun(run, job(RUN), T0 + CANCEL_GRACE_MS)).toEqual({ act: "delete-job" });
    expect(judgeRun(run, job(RUN, { active: 1 }, { deletionTimestamp: new Date(T0).toISOString() }), T0 + CANCEL_GRACE_MS)).toEqual({ act: "wait" });
  });
});

function setup(claim: RunClaim, jobs: Job[] = []) {
  const store = new Map(jobs.map((entry) => [entry.metadata.name, entry]));
  const calls: string[] = [];
  const failing = new Set<string>();
  const guard = (call: string) => {
    calls.push(call);
    if (failing.has(call)) {
      throw new KubeError(`${call} refused: RUN_TOKEN=ahr_secret-token`, 422);
    }
  };
  const kube = {
    async get(_kind: string, name: string) {
      guard(`get ${name}`);
      return store.get(name) ?? null;
    },
    async list() {
      guard("list");
      return [...store.values()];
    },
    async apply(_kind: string, body: Job) {
      guard(`apply ${body.metadata.name}`);
      store.set(body.metadata.name, body);
      return body;
    },
    async delete(_kind: string, name: string, propagation?: string) {
      guard(`delete ${name} ${propagation}`);
      return store.delete(name);
    },
    async patchScale() {
      throw new Error("not for runs");
    }
  } as unknown as Kube;
  const recorded: string[] = [];
  const ended: { id: string; body: RunEndBody }[] = [];
  const refusing = new Set<string>();
  const endedAlready = new Set<string>();
  const hub = {
    claimRuns: async () => claim,
    recordRunJob: async (id: string, name: string) => {
      recorded.push(`${id} ${name}`);
    },
    endRun: async (id: string, body: RunEndBody) => {
      if (refusing.has(id)) {
        throw new Error("the hub is down");
      }
      if (endedAlready.has(id)) {
        return false;
      }
      ended.push({ id, body });
      return true;
    }
  } as unknown as Hub;
  const logs: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
  const log: Log = (level, message, fields) => logs.push({ level, message, fields });
  const clock = { at: T0 + JOB_GRACE_MS };
  const deps = { kube, hub, runner: RUNNER, cluster: "cft-preview-00", log, now: () => clock.at, orphanedSince: new Map<string, number>() };
  /** A pass, and then another once an orphaned Job has been left the grace it gets. */
  const passAfterGrace = async () => {
    await reconcileRuns(deps);
    clock.at += ORPHAN_GRACE_MS;
    return await reconcileRuns(deps);
  };
  return { store, calls, failing, recorded, ended, refusing, endedAlready, logs, clock, claim, pass: () => reconcileRuns(deps), passAfterGrace };
}

describe("reconcileRuns", () => {
  it("should do nothing while another cluster holds the lease", async () => {
    // Arrange
    const t = setup({ active: false }, [job(OTHER)]);

    // Act
    const result = await t.pass();

    // Assert
    expect(result).toEqual({ started: 0, ended: 0, errors: 0, orphans: 0 });
    expect(t.calls).toEqual([]);
  });

  it("should apply a claimed run's Job and tell the hub its name, and then leave it to run", async () => {
    // Arrange
    const t = setup({ active: true, runs: [claimed()], running: [running()] });

    // Act
    const result = await t.pass();

    // Assert
    expect(result).toEqual({ started: 1, ended: 0, errors: 0, orphans: 0 });
    expect(t.store.has(runJobName(RUN))).toBe(true);
    expect(t.recorded).toEqual([`${RUN} ${runJobName(RUN)}`]);
    expect(t.ended).toEqual([]);
  });

  it("should end a claimed run as interrupted when its Job cannot be applied, quoting no token", async () => {
    // Arrange
    const t = setup({ active: true, runs: [claimed()], running: [running()] });
    t.failing.add(`apply ${runJobName(RUN)}`);

    // Act
    const result = await t.pass();

    // Assert
    expect(result).toEqual({ started: 0, ended: 0, errors: 1, orphans: 0 });
    expect(t.ended).toHaveLength(1);
    expect(t.ended[0]?.body.status).toBe("interrupted");
    expect(t.ended[0]?.body.error).toMatch(/^its Job could not be started: /);
    expect(JSON.stringify([t.ended, t.logs])).not.toContain("ahr_secret-token");
  });

  it("should refuse to start a run whose Job's name is taken already", async () => {
    // Arrange
    const t = setup({ active: true, runs: [claimed()], running: [running()] }, [job(RUN)]);

    // Act
    await t.pass();

    // Assert
    expect(t.calls).not.toContain(`apply ${runJobName(RUN)}`);
    expect(t.ended[0]?.body.error).toBe(`its Job could not be started: a Job called ${runJobName(RUN)} is there already`);
  });

  it("should log a run it could neither start nor end, and go on", async () => {
    // Arrange
    const t = setup({ active: true, runs: [claimed(), claimed({ id: OTHER })], running: [running(), running({ id: OTHER })] });
    t.failing.add(`apply ${runJobName(RUN)}`);
    t.refusing.add(RUN);

    // Act
    const result = await t.pass();

    // Assert
    expect(result).toEqual({ started: 1, ended: 0, errors: 1, orphans: 0 });
    expect(t.logs).toContainEqual({ level: "error", message: "could not end a visual regression run", fields: { run: RUN, error: "the hub is down" } });
  });

  it("should end the runs whose Jobs say their runner could not, and delete a cancelled run's Job that has not stopped", async () => {
    // Arrange
    const lost = "3c4d5e6f-1234-4000-8000-000000000004";
    const cancelled = "4d5e6f70-1234-4000-8000-000000000005";
    const t = setup(
      {
        active: true,
        runs: [],
        running: [
          running(),
          running({ id: OTHER }),
          running({ id: lost }),
          running({ id: cancelled, cancel_requested_at: new Date(T0 - CANCEL_GRACE_MS).toISOString() })
        ]
      },
      [job(RUN), job(OTHER, failed("DeadlineExceeded")), job(cancelled)]
    );

    // Act
    const result = await t.pass();

    // Assert
    expect(result).toEqual({ started: 0, ended: 2, errors: 0, orphans: 0 });
    expect(t.ended.map((entry) => `${entry.id} ${entry.body.status}`)).toEqual([`${OTHER} timed-out`, `${lost} interrupted`]);
    expect(t.calls).toContain(`delete ${runJobName(cancelled)} Foreground`);
  });

  it("should count a run it could not settle as an error and go on to the next", async () => {
    // Arrange
    const t = setup({ active: true, runs: [], running: [running(), running({ id: OTHER })] }, [job(OTHER, failed("DeadlineExceeded"))]);
    t.refusing.add(RUN);

    // Act
    const result = await t.pass();

    // Assert
    expect(result).toEqual({ started: 0, ended: 1, errors: 1, orphans: 0 });
    expect(t.logs).toContainEqual(expect.objectContaining({ message: "could not settle a visual regression run" }));
  });

  it("should delete a running Job whose run the hub no longer has running here, and leave a finished one", async () => {
    // Arrange
    const finished = "5e6f7081-1234-4000-8000-000000000006";
    const deleting = "6f708192-1234-4000-8000-000000000007";
    const unlabelled = { ...job(OTHER), metadata: { name: "someone-elses", labels: { "app.kubernetes.io/name": "visual-regression-runner" } } };
    const t = setup({ active: true, runs: [], running: [] }, [
      job(OTHER),
      job(finished, { succeeded: 1, conditions: [{ type: "Complete", status: "True" }] }),
      job(deleting, { active: 1 }, { deletionTimestamp: new Date(T0).toISOString() }),
      unlabelled
    ]);

    // Act
    const result = await t.passAfterGrace();

    // Assert
    expect(result).toEqual({ started: 0, ended: 0, errors: 0, orphans: 1 });
    expect(t.calls.filter((call) => call.startsWith("delete"))).toEqual([`delete ${runJobName(OTHER)} Foreground`]);
  });

  it("should leave an orphaned Job for its grace, as a runner that has just ended its run is still exiting", async () => {
    // Arrange
    const t = setup({ active: true, runs: [], running: [] }, [job(OTHER)]);

    // Act
    const first = await t.pass();
    t.clock.at += ORPHAN_GRACE_MS - 1;
    const second = await t.pass();

    // Assert
    expect([first.orphans, second.orphans]).toEqual([0, 0]);
    expect(t.calls.filter((call) => call.startsWith("delete"))).toEqual([]);
  });

  it("should cut a Job's long failure message to what the hub keeps, so the hub takes it", async () => {
    // Arrange
    const t = setup({ active: true, runs: [], running: [running()] }, [job(RUN, failed("BackoffLimitExceeded", "x".repeat(5_000)))]);

    // Act
    await t.pass();

    // Assert
    expect(t.ended[0]?.body.error.length).toBeLessThanOrEqual(2_000);
    expect(t.ended[0]?.body.status).toBe("interrupted");
  });

  it("should take the run's token out of a Job's failure message before the hub or the log sees it", async () => {
    // Arrange
    const failing = { ...runJob(RUNNER, claimed()), status: failed("PodFailurePolicy", "container runner with RUN_TOKEN=ahr_secret-token failed") };
    const t = setup({ active: true, runs: [], running: [running()] }, [failing]);

    // Act
    await t.pass();

    // Assert
    expect(t.ended[0]?.body.error).not.toContain("ahr_secret-token");
    expect(JSON.stringify(t.logs)).not.toContain("ahr_secret-token");
  });

  it("should start an orphaned Job's grace again once this cluster holds the lease again", async () => {
    // Arrange
    const t = setup({ active: true, runs: [], running: [] }, [job(OTHER)]);
    await t.pass();
    t.claim.active = false;
    await t.pass();
    t.claim.active = true;
    t.clock.at += ORPHAN_GRACE_MS;

    // Act
    const result = await t.pass();

    // Assert
    expect(result.orphans).toBe(0);
    expect(t.calls.filter((call) => call.startsWith("delete"))).toEqual([]);
  });

  it("should neither count nor log a run its runner ended while the pass was reading its Job", async () => {
    // Arrange
    const t = setup({ active: true, runs: [], running: [running()] }, [job(RUN, { succeeded: 1, conditions: [{ type: "Complete", status: "True" }] })]);
    t.endedAlready.add(RUN);

    // Act
    const result = await t.pass();

    // Assert
    expect(result).toEqual({ started: 0, ended: 0, errors: 0, orphans: 0 });
    expect(t.logs.filter((entry) => entry.message === "ended a visual regression run its runner could not")).toEqual([]);
  });

  it("should count an orphaned Job it could not delete as an error", async () => {
    // Arrange
    const t = setup({ active: true, runs: [], running: [] }, [job(OTHER)]);
    t.failing.add(`delete ${runJobName(OTHER)} Foreground`);

    // Act
    const result = await t.passAfterGrace();

    // Assert
    expect(result).toEqual({ started: 0, ended: 0, errors: 1, orphans: 0 });
  });
});
