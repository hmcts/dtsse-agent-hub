import { describe, expect, it } from "vitest";
import { canAskAgain, FIX_STATES, fixBranch, fixTargetsFile, isSettled, settle, targetsInMarker } from "./fix.ts";

const PR = { number: 12, url: "https://github.com/hmcts/cath-service/pull/12" };
const OTHER = { number: 9, url: "https://github.com/hmcts/cath-service/pull/9" };
const RUN = { url: "https://github.com/hmcts/cath-service/actions/runs/1" };

describe("settle", () => {
  it("should be a pull request as soon as one is open on the fix's branch", () => {
    expect(settle({ ...RUN, status: "in_progress", conclusion: null }, PR, null)).toEqual({ state: "pr", pr: PR });
  });

  it("should be running while the workflow run is queued or in progress", () => {
    expect(settle({ ...RUN, status: "queued", conclusion: null }, null, null).state).toBe("running");
    expect(settle({ ...RUN, status: "in_progress", conclusion: null }, null, OTHER).state).toBe("running");
  });

  it("should be nothing to fix when the workflow succeeded without a pull request", () => {
    expect(settle({ ...RUN, status: "completed", conclusion: "success" }, null, null)).toEqual({ state: "no-fix", pr: null });
  });

  it("should be already open when the workflow succeeded without one because another fix covers the target", () => {
    expect(settle({ ...RUN, status: "completed", conclusion: "success" }, null, OTHER)).toEqual({ state: "open", pr: OTHER });
  });

  it("should be failed when the workflow did not succeed, or GitHub has no such run", () => {
    expect(settle({ ...RUN, status: "completed", conclusion: "failure" }, null, null).state).toBe("failed");
    expect(settle({ ...RUN, status: "completed", conclusion: "cancelled" }, null, null).state).toBe("failed");
    expect(settle(null, null, null).state).toBe("failed");
  });
});

describe("isSettled and canAskAgain", () => {
  it("should settle every state but the two a fix is going in", () => {
    expect(FIX_STATES.filter((state) => !isSettled(state))).toEqual(["requested", "running"]);
  });

  it("should let a target be asked for again only when nothing was asked, or the last attempt failed or found nothing", () => {
    expect([undefined, ...FIX_STATES].filter(canAskAgain)).toEqual([undefined, "no-fix", "failed"]);
  });
});

describe("fixBranch and targetsInMarker", () => {
  it("should name the branch cath-service's workflow pushes to", () => {
    expect(fixBranch("civil-daily-cause-list", "0b8f3a4e-6c1d-4f7e-9a2b-1c3d5e7f9a0b")).toBe(
      "ui-baseline-fix/civil-daily-cause-list/run-0b8f3a4e-6c1d-4f7e-9a2b-1c3d5e7f9a0b"
    );
  });

  it("should read the targets a fix pull request's body says it covers, and none from a body without a marker", () => {
    expect(targetsInMarker("Fixes things.\n\n<!-- ui-baseline-fix: run=abc targets=CIVIL_DAILY_CAUSE_LIST,/search -->")).toEqual([
      "CIVIL_DAILY_CAUSE_LIST",
      "/search"
    ]);
    expect(targetsInMarker("no marker")).toEqual([]);
    expect(targetsInMarker(null)).toEqual([]);
  });
});

describe("fixTargetsFile", () => {
  const target = {
    id: "CIVIL_DAILY_CAUSE_LIST",
    kind: "list-type",
    label: "CIVIL_DAILY_CAUSE_LIST",
    slug: "civil-daily-cause-list",
    paths: { pip: "/civil", cath: null },
    locales: ["en"],
    findings: [{ id: "f-0123456789", area: "lists", category: "text", change: "extra", detail: "x", pages: ["civil en"] }]
  };

  it("should take the targets the runner writes", () => {
    expect(fixTargetsFile.parse({ targets: [target] }).targets[0]?.id).toBe("CIVIL_DAILY_CAUSE_LIST");
  });

  it("should refuse a target whose id or slug could step out of a path or a branch name", () => {
    expect(fixTargetsFile.safeParse({ targets: [{ ...target, id: "/../etc" }] }).success).toBe(false);
    expect(fixTargetsFile.safeParse({ targets: [{ ...target, slug: "../x" }] }).success).toBe(false);
    expect(fixTargetsFile.safeParse({ targets: [{ ...target, findings: [] }] }).success).toBe(false);
  });
});
