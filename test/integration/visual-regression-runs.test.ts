import { beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import { decodeEvent, HUB_CHANNEL } from "../../src/realtime/events.ts";
import {
  cancelRun,
  claimRuns,
  endRun,
  getRun,
  listRuns,
  recordRunJob,
  reportRunProgress,
  runnerRun,
  runReportPath,
  runSpec,
  startRun
} from "../../src/visual-regression/run-store.ts";
import { verificationSetup } from "../../src/visual-regression/setup.ts";
import { clearSecret, currentSetup, runSecrets, saveSetup, secretNames, setSecret, setupVersion } from "../../src/visual-regression/setup-store.ts";
import { archiveVerification, createVerification } from "../../src/visual-regression/store.ts";
import { sweepVisualRegression } from "../../src/visual-regression/sweep.ts";
import { connect, insertUser, person, prisma, resetDatabase } from "./database.ts";

/**
 * A verification's set-up, secrets and runs through Postgres. Alice owns the verification, Bob is on its team and Carol
 * is nobody to it.
 */

const ALICE = person("alice");
const BOB = person("bob");
const CAROL = person("carol");

const PIP = "https://pip-frontend.test.platform.hmcts.net";
const CATH = "https://cath.aat.platform.hmcts.net";
const SECRET = "a session secret long enough to seal with, for these tests only";
const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-12-03T09:00:00Z");

const SETUP = verificationSetup.parse({ pages: [{ id: "home", reference: "/", target: "/" }] });

let verificationId = "";

beforeEach(async () => {
  await resetDatabase();
  for (const who of [ALICE, BOB, CAROL]) {
    await insertUser(who);
  }
  const made = await createVerification(prisma, ALICE.oid, {
    name: "CaTH release 4",
    referenceUrl: PIP,
    targetUrl: CATH,
    scope: "all",
    scopeValue: null,
    memberOids: [BOB.oid],
    retentionDays: 30
  });
  verificationId = made.id;
});

async function refusal(work: Promise<unknown>): Promise<number> {
  try {
    await work;
  } catch (error) {
    if (error instanceof HttpError) {
      return error.status;
    }
    throw error;
  }
  throw new Error("expected a refusal");
}

async function announced(act: () => Promise<unknown>): Promise<string[]> {
  const listener = await connect();
  try {
    const heard: string[] = [];
    listener.on("notification", (notification) => {
      const event = decodeEvent(notification.payload);
      if (event?.type === "visual_regression") {
        heard.push(event.verification_id);
      }
    });
    await listener.query(`LISTEN ${HUB_CHANNEL}`);
    await act();
    await listener.query("SELECT 1");
    return heard;
  } finally {
    await listener.end();
  }
}

/** A baseline that has run and passed, so the verification has one to check against. */
async function recordedBaseline(at: Date = T0): Promise<string> {
  const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, at);
  await claimRuns(prisma, 10, at);
  await endRun(prisma, run.id, { status: "passed", reportPath: `runs/${run.id}/report` }, at);
  return run.id;
}

describe("visual regression set-up", () => {
  it("should have no set-up until the owner saves one", async () => {
    // Act
    const setup = await currentSetup(prisma, BOB.oid, verificationId);

    // Assert
    expect(setup).toBeNull();
  });

  it("should save each set-up as the next version and keep the earlier ones", async () => {
    // Arrange
    await saveSetup(prisma, ALICE.oid, verificationId, SETUP, T0);
    const second = verificationSetup.parse({ pages: [...(SETUP.pages ?? []), { id: "faq", reference: "/faq", target: "/help" }] });

    // Act
    const saved = await saveSetup(prisma, ALICE.oid, verificationId, second, T0);

    // Assert
    expect(saved).toMatchObject({ version: 2, savedBy: { oid: ALICE.oid } });
    expect((await currentSetup(prisma, BOB.oid, verificationId))?.setup.pages).toHaveLength(2);
    expect((await setupVersion(prisma, BOB.oid, verificationId, 1)).setup.pages).toHaveLength(1);
  });

  it("should let the owner alone save a set-up, and hide it from someone off the team", async () => {
    // Act
    const statuses = [
      await refusal(saveSetup(prisma, BOB.oid, verificationId, SETUP)),
      await refusal(saveSetup(prisma, CAROL.oid, verificationId, SETUP)),
      await refusal(currentSetup(prisma, CAROL.oid, verificationId))
    ];

    // Assert
    expect(statuses).toEqual([403, 404, 404]);
  });

  it("should announce a saved set-up", async () => {
    // Act
    const heard = await announced(() => saveSetup(prisma, ALICE.oid, verificationId, SETUP));

    // Assert
    expect(heard).toEqual([verificationId]);
  });
});

