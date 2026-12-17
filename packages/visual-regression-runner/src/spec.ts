import { z } from "zod";

/**
 * The run spec the hub sends (`GET /api/visual-regression-runs/{runId}/spec`), version 2: which flow to run, where
 * pip staging and CaTH AAT and their APIs are, what to cover, the secrets both flows need, and the seed tokens other
 * runs left or still hold. Restated here, not imported, because the runner is its own image and must not reach into
 * the Next app. A spec the hub builds is one this parses, and a field it does not know is refused.
 */

export const SECRET_NAMES = [
  "idam_user",
  "idam_password",
  "cath_tenant",
  "cath_api_client_id",
  "cath_api_client_secret",
  "cath_storage_connection_string",
  "pip_tenant",
  "pip_data_management_client_id",
  "pip_data_management_client_secret",
  "pip_data_management_scope",
  "pip_account_management_client_id",
  "pip_account_management_client_secret",
  "pip_account_management_scope",
  "pip_storage_connection_string"
] as const;

export type SecretName = (typeof SECRET_NAMES)[number];

export const SEED_SERVICES = ["pip", "cath"] as const;

export type SeedService = (typeof SEED_SERVICES)[number];

const seedToken = z.strictObject({ service: z.enum(SEED_SERVICES), token: z.string().min(1).max(40) });

export const runSpecSchema = z.strictObject({
  run_id: z.string().min(1),
  verification_id: z.string().min(1),
  kind: z.enum(["baseline", "check"]),
  reference_url: z.url(),
  target_url: z.url(),
  endpoints: z.strictObject({ cath_api: z.url(), pip_data_management: z.url(), pip_account_management: z.url() }),
  sign_in_origins: z.array(z.url()),
  scope: z.enum(["all", "list-type", "route"]),
  scope_value: z.string().min(1).nullable(),
  secrets: z.strictObject(Object.fromEntries(SECRET_NAMES.map((name) => [name, z.string()])) as Record<SecretName, z.ZodString>),
  seeds: z.strictObject({ leftover: z.array(seedToken), active: z.array(seedToken) }),
  baseline: z.strictObject({ run_id: z.string(), report_path: z.string() }).nullable(),
  limit_seconds: z.number().int().positive()
});

export type RunSpec = z.output<typeof runSpecSchema>;

export type SeedToken = z.output<typeof seedToken>;

/** `url` without the slashes it ends in, as paths are joined onto a service's or the hub's address. */
export function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") {
    end -= 1;
  }
  return url.slice(0, end);
}

/** The service a run captures: a baseline records pip, the reference, and a check CaTH, the target. */
export function capturedUrl(spec: RunSpec): string {
  return withoutTrailingSlashes(spec.kind === "baseline" ? spec.reference_url : spec.target_url);
}

/** How the run's scope reads in its log and report. */
export function scopeLabel(spec: RunSpec): string {
  return spec.scope_value ? `${spec.scope} ${spec.scope_value}` : spec.scope;
}
