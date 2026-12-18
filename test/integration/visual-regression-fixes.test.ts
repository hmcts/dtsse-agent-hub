import { beforeEach, describe, expect, it } from "vitest";
import type { FixTarget, PullRef, WorkflowRunState } from "../../src/visual-regression/fix.ts";
import type { FixGitHub } from "../../src/visual-regression/fix-github.ts";
import { type FixDeps, listRunFixes, requestFix } from "../../src/visual-regression/fix-store.ts";
import { createVerification } from "../../src/visual-regression/store.ts";
import { insertUser, person, prisma, resetDatabase } from "./database.ts";

/**
 * Draft pull requests from a check's differences, through Postgres, with GitHub and the run's `fix/targets.json` faked.
 * Alice owns the verification, Bob is on its team and Carol is nobody to it.
 */

const ALICE = person("alice");
const BOB = person("bob");
const CAROL = person("carol");

const CIVIL: FixTarget = {
  id: "CIVIL_DAILY_CAUSE_LIST",
  kind: "list-type",
  label: "CIVIL_DAILY_CAUSE_LIST",
  slug: "civil-daily-cause-list",
  paths: { pip: "/civil", cath: "/civil-daily-cause-list" },
  locales: ["en"],
  findings: [
    { id: "f-0000000001", area: "lists", category: "text", change: "extra", detail: "Only CaTH", pages: ["civil en"] },
    { id: "f-0000000002", area: "lists", category: "link", change: "missing", detail: "Back", pages: ["civil en"] }
  ]
};
const SHARED: FixTarget = { ...CIVIL, id: "shared", kind: "shared", label: "Shared", slug: "shared", paths: null };

interface FakeGitHub extends FixGitHub {
  dispatched: Readonly<Record<string, string>>[];
  runs: Map<number, WorkflowRunState>;
  branches: Map<string, PullRef>;
  open: (PullRef & { targets: string[] })[];
  refuse: boolean;
}

function fakeGitHub(): FakeGitHub {
  const fake: FakeGitHub = {
    dispatched: [],
    runs: new Map(),
    branches: new Map(),
    open: [],
    refuse: false,
    dispatch: async (inputs) => {
      if (fake.refuse) {
        throw new Error("GitHub refused to start the fix (422: no such workflow)");
      }
      fake.dispatched.push(inputs);
      const id = 1000 + fake.dispatched.length;
      fake.runs.set(id, { status: "queued", conclusion: null, url: `https://github.com/run/${id}` });
      return { workflowRunId: id, url: `https://github.com/run/${id}` };
    },
    workflowRun: async (id) => fake.runs.get(id) ?? null,
    pullOnBranch: async (branch) => fake.branches.get(branch) ?? null,
    openFixPulls: async () => fake.open
  };
  return fake;
}

let verificationId = "";
let runId = "";
let github: FakeGitHub;
let deps: FixDeps;

beforeEach(async () => {
  await resetDatabase();
  for (const who of [ALICE, BOB, CAROL]) {
    await insertUser(who);
  }
  const made = await createVerification(prisma, ALICE.oid, { name: "CaTH", scope: "all", scopeValue: null, memberOids: [BOB.oid], retentionDays: 30 });
  verificationId = made.id;
  runId = (await checkRun("differs")).id;
  github = fakeGitHub();
  deps = { github: async () => github, readTargets: async () => [SHARED, CIVIL] };
});

async function checkRun(status: string, kind = "check") {
  return await prisma.visualRegressionRun.create({
    data: {
      verificationId,
      kind,
      status,
      startedByOid: ALICE.oid,
      referenceUrl: "https://pip-frontend.staging.platform.hmcts.net",
      targetUrl: "https://cath.aat.platform.hmcts.net",
      scope: "all",
      startedAt: new Date(),
      endedAt: status === "running" ? null : new Date()
    }
  });
}

