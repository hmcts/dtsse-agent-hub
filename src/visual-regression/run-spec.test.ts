import { describe, expect, it } from "vitest";
import { FIXED_SECRETS, type FixedSecrets } from "./fixed-secrets.ts";
import { RUN_LIMIT_SECONDS } from "./limits.ts";
import { buildRunSpec, type RunSpecInput } from "./run-spec.ts";

const SECRETS = Object.fromEntries(Object.keys(FIXED_SECRETS).map((key) => [key, `value of ${key}`])) as FixedSecrets;

const INPUT: RunSpecInput = {
  runId: "r1",
  verificationId: "v1",
  kind: "check",
  scope: "list-type",
  scopeValue: "CIVIL_DAILY_CAUSE_LIST",
  secrets: SECRETS,
  seeds: { leftover: [{ service: "pip", token: "uib1a2b3c" }], active: [{ service: "cath", token: "uicm4x7k2p" }] },
  baseline: { runId: "b1", reportPath: "verifications/v1/runs/b1/report/index.html" }
};

describe("buildRunSpec", () => {
  it("should give a check exactly the run spec's fields, the fixed comparison's addresses among them", () => {
    // Act
    const spec = buildRunSpec(INPUT);

    // Assert
    expect(spec).toEqual({
      run_id: "r1",
      verification_id: "v1",
      kind: "check",
      reference_url: "https://pip-frontend.staging.platform.hmcts.net",
      target_url: "https://cath.aat.platform.hmcts.net",
      endpoints: {
        cath_api: "https://cath-api.aat.platform.hmcts.net",
        pip_data_management: "https://pip-data-management.staging.platform.hmcts.net",
        pip_account_management: "https://pip-account-management.staging.platform.hmcts.net"
      },
      sign_in_origins: ["https://hmcts-access.aat.platform.hmcts.net", "https://idam-web-public.aat.platform.hmcts.net"],
      scope: "list-type",
      scope_value: "CIVIL_DAILY_CAUSE_LIST",
      secrets: SECRETS,
      seeds: { leftover: [{ service: "pip", token: "uib1a2b3c" }], active: [{ service: "cath", token: "uicm4x7k2p" }] },
      baseline: { run_id: "b1", report_path: "verifications/v1/runs/b1/report/index.html" },
      limit_seconds: RUN_LIMIT_SECONDS
    });
  });

  it("should give a baseline no baseline and no scope value when it checks everything", () => {
    // Act
    const spec = buildRunSpec({ ...INPUT, kind: "baseline", scope: "all", scopeValue: "stale", baseline: null, seeds: { leftover: [], active: [] } });

    // Assert
    expect(spec).toMatchObject({ kind: "baseline", scope: "all", scope_value: null, baseline: null, seeds: { leftover: [], active: [] } });
  });

  it("should give every fixed secret under the key the runner reads it by", () => {
    // Act
    const spec = buildRunSpec(INPUT);

    // Assert
    expect(Object.keys(spec.secrets).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "cath_api_client_id",
      "cath_api_client_secret",
      "cath_storage_connection_string",
      "cath_tenant",
      "idam_password",
      "idam_user",
      "pip_account_management_client_id",
      "pip_account_management_client_secret",
      "pip_account_management_scope",
      "pip_data_management_client_id",
      "pip_data_management_client_secret",
      "pip_data_management_scope",
      "pip_storage_connection_string",
      "pip_tenant"
    ]);
  });
});
