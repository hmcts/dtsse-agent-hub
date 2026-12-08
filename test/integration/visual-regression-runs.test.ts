import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import * as orchestratorEndRoute from "../../src/app/api/orchestrator/visual-regression-runs/[runId]/end/route.ts";
import * as runJobRoute from "../../src/app/api/orchestrator/visual-regression-runs/[runId]/job/route.ts";
import * as claimRunsRoute from "../../src/app/api/orchestrator/visual-regression-runs/claim/route.ts";
import { decodeEvent, HUB_CHANNEL } from "../../src/realtime/events.ts";
import {
  cancelRun,
  claimRuns,
  claimRunsForOrchestrator,
  endRun,
  getRun,
  listRuns,
  RUNNER_SILENCE_MS,
  readableReport,
  recordRunJob,
  reportRunProgress,
  runnerRun,
  runReportPath,
  runSpec,
  startRun
} from "../../src/visual-regression/run-store.ts";
import { verificationSetup } from "../../src/visual-regression/setup.ts";
import {
  clearSecret,
  currentSetup,
  runSecrets,
  saveSetup,
  secretList,
  secretNames,
  setSecret,
  setupVersion,
  setVaultSecret
} from "../../src/visual-regression/setup-store.ts";
import { archiveVerification, createVerification, updateVerificationSettings } from "../../src/visual-regression/store.ts";
import { sweepVisualRegression } from "../../src/visual-regression/sweep.ts";
import { connect, insertUser, person, prisma, resetDatabase } from "./database.ts";
import { orchestrator } from "./virtual-agent-suite.ts";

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
const IDAM = "https://idam-web-public.aat.platform.hmcts.net";
const CFT_PASSWORD = { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" };
/** The hub's configuration for the AAT test accounts, as `VISUAL_REGRESSION_VAULT_SECRETS` holds it. */
const VAULTS = {
  VISUAL_REGRESSION_VAULT_SECRETS: JSON.stringify([
    {
      vault: "cath-bootstrap-aat",
      secrets: ["cft-valid-test-account", "cft-valid-test-account-password"],
      hosts: ["cath.aat.platform.hmcts.net", "pip-frontend.test.platform.hmcts.net", "idam-web-public.aat.platform.hmcts.net"]
    }
  ])
};
/** A set-up whose one sign-in goes through AAT IDAM with a vault secret, as CaTH's and pip's do. */
const SIGNED_IN = verificationSetup.parse({
  sign_ins: [
    {
      name: "verified",
      reference: [{ goto: "/cft-login" }, { fill: "#password", value: "{{secret:cft_password}}" }],
      target: [{ goto: "/cft-login" }, { fill: "#password", value: "{{secret:cft_password}}" }]
    }
  ],
  pages: [{ id: "home", reference: "/", target: "/", view_as: "verified" }]
});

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
    signInOrigins: [],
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
    const { values } = await runSecrets(prisma, verificationId, SECRET);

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

  it("should keep a vault secret as a reference the team can see, in place of a value pasted under the same name", async () => {
    // Arrange
    await setSecret(prisma, ALICE.oid, verificationId, { name: "cft_password", value: "pasted" }, SECRET);
    await setSecret(prisma, ALICE.oid, verificationId, { name: "token", value: "t" }, SECRET);

    // Act
    const saved = await setVaultSecret(prisma, ALICE.oid, verificationId, { name: "cft_password", ...CFT_PASSWORD }, SECRET, VAULTS);
    const seen = await secretList(prisma, BOB.oid, verificationId, SECRET);
    const forRun = await runSecrets(prisma, verificationId, SECRET);

    // Assert
    expect(saved).toEqual(seen);
    expect(seen).toEqual([
      { name: "cft_password", source: CFT_PASSWORD },
      { name: "token", source: null }
    ]);
    expect(forRun.values).toEqual({ token: "t" });
    expect(forRun.vault).toEqual({ cft_password: CFT_PASSWORD });
  });

  it("should replace a vault secret with a value pasted under its name, and clear either kind", async () => {
    // Arrange
    await setVaultSecret(prisma, ALICE.oid, verificationId, { name: "cft_password", ...CFT_PASSWORD }, SECRET, VAULTS);

    // Act
    const pasted = await setSecret(prisma, ALICE.oid, verificationId, { name: "cft_password", value: "hunter2" }, SECRET);
    await setVaultSecret(
      prisma,
      ALICE.oid,
      verificationId,
      { name: "cft_user", vault: "cath-bootstrap-aat", secret: "cft-valid-test-account" },
      SECRET,
      VAULTS
    );
    const cleared = await clearSecret(prisma, ALICE.oid, verificationId, "cft_user", SECRET);

    // Assert
    expect(pasted).toEqual([{ name: "cft_password", source: null }]);
    expect(cleared).toEqual([{ name: "cft_password", source: null }]);
    expect((await runSecrets(prisma, verificationId, SECRET)).vault).toEqual({});
  });

  it("should refuse a vault secret the hub does not offer, and any while its configuration cannot be read", async () => {
    // Act
    const unoffered = await refusal(
      setVaultSecret(prisma, ALICE.oid, verificationId, { name: "sso", vault: "cath-bootstrap-aat", secret: "sso-client-secret" }, SECRET, VAULTS)
    );
    const unreadable = await refusal(
      setVaultSecret(prisma, ALICE.oid, verificationId, { name: "cft_password", ...CFT_PASSWORD }, SECRET, { VISUAL_REGRESSION_VAULT_SECRETS: "[" })
    );

    // Assert
    expect([unoffered, unreadable]).toEqual([400, 503]);
    expect(await secretNames(prisma, ALICE.oid, verificationId, SECRET)).toEqual([]);
  });
});