describe("visual regression secrets", () => {
  it("should show the team the secrets' names and hand the values only to a run", async () => {
    // Arrange
    await setSecret(prisma, ALICE.oid, verificationId, { name: "pip_password", value: "hunter2" }, SECRET);
    await setSecret(prisma, ALICE.oid, verificationId, { name: "cath_password", value: "correct horse" }, SECRET);

    // Act
    const names = await secretNames(prisma, BOB.oid, verificationId, SECRET);
    const values = await runSecrets(prisma, verificationId, SECRET);

    // Assert
    expect(names).toEqual(["cath_password", "pip_password"]);
    expect(values).toEqual({ pip_password: "hunter2", cath_password: "correct horse" });
    const stored = await prisma.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { secrets: true } });
    expect(stored.secrets).not.toContain("hunter2");
  });

  it("should clear a secret, and store nothing once none are left", async () => {
    // Arrange
    await setSecret(prisma, ALICE.oid, verificationId, { name: "pip_password", value: "hunter2" }, SECRET);

    // Act
    const names = await clearSecret(prisma, ALICE.oid, verificationId, "pip_password", SECRET);

    // Assert
    expect(names).toEqual([]);
    const stored = await prisma.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { secrets: true } });
    expect(stored.secrets).toBeNull();
  });

  it("should let the owner alone change a secret", async () => {
    // Act
    const status = await refusal(setSecret(prisma, BOB.oid, verificationId, { name: "pip_password", value: "x" }, SECRET));

    // Assert
    expect(status).toBe(403);
  });
});

