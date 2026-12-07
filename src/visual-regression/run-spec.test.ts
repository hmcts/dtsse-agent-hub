import { describe, expect, it } from "vitest";
import { RUN_LIMIT_SECONDS } from "./limits.ts";
import { buildRunSpec, type RunSpecInput } from "./run-spec.ts";
import { verificationSetup } from "./setup.ts";

const SETUP = verificationSetup.parse({
  vars: { court: "1" },
  pages: [
    { id: "home", reference: "/", target: "/" },
    { id: "summary", reference: "/summary", target: "/summary-of-publications", tickets: ["743"] }
  ]
});

const INPUT: RunSpecInput = {
  runId: "r1",
  verificationId: "v1",
  kind: "check",
  referenceUrl: "https://pip.test",
  targetUrl: "https://cath.test",
  scope: "ticket",
  scopeValue: "743",
  setupVersion: 3,
  setup: SETUP,
  signInOrigins: ["https://idam-web-public.aat.platform.hmcts.net"],
  secrets: { pip_password: "hunter2" },
  baseline: { runId: "b1", reportPath: "runs/b1/report" }
};

describe("buildRunSpec", () => {
  it("should give the runner only what the run's scope selects", () => {
    // Act
    const spec = buildRunSpec(INPUT);

    // Assert
    expect(spec.pages.map((page) => page.id)).toEqual(["summary"]);
    expect(spec).toMatchObject({ run_id: "r1", kind: "check", setup_version: 3, vars: { court: "1" }, secrets: { pip_password: "hunter2" } });
    expect(spec.sign_in_origins).toEqual(["https://idam-web-public.aat.platform.hmcts.net"]);
  });

  it("should say where the baseline a check compares with is", () => {
    // Act
    const spec = buildRunSpec(INPUT);

    // Assert
    expect(spec.baseline).toEqual({ run_id: "b1", report_path: "runs/b1/report" });
  });

  it("should give empty parts where the set-up has none, and the run's time limit", () => {
    // Act
    const spec = buildRunSpec({ ...INPUT, kind: "baseline", scope: "all", scopeValue: null, baseline: null });

    // Assert
    expect(spec).toMatchObject({
      sign_ins: [],
      set_up: { reference: [], target: [] },
      clean_up: { reference: [], target: [] },
      journeys: [],
      files: [],
      baseline: null,
      limit_seconds: RUN_LIMIT_SECONDS
    });
    expect(spec.pages).toHaveLength(2);
  });
});