describe("listRunFixes", () => {
  it("should offer every target to anyone on the team, and nothing to anyone else", async () => {
    // Act
    const fixes = await listRunFixes(prisma, BOB.oid, verificationId, runId, deps);

    // Assert
    expect(fixes).toMatchObject({ setUp: true, problem: null });
    expect(fixes?.targets.map((t) => [t.id, t.canAsk, t.fix])).toEqual([
      ["shared", true, null],
      ["CIVIL_DAILY_CAUSE_LIST", true, null]
    ]);
    await expect(listRunFixes(prisma, CAROL.oid, verificationId, runId, deps)).rejects.toMatchObject({ status: 404 });
  });

  it("should offer nothing for a baseline, a check still going, or a check that left no targets", async () => {
    // Arrange
    const baseline = await checkRun("passed", "baseline");
    const running = await checkRun("running");

    // Act / Assert
    expect(await listRunFixes(prisma, ALICE.oid, verificationId, baseline.id, deps)).toBeNull();
    expect(await listRunFixes(prisma, ALICE.oid, verificationId, running.id, deps)).toBeNull();
    expect(await listRunFixes(prisma, ALICE.oid, verificationId, runId, { ...deps, readTargets: async () => null })).toBeNull();
  });

  it("should say fixes are not set up, and offer none, without the GitHub App", async () => {
    // Act
    const fixes = await listRunFixes(prisma, ALICE.oid, verificationId, runId, { ...deps, github: async () => undefined });

    // Assert
    expect(fixes?.setUp).toBe(false);
    expect(fixes?.targets.every((t) => !t.canAsk)).toBe(true);
  });

  it("should not offer a target another open fix pull request already covers", async () => {
    // Arrange
    github.open = [{ number: 7, url: "https://github.com/pull/7", targets: ["CIVIL_DAILY_CAUSE_LIST"] }];

    // Act
    const fixes = await listRunFixes(prisma, ALICE.oid, verificationId, runId, deps);

    // Assert
    const civil = fixes?.targets.find((t) => t.id === "CIVIL_DAILY_CAUSE_LIST");
    expect(civil).toMatchObject({ canAsk: false, openPull: { number: 7 } });
  });

  it("should follow a fix from running to its pull request, and keep it once it is settled", async () => {
    // Arrange
    await requestFix(prisma, BOB.oid, verificationId, runId, { target: "CIVIL_DAILY_CAUSE_LIST", findingIds: [] }, deps);

    // Act
    const going = await listRunFixes(prisma, ALICE.oid, verificationId, runId, deps);
    github.runs.set(1001, { status: "completed", conclusion: "success", url: "https://github.com/run/1001" });
    github.branches.set(`ui-baseline-fix/civil-daily-cause-list/run-${runId}`, { number: 12, url: "https://github.com/pull/12" });
    github.open = [{ number: 12, url: "https://github.com/pull/12", targets: ["CIVIL_DAILY_CAUSE_LIST"] }];
    const opened = await listRunFixes(prisma, ALICE.oid, verificationId, runId, deps);
    const later = await listRunFixes(prisma, ALICE.oid, verificationId, runId, { ...deps, github: async () => undefined });

    // Assert
    const civil = (fixes: typeof going) => fixes?.targets.find((t) => t.id === "CIVIL_DAILY_CAUSE_LIST");
    expect(civil(going)).toMatchObject({ canAsk: false, fix: { state: "running", requestedBy: { oid: BOB.oid }, workflowUrl: "https://github.com/run/1001" } });
    expect(civil(opened)).toMatchObject({ canAsk: false, openPull: null, fix: { state: "pr", pr: { number: 12 } } });
    expect(civil(later)?.fix).toMatchObject({ state: "pr", pr: { number: 12 } });
  });

  it("should settle a fix whose workflow failed, and offer it again", async () => {
    // Arrange
    await requestFix(prisma, ALICE.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps);
    github.runs.set(1001, { status: "completed", conclusion: "failure", url: "https://github.com/run/1001" });

    // Act
    const fixes = await listRunFixes(prisma, ALICE.oid, verificationId, runId, deps);

    // Assert
    expect(fixes?.targets.find((t) => t.id === "shared")).toMatchObject({ canAsk: true, fix: { state: "failed" } });
  });

  it("should show the states it kept, and say why, when GitHub cannot be read", async () => {
    // Arrange
    await requestFix(prisma, ALICE.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps);
    github.openFixPulls = async () => {
      throw new Error("GitHub refused to list the open fixes (502)");
    };

    // Act
    const fixes = await listRunFixes(prisma, ALICE.oid, verificationId, runId, deps);

    // Assert
    expect(fixes?.problem).toMatch(/GitHub could not be read.*502/);
    expect(fixes?.targets.find((t) => t.id === "shared")?.fix?.state).toBe("running");
  });
});