describe("visual regression runs", () => {
  beforeEach(async () => {
    await saveSetup(prisma, ALICE.oid, verificationId, SETUP, T0);
  });

  it("should refuse a run before the set-up is saved", async () => {
    // Arrange
    await prisma.visualRegressionVerification.update({ where: { id: verificationId }, data: { setupVersion: null } });

    // Act
    const status = await refusal(startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }));

    // Assert
    expect(status).toBe(409);
  });

  it("should refuse a check before there is a baseline to compare with", async () => {
    // Act
    const status = await refusal(startRun(prisma, BOB.oid, verificationId, { kind: "check", scope: null }));

    // Assert
    expect(status).toBe(409);
  });

  it("should queue a run for anyone on the team, with the verification's addresses, scope and set-up as they are now", async () => {
    // Act
    const run = await startRun(prisma, BOB.oid, verificationId, { kind: "baseline", scope: { scope: "ticket", scopeValue: "743" } }, T0);

    // Assert
    expect(run).toMatchObject({
      kind: "baseline",
      status: "queued",
      startedBy: { oid: BOB.oid },
      referenceUrl: PIP,
      targetUrl: CATH,
      scope: "ticket",
      scopeValue: "743",
      setupVersion: 1,
      baselineRunId: null,
      cancellable: true
    });
  });

  it("should hide runs from someone off the team", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null });

    // Act
    const statuses = [
      await refusal(startRun(prisma, CAROL.oid, verificationId, { kind: "baseline", scope: null })),
      await refusal(listRuns(prisma, CAROL.oid, verificationId)),
      await refusal(getRun(prisma, CAROL.oid, verificationId, run.id)),
      await refusal(runReportPath(prisma, CAROL.oid, verificationId, run.id))
    ];

    // Assert
    expect(statuses).toEqual([404, 404, 404, 404]);
  });

  it("should make a passed baseline current and compare later checks with it", async () => {
    // Arrange
    const baseline = await recordedBaseline();

    // Act
    const check = await startRun(prisma, BOB.oid, verificationId, { kind: "check", scope: null }, T0);

    // Assert
    expect(check.baselineRunId).toBe(baseline);
    const runs = await listRuns(prisma, BOB.oid, verificationId);
    expect(runs.find((run) => run.id === baseline)).toMatchObject({ status: "passed", currentBaseline: true, expiresAt: null, hasReport: true });
  });

  it("should start the replaced baseline's expiry once a new baseline passes", async () => {
    // Arrange
    const first = await recordedBaseline(T0);
    const later = new Date(T0.getTime() + DAY_MS);

    // Act
    const second = await recordedBaseline(later);

    // Assert
    const runs = await listRuns(prisma, ALICE.oid, verificationId);
    expect(runs.find((run) => run.id === first)).toMatchObject({ currentBaseline: false, expiresAt: new Date(later.getTime() + 30 * DAY_MS).toISOString() });
    expect(runs.find((run) => run.id === second)).toMatchObject({ currentBaseline: true, expiresAt: null });
  });

  it("should keep the baseline when a baseline run fails", async () => {
    // Arrange
    const kept = await recordedBaseline();
    const failing = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await claimRuns(prisma, 10, T0);

    // Act
    await endRun(prisma, failing.id, { status: "failed", error: "pip test did not answer" }, T0);

    // Assert
    const verification = await prisma.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { baselineRunId: true } });
    expect(verification.baselineRunId).toBe(kept);
    expect(await getRun(prisma, ALICE.oid, verificationId, failing.id)).toMatchObject({ status: "failed", error: "pip test did not answer" });
  });

  it("should claim one run at a time per verification, oldest first", async () => {
    // Arrange
    const first = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    const second = await startRun(prisma, BOB.oid, verificationId, { kind: "baseline", scope: null }, new Date(T0.getTime() + 1000));

    // Act
    const claimed = await claimRuns(prisma, 10, T0);
    const again = await claimRuns(prisma, 10, T0);

    // Assert
    expect(claimed).toEqual([{ id: first.id, verificationId, kind: "baseline", token: expect.stringMatching(/^ahr_/) }]);
    expect(again).toEqual([]);
    await endRun(prisma, first.id, { status: "passed" }, T0);
    expect(await claimRuns(prisma, 10, T0)).toEqual([{ id: second.id, verificationId, kind: "baseline", token: expect.stringMatching(/^ahr_/) }]);
  });

  it("should not claim a run of an archived verification", async () => {
    // Arrange
    await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await archiveVerification(prisma, ALICE.oid, verificationId, T0);

    // Act
    const claimed = await claimRuns(prisma, 10, T0);

    // Assert
    expect(claimed).toEqual([]);
  });

  it("should cancel a queued run at once", async () => {
    // Arrange
    const run = await startRun(prisma, BOB.oid, verificationId, { kind: "baseline", scope: null }, T0);

    // Act
    const cancelled = await cancelRun(prisma, BOB.oid, verificationId, run.id, T0);

    // Assert
    expect(cancelled).toMatchObject({ status: "cancelled", endedAt: T0.toISOString(), cancellable: false });
  });

  it("should ask a running run to stop, and tell the runner when it next reports", async () => {
    // Arrange
    const run = await startRun(prisma, BOB.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await claimRuns(prisma, 10, T0);
    await recordRunJob(prisma, run.id, "vr-run-1");

    // Act
    const asked = await cancelRun(prisma, ALICE.oid, verificationId, run.id, T0);
    const answer = await reportRunProgress(prisma, run.id, { progress: { phase: "capture", done: 3, total: 10 }, logTail: "captured home" });

    // Assert
    expect(asked).toMatchObject({ status: "running", cancelRequested: true, cancellable: false });
    expect(answer).toEqual({ cancelRequested: true });
    expect(await getRun(prisma, BOB.oid, verificationId, run.id)).toMatchObject({
      progress: { phase: "capture", done: 3, total: 10 },
      logTail: "captured home"
    });
  });

  it("should let only the owner or whoever started a run cancel it", async () => {
    // Arrange
    const alices = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);

    // Act
    const status = await refusal(cancelRun(prisma, BOB.oid, verificationId, alices.id));

    // Assert
    expect(status).toBe(403);
    expect((await getRun(prisma, BOB.oid, verificationId, alices.id)).cancellable).toBe(false);
  });

  it("should refuse to end a run that has ended, or to cancel it", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await cancelRun(prisma, ALICE.oid, verificationId, run.id, T0);

    // Act
    const statuses = [await refusal(endRun(prisma, run.id, { status: "passed" })), await refusal(cancelRun(prisma, ALICE.oid, verificationId, run.id))];

    // Assert
    expect(statuses).toEqual([409, 409]);
  });

  it("should refuse progress from a run that is not running", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);

    // Act
    const status = await refusal(reportRunProgress(prisma, run.id, { progress: { phase: "capture", done: 0, total: 1 }, logTail: "" }));

    // Assert
    expect(status).toBe(409);
  });

  it("should announce every change to a run", async () => {
    // Act
    const heard = await announced(async () => {
      const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
      await claimRuns(prisma, 10, T0);
      await reportRunProgress(prisma, run.id, { progress: { phase: "capture", done: 1, total: 1 }, logTail: "" });
      await endRun(prisma, run.id, { status: "passed" }, T0);
    });

    // Assert
    expect(heard).toEqual([verificationId, verificationId, verificationId, verificationId]);
  });

  it("should give the team a run's report path, and a 404 while it has none", async () => {
    // Arrange
    const baseline = await recordedBaseline();
    const queued = await startRun(prisma, ALICE.oid, verificationId, { kind: "check", scope: null }, T0);

    // Act
    const path = await runReportPath(prisma, BOB.oid, verificationId, baseline);
    const status = await refusal(runReportPath(prisma, BOB.oid, verificationId, queued.id));

    // Assert
    expect(path).toBe(`runs/${baseline}/report`);
    expect(status).toBe(404);
  });
});

