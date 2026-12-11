import type { FixedSecrets } from "./fixed-secrets.ts";
import { RUN_LIMIT_SECONDS } from "./limits.ts";
import type { RunKind } from "./run.ts";
import type { Seed } from "./seed.ts";
import { COMPARISON, type Scope } from "./verification.ts";

/**
 * What a run's runner is given: the fixed pair of services and the APIs it seeds them through, the scope, every
 * secret it may need, and the seeds it must remove or leave alone. Snake case, as it crosses the HTTP boundary to
 * another package, whose `spec.ts` reads exactly this shape.
 *
 * A baseline runs ui-baseline's `record-pip` flow against the reference. A check runs its `check` flow against the
 * target and compares what it captures with the baseline's capture, which `baseline` says where to find.
 */
export interface RunSpec {
  run_id: string;
  verification_id: string;
  kind: RunKind;
  reference_url: string;
  target_url: string;
  endpoints: { cath_api: string; pip_data_management: string; pip_account_management: string };
  /** The identity providers sign-ins alone may pass through, besides the side's own service. */
  sign_in_origins: string[];
  scope: Scope;
  scope_value: string | null;
  secrets: FixedSecrets;
  seeds: {
    /** Recorded by ended runs and never confirmed removed: the runner removes these before it seeds its own. */
    leftover: Seed[];
    /** Recorded by other runs still queued or running: the runner never removes these, however it finds them. */
    active: Seed[];
  };
  baseline: { run_id: string; report_path: string } | null;
  limit_seconds: number;
}

export interface RunSpecInput {
  runId: string;
  verificationId: string;
  kind: RunKind;
  scope: Scope;
  scopeValue: string | null;
  secrets: FixedSecrets;
  seeds: { leftover: readonly Seed[]; active: readonly Seed[] };
  baseline: { runId: string; reportPath: string } | null;
}

/**
 * The spec for a run. The addresses are `COMPARISON`'s rather than the ones the run recorded, so a run queued before
 * the comparison moved still runs against the services the fixed flows and secrets are for.
 */
export function buildRunSpec(input: RunSpecInput): RunSpec {
  return {
    run_id: input.runId,
    verification_id: input.verificationId,
    kind: input.kind,
    reference_url: COMPARISON.reference.url,
    target_url: COMPARISON.target.url,
    endpoints: { ...COMPARISON.endpoints },
    sign_in_origins: [...COMPARISON.signInOrigins],
    scope: input.scope,
    scope_value: input.scope === "all" ? null : input.scopeValue,
    secrets: input.secrets,
    seeds: { leftover: input.seeds.leftover.map(copySeed), active: input.seeds.active.map(copySeed) },
    baseline: input.baseline === null ? null : { run_id: input.baseline.runId, report_path: input.baseline.reportPath },
    limit_seconds: RUN_LIMIT_SECONDS
  };
}

function copySeed(seed: Seed): Seed {
  return { service: seed.service, token: seed.token };
}