describe("requestFix", () => {
  it("should start the workflow for the ticked findings, and for all of them as none", async () => {
    // Act
    const some = await requestFix(prisma, BOB.oid, verificationId, runId, { target: "CIVIL_DAILY_CAUSE_LIST", findingIds: ["f-0000000002"] }, deps);
    const all = await requestFix(prisma, BOB.oid, verificationId, runId, { target: "shared", findingIds: ["f-0000000002", "f-0000000001"] }, deps);

    // Assert
    expect(github.dispatched).toEqual([
      { "verification-id": verificationId, "run-id": runId, target: "CIVIL_DAILY_CAUSE_LIST", findings: "f-0000000002", "base-branch": "master" },
      { "verification-id": verificationId, "run-id": runId, target: "shared", findings: "", "base-branch": "master" }
    ]);
    expect(some).toMatchObject({ state: "running", findingIds: ["f-0000000002"] });
    expect(all.findingIds).toEqual([]);
  });

  it("should refuse a second fix of a target while the first is going", async () => {
    // Arrange
    await requestFix(prisma, ALICE.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps);

    // Act / Assert
    await expect(requestFix(prisma, BOB.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps)).rejects.toMatchObject({ status: 409 });
    expect(github.dispatched).toHaveLength(1);
  });

  it("should start one fix when two people ask at once", async () => {
    // Act
    const results = await Promise.allSettled([
      requestFix(prisma, ALICE.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps),
      requestFix(prisma, BOB.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps)
    ]);

    // Assert
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(github.dispatched).toHaveLength(1);
  });

  it("should let a target be asked for again once its last fix failed", async () => {
    // Arrange
    await requestFix(prisma, ALICE.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps);
    await prisma.visualRegressionFix.update({ where: { runId_target: { runId, target: "shared" } }, data: { state: "failed" } });

    // Act
    const again = await requestFix(prisma, BOB.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps);

    // Assert
    expect(again).toMatchObject({ state: "running", requestedBy: { oid: BOB.oid }, workflowUrl: "https://github.com/run/1002" });
  });

  it("should let the target go again when GitHub refuses to start the fix", async () => {
    // Arrange
    github.refuse = true;

    // Act / Assert
    await expect(requestFix(prisma, ALICE.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps)).rejects.toMatchObject({
      status: 502,
      message: "GitHub refused to start the fix (422: no such workflow)"
    });
    expect(await prisma.visualRegressionFix.count()).toBe(0);
  });

  it("should refuse a target an open fix covers, a target or finding the check does not have, and anyone off the team", async () => {
    // Arrange
    github.open = [{ number: 7, url: "https://github.com/pull/7", targets: ["shared"] }];
    const ask = (who: string, target: string, findingIds: string[] = []) => requestFix(prisma, who, verificationId, runId, { target, findingIds }, deps);

    // Act / Assert
    await expect(ask(ALICE.oid, "shared")).rejects.toMatchObject({ status: 409, message: "#7 already fixes Shared: merge or close it first" });
    await expect(ask(ALICE.oid, "/search")).rejects.toMatchObject({ status: 404 });
    await expect(ask(ALICE.oid, "CIVIL_DAILY_CAUSE_LIST", ["f-9999999999"])).rejects.toMatchObject({ status: 400 });
    await expect(ask(CAROL.oid, "CIVIL_DAILY_CAUSE_LIST")).rejects.toMatchObject({ status: 404 });
    expect(github.dispatched).toEqual([]);
  });

  it("should refuse a fix without the GitHub App, and of a check that did not run to the end", async () => {
    // Arrange
    const failed = await checkRun("failed");

    // Act / Assert
    await expect(
      requestFix(prisma, ALICE.oid, verificationId, runId, { target: "shared", findingIds: [] }, { ...deps, github: async () => undefined })
    ).rejects.toMatchObject({ status: 503 });
    await expect(requestFix(prisma, ALICE.oid, verificationId, failed.id, { target: "shared", findingIds: [] }, deps)).rejects.toMatchObject({
      status: 409
    });
  });

  it("should delete a run's fixes with the run", async () => {
    // Arrange
    await requestFix(prisma, ALICE.oid, verificationId, runId, { target: "shared", findingIds: [] }, deps);

    // Act
    await prisma.visualRegressionRun.delete({ where: { id: runId } });

    // Assert
    expect(await prisma.visualRegressionFix.count()).toBe(0);
  });
});
