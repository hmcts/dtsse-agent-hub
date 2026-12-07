import { RUN_LIMIT_SECONDS } from "./limits.ts";
import type { RunKind } from "./run.ts";
import { type SetupFile, type SetupJourney, type SetupPage, selectSetup, type VerificationSetup } from "./setup.ts";
import type { Scope } from "./verification.ts";

/**
 * What a run's runner is given: everything it plays and captures, with the scope already applied, so the runner holds
 * no rule about which pages a scope selects. Snake case, as it crosses the HTTP boundary to another package.
 *
 * A baseline captures the reference alone. A check captures the target and compares it with the baseline's capture,
 * which `baseline` says where to find.
 */
export interface RunSpec {
  run_id: string;
  verification_id: string;
  kind: RunKind;
  reference_url: string;
  target_url: string;
  scope: Scope;
  scope_value: string | null;
  setup_version: number;
  vars: Record<string, string>;
  /** The identity providers sign-ins alone may pass through, besides the side's own service. */
  sign_in_origins: string[];
  sign_ins: NonNullable<VerificationSetup["sign_ins"]>;
  set_up: NonNullable<VerificationSetup["set_up"]>;
  clean_up: NonNullable<VerificationSetup["clean_up"]>;
  pages: SetupPage[];
  journeys: SetupJourney[];
  files: SetupFile[];
  secrets: Record<string, string>;
  baseline: { run_id: string; report_path: string } | null;
  limit_seconds: number;
}

export interface RunSpecInput {
  runId: string;
  verificationId: string;
  kind: RunKind;
  referenceUrl: string;
  targetUrl: string;
  scope: Scope;
  scopeValue: string | null;
  setupVersion: number;
  setup: VerificationSetup;
  signInOrigins: readonly string[];
  secrets: Record<string, string>;
  baseline: { runId: string; reportPath: string } | null;
}

/** The spec for a run, from the run as it was started and the set-up version it records. */
export function buildRunSpec(input: RunSpecInput): RunSpec {
  const selection = selectSetup(input.setup, input.scope, input.scopeValue);
  return {
    run_id: input.runId,
    verification_id: input.verificationId,
    kind: input.kind,
    reference_url: input.referenceUrl,
    target_url: input.targetUrl,
    scope: input.scope,
    scope_value: input.scopeValue,
    setup_version: input.setupVersion,
    vars: input.setup.vars ?? {},
    sign_in_origins: [...input.signInOrigins],
    sign_ins: input.setup.sign_ins ?? [],
    set_up: input.setup.set_up ?? { reference: [], target: [] },
    clean_up: input.setup.clean_up ?? { reference: [], target: [] },
    pages: selection.pages,
    journeys: selection.journeys,
    files: selection.files,
    secrets: input.secrets,
    baseline: input.baseline === null ? null : { run_id: input.baseline.runId, report_path: input.baseline.reportPath },
    limit_seconds: RUN_LIMIT_SECONDS
  };
}