describe("sweepVisualRegression with runs", () => {
  beforeEach(async () => {
    await saveSetup(prisma, ALICE.oid, verificationId, SETUP, T0);
  });

  it("should delete expired runs and their files, and keep the current baseline", async () => {
    // Arrange
    const baseline = await recordedBaseline(T0);
    const check = await startRun(prisma, ALICE.oid, verificationId, { kind: "check", scope: null }, T0);
    await claimRuns(prisma, 10, T0);
    await endRun(prisma, check.id, { status: "failed", error: "the upload stopped part-way" }, T0);
    const deleted: string[] = [];

    // Act
    await sweepVisualRegression(prisma, {
      now: new Date(T0.getTime() + 31 * DAY_MS),
      deleteRunFiles: async (prefix) => {
        deleted.push(prefix);
      }
    });

    // Assert
    expect(deleted).toEqual([`verifications/${verificationId}/runs/${check.id}/`]);
    expect((await listRuns(prisma, ALICE.oid, verificationId)).map((run) => run.id)).toEqual([baseline]);
  });

  it("should keep an expired run whose files cannot be deleted", async () => {
    // Arrange
    await recordedBaseline(T0);
    const check = await startRun(prisma, ALICE.oid, verificationId, { kind: "check", scope: null }, T0);
    await claimRuns(prisma, 10, T0);
    await endRun(prisma, check.id, { status: "passed" }, T0);

    // Act
    const work = sweepVisualRegression(prisma, {
      now: new Date(T0.getTime() + 31 * DAY_MS),
      deleteRunFiles: async () => {
        throw new Error("Blob Storage is unavailable");
      }
    });

    // Assert
    await expect(work).rejects.toThrow(/Blob Storage is unavailable/);
    expect((await listRuns(prisma, ALICE.oid, verificationId)).map((run) => run.id)).toContain(check.id);
  });

  it("should delete an archived verification's run files before the verification", async () => {
    // Arrange
    const baseline = await recordedBaseline(T0);
    await archiveVerification(prisma, ALICE.oid, verificationId, T0);
    const deleted: string[] = [];

    // Act
    const count = await sweepVisualRegression(prisma, {
      now: new Date(T0.getTime() + 8 * DAY_MS),
      deleteRunFiles: async (prefix) => {
        deleted.push(prefix);
      }
    });

    // Assert
    expect(count).toBe(1);
    expect(deleted).toEqual([`verifications/${verificationId}/runs/${baseline}/`]);
    expect(await prisma.visualRegressionRun.count()).toBe(0);
  });
});

describe("a run's runner", () => {
  beforeEach(async () => {
    await saveSetup(prisma, ALICE.oid, verificationId, SETUP, T0);
  });

  it("should accept the token minted for a run while it runs, and no other", async () => {
    // Arrange
    const first = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    const [claimed] = await claimRuns(prisma, 10, T0);

    // Act
    const accepted = await runnerRun(prisma, first.id, claimed?.token ?? null);
    const statuses = [
      await refusal(runnerRun(prisma, first.id, null)),
      await refusal(runnerRun(prisma, first.id, `ahr_${"A".repeat(43)}`)),
      await refusal(runnerRun(prisma, "not-a-run", claimed?.token ?? null))
    ];

    // Assert
    expect(accepted).toEqual({ id: first.id, verificationId });
    expect(statuses).toEqual([401, 401, 401]);
  });

  it("should stop accepting a run's token once the run has ended", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    const [claimed] = await claimRuns(prisma, 10, T0);
    await endRun(prisma, run.id, { status: "passed" }, T0);

    // Act
    const status = await refusal(runnerRun(prisma, run.id, claimed?.token ?? null));

    // Assert
    expect(status).toBe(401);
    const stored = await prisma.visualRegressionRun.findUniqueOrThrow({ where: { id: run.id }, select: { runTokenHash: true } });
    expect(stored.runTokenHash).toBeNull();
  });

  it("should give a check's runner the set-up it started with, its secrets and its baseline", async () => {
    // Arrange
    await setSecret(prisma, ALICE.oid, verificationId, { name: "pip_password", value: "hunter2" }, SECRET);
    const baseline = await recordedBaseline(T0);
    const check = await startRun(prisma, BOB.oid, verificationId, { kind: "check", scope: { scope: "route", scopeValue: "/" } }, T0);
    await saveSetup(prisma, ALICE.oid, verificationId, verificationSetup.parse({}), T0);
    await claimRuns(prisma, 10, T0);

    // Act
    const spec = await runSpec(prisma, check.id, SECRET);

    // Assert
    expect(spec).toMatchObject({
      run_id: check.id,
      kind: "check",
      reference_url: PIP,
      target_url: CATH,
      scope: "route",
      scope_value: "/",
      setup_version: 1,
      secrets: { pip_password: "hunter2" },
      baseline: { run_id: baseline, report_path: `runs/${baseline}/report` }
    });
    expect(spec.pages.map((page) => page.id)).toEqual(["home"]);
  });
});