describe("visual regression runs that read vault secrets", () => {
  beforeEach(async () => {
    await saveSetup(prisma, ALICE.oid, verificationId, SIGNED_IN, T0);
    await setVaultSecret(prisma, ALICE.oid, verificationId, { name: "cft_password", ...CFT_PASSWORD }, SECRET, VAULTS);
  });

  async function withSignInServices(origins: string[], targetUrl = CATH): Promise<void> {
    await updateVerificationSettings(prisma, ALICE.oid, verificationId, {
      name: "CaTH release 4",
      referenceUrl: PIP,
      targetUrl,
      scope: "all",
      scopeValue: null,
      signInOrigins: origins,
      retentionDays: 30
    });
  }

  it("should start a run whose services and sign-in services are all hosts the vault allows, and read the secret into its spec", async () => {
    // Arrange
    await withSignInServices([IDAM]);
    const read = vi.fn(async () => "hunter2");
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0, VAULTS);
    await claimRuns(prisma, 10, T0);

    // Act
    const spec = await runSpec(prisma, run.id, SECRET, { read, environment: VAULTS });

    // Assert
    expect(read).toHaveBeenCalledWith(CFT_PASSWORD);
    expect(spec.secrets).toEqual({ cft_password: "hunter2" });
    expect(spec.sign_in_origins).toEqual([IDAM]);
  });

  it("should refuse to start a run that would send a vault secret to a host its vault does not allow, saying which", async () => {
    // Arrange
    await withSignInServices([IDAM, "https://login.example.com"]);

    // Act
    const work = startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0, VAULTS);

    // Assert
    await expect(work).rejects.toThrow(
      new HttpError(409, "the secret cft_password reads cath-bootstrap-aat, whose secrets may not be sent to login.example.com")
    );
  });

  it("should refuse a run's spec, and read nothing, once its vault secret is no longer allowed", async () => {
    // Arrange
    await withSignInServices([IDAM]);
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0, VAULTS);
    await claimRuns(prisma, 10, T0);
    const read = vi.fn(async () => "hunter2");

    // Act
    const status = await refusal(runSpec(prisma, run.id, SECRET, { read, environment: {} }));

    // Assert
    expect(status).toBe(409);
    expect(read).not.toHaveBeenCalled();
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
    const run = await startRun(prisma, BOB.oid, verificationId, { kind: "baseline", scope: null }, T0);

    // Assert
    expect(run).toMatchObject({
      kind: "baseline",
      status: "queued",
      startedBy: { oid: BOB.oid },
      referenceUrl: PIP,
      targetUrl: CATH,
      scope: "all",
      scopeValue: null,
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

  it("should end a check that found differences as differs, with its summary and report, and keep the baseline", async () => {
    // Arrange
    const kept = await recordedBaseline();
    const check = await startRun(prisma, ALICE.oid, verificationId, { kind: "check", scope: null }, T0);
    await claimRuns(prisma, 10, T0);
    const summary = { pages: { pairs: 2, match: 1, differs: 1, notCaptured: 0, accessibility: 0 } };

    // Act
    await endRun(prisma, check.id, { status: "differs", summary, reportPath: "report/index.html" }, T0);

    // Assert
    const verification = await prisma.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { baselineRunId: true } });
    expect(verification.baselineRunId).toBe(kept);
    expect(await getRun(prisma, ALICE.oid, verificationId, check.id)).toMatchObject({ status: "differs", error: null, summary, hasReport: true });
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

  it("should open a run's report to its team alone, and to nobody while it has none", async () => {
    // Arrange
    const baseline = await recordedBaseline();
    const queued = await startRun(prisma, ALICE.oid, verificationId, { kind: "check", scope: null }, T0);

    // Act
    const readers = [
      await readableReport(prisma, BOB.oid, baseline),
      await readableReport(prisma, CAROL.oid, baseline),
      await readableReport(prisma, BOB.oid, queued.id),
      await readableReport(prisma, BOB.oid, "8b9c1d1e-0000-4000-8000-000000000001"),
      await readableReport(prisma, BOB.oid, "not-a-run")
    ];

    // Assert
    expect(readers).toEqual([{ verificationId }, undefined, undefined, undefined, undefined]);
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

  it("should keep an expired run whose files cannot be deleted, put it back a day, and still delete the rest of the batch", async () => {
    // Arrange
    await recordedBaseline(T0);
    const stuck = await startRun(prisma, ALICE.oid, verificationId, { kind: "check", scope: null }, T0);
    await claimRuns(prisma, 10, T0);
    await endRun(prisma, stuck.id, { status: "passed" }, T0);
    const other = await startRun(prisma, ALICE.oid, verificationId, { kind: "check", scope: null }, T0);
    await claimRuns(prisma, 10, T0);
    await endRun(prisma, other.id, { status: "passed" }, new Date(T0.getTime() + 1000));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Act
    await sweepVisualRegression(prisma, {
      now: new Date(T0.getTime() + 31 * DAY_MS),
      deleteRunFiles: async (prefix) => {
        if (prefix.includes(stuck.id)) {
          throw new Error("Blob Storage is unavailable");
        }
      }
    });
    const warned = warn.mock.calls.map(([message]) => String(message));
    warn.mockRestore();

    // Assert
    const left = (await listRuns(prisma, ALICE.oid, verificationId)).map((run) => run.id);
    expect(left).toContain(stuck.id);
    expect(left).not.toContain(other.id);
    const putBack = await prisma.visualRegressionRun.findUniqueOrThrow({ where: { id: stuck.id }, select: { expiresAt: true } });
    expect(putBack.expiresAt).toEqual(new Date(T0.getTime() + 32 * DAY_MS));
    expect(warned).toEqual([expect.stringMatching(/could not delete the files of run .*Blob Storage is unavailable/)]);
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

describe("the orchestrator's runs", () => {
  beforeEach(async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    await saveSetup(prisma, ALICE.oid, verificationId, SETUP, T0);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function claimed(cluster = "preview-01"): Promise<Response> {
    return await orchestrator(claimRunsRoute.POST, "/api/orchestrator/visual-regression-runs/claim", {}, "POST", { cluster });
  }

  it("should claim a queued run onto the cluster, with its token and limit, and list it as running there", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);

    // Act
    const response = await claimed();

    // Assert
    expect(response.status).toBe(200);
    const body = (await response.json()) as { active: boolean; runs: { id: string; token: string }[]; running: { id: string; job_name: string | null }[] };
    expect(body).toEqual({
      active: true,
      runs: [{ id: run.id, kind: "baseline", token: expect.stringMatching(/^ahr_/), limit_seconds: 10_800 }],
      running: [{ id: run.id, job_name: null, started_at: expect.any(String), cancel_requested_at: null }]
    });
    expect(await runnerRun(prisma, run.id, body.runs[0]?.token ?? null)).toEqual({ id: run.id, verificationId });
    expect((await prisma.visualRegressionRun.findUniqueOrThrow({ where: { id: run.id } })).cluster).toBe("preview-01");
  });

  it("should give a cluster that does not hold the lease nothing, and list another cluster's runs to neither", async () => {
    // Arrange
    await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await claimed("preview-01");

    // Act
    const standby = await (await claimed("preview-00")).json();
    await prisma.orchestratorLease.deleteMany();
    const taken = await (await claimed("preview-00")).json();

    // Assert
    expect(standby).toEqual({ active: false, runs: [], running: [], lease: { cluster: "preview-01", renewed_at: expect.any(String) } });
    expect(taken).toEqual({ active: true, runs: [], running: [] });
  });

  it("should record the run's Job, and refuse a name that is not a Kubernetes one", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await claimed();

    // Act
    const recorded = await orchestrator(runJobRoute.POST, `/api/orchestrator/visual-regression-runs/${run.id}/job`, { runId: run.id }, "POST", {
      job_name: `visual-regression-${run.id}`
    });
    const refused = await orchestrator(runJobRoute.POST, `/api/orchestrator/visual-regression-runs/${run.id}/job`, { runId: run.id }, "POST", {
      job_name: "Not A Name"
    });
    const unknown = await orchestrator(runJobRoute.POST, "/api/orchestrator/visual-regression-runs/nope/job", { runId: "nope" }, "POST", { job_name: "x" });
    const listed = (await (await claimed()).json()) as { running: { job_name: string | null }[] };

    // Assert
    expect([recorded.status, refused.status, unknown.status]).toEqual([204, 400, 404]);
    expect(listed.running).toEqual([expect.objectContaining({ job_name: `visual-regression-${run.id}` })]);
  });

  it("should let the orchestrator end a running run as interrupted, and answer 409 once the run has ended", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await claimed();
    const end = (body: unknown) =>
      orchestrator(orchestratorEndRoute.POST, `/api/orchestrator/visual-regression-runs/${run.id}/end`, { runId: run.id }, "POST", body);

    // Act
    const first = await end({ status: "interrupted", error: "the run's Job was lost" });
    const again = await end({ status: "interrupted", error: "the run's Job was lost" });
    const passed = await end({ status: "passed", error: "x" });
    const unknown = await orchestrator(orchestratorEndRoute.POST, "/api/orchestrator/visual-regression-runs/nope/end", { runId: "nope" }, "POST", {
      status: "interrupted",
      error: "lost"
    });

    // Assert
    expect([first.status, again.status, passed.status, unknown.status]).toEqual([204, 409, 400, 404]);
    expect(await getRun(prisma, ALICE.oid, verificationId, run.id)).toMatchObject({ status: "interrupted", error: "the run's Job was lost", hasReport: false });
  });

  it("should end a running run whose runner has gone silent, wherever it runs, and claim the next one for the verification", async () => {
    // Arrange
    const first = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await claimRunsForOrchestrator(prisma, "preview-00", { now: T0 });
    const second = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    const later = new Date(T0.getTime() + RUNNER_SILENCE_MS + 1);

    // Act
    const claim = await claimRunsForOrchestrator(prisma, "preview-00", { now: later });

    // Assert
    expect(await getRun(prisma, ALICE.oid, verificationId, first.id)).toMatchObject({
      status: "interrupted",
      error: "the runner had not reported for 15 minutes"
    });
    expect(claim).toMatchObject({ active: true, runs: [{ id: second.id }], running: [{ id: second.id }] });
  });

  it("should keep a run that has reported lately", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await claimRunsForOrchestrator(prisma, "preview-00", { now: T0 });
    const nearly = new Date(T0.getTime() + RUNNER_SILENCE_MS - 1);
    await reportRunProgress(prisma, run.id, { progress: { phase: "pages", done: 1, total: 9 }, logTail: "" }, nearly);

    // Act
    const claim = await claimRunsForOrchestrator(prisma, "preview-00", { now: new Date(nearly.getTime() + RUNNER_SILENCE_MS - 1) });

    // Assert
    expect(claim).toMatchObject({ active: true, runs: [], running: [{ id: run.id }] });
  });

  it("should list a cancelled running run with when it was asked to stop", async () => {
    // Arrange
    const run = await startRun(prisma, ALICE.oid, verificationId, { kind: "baseline", scope: null }, T0);
    await claimRunsForOrchestrator(prisma, "preview-00", { now: T0 });
    await cancelRun(prisma, ALICE.oid, verificationId, run.id, T0);

    // Act
    const claim = await claimRunsForOrchestrator(prisma, "preview-00", { now: T0 });

    // Assert
    expect(claim).toMatchObject({ active: true, running: [{ id: run.id, cancelRequestedAt: T0 }] });
  });
});
