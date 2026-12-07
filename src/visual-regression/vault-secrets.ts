import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import { referencedNames } from "../feedback/scenario-recipe.ts";
import { SECRET_NAME } from "../feedback/scenario-secrets.ts";
import { SIDES, stringsIn, type VerificationSetup } from "./setup.ts";

/**
 * Secrets a verification reads from a Key Vault when a run starts, such as a service team's AAT test account, rather
 * than holding a value the owner pasted. A verification stores the reference alone; the hub reads the value with its
 * own identity when it builds the run's spec.
 *
 * Which secrets it may read is hub configuration, `VISUAL_REGRESSION_VAULT_SECRETS`, because the hub runs set-ups any
 * owner writes, and an owner can point a verification at any address. So each vault's entry names the secrets it
 * offers and the hosts a run using one may reach, and a run uses one only when its services and sign-in services are
 * all among those hosts. Its value is used by sign-ins alone: those are the runner's only browser contexts that cannot
 * leave the hosts they are allowed, and a sign-in captures nothing for the report.
 */

export const VAULT_SECRETS_VAR = "VISUAL_REGRESSION_VAULT_SECRETS";

/** An Azure Key Vault's name, and a secret's name in one. */
const VAULT_NAME = /^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/;
const VAULT_SECRET_NAME = /^[A-Za-z0-9-]{1,127}$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export type VaultSecretRef = {
  vault: string;
  secret: string;
};

/** One vault the hub reads for visual regression runs: the secrets it offers and where a run using one may go. */
export interface VaultEntry {
  vault: string;
  secrets: readonly string[];
  hosts: readonly string[];
}

export type Environment = Readonly<Record<string, string | undefined>>;

/** The vaults `VISUAL_REGRESSION_VAULT_SECRETS` offers, or why it could not be read. */
export type VaultOffer = { ok: true; entries: readonly VaultEntry[] } | { ok: false; error: string };

const configuration = boundedArray(
  z.strictObject({
    vault: z.string().regex(VAULT_NAME),
    secrets: boundedArray(z.string().regex(VAULT_SECRET_NAME), 50, { min: 1 }),
    hosts: boundedArray(z.string().toLowerCase().regex(HOST), 20, { min: 1 })
  }),
  20
);

/**
 * `VISUAL_REGRESSION_VAULT_SECRETS`, JSON: `[{"vault": "cath-bootstrap-aat", "secrets": ["cft-valid-test-account", …],
 * "hosts": ["cath.aat.platform.hmcts.net", "idam-web-public.aat.platform.hmcts.net", …]}]`. Unset offers none. Read per
 * call, as the other settings are.
 */
export function vaultOffer(env: Environment = process.env): VaultOffer {
  const raw = env[VAULT_SECRETS_VAR]?.trim() ?? "";
  if (raw === "") {
    return { ok: true, entries: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: `${VAULT_SECRETS_VAR} is not JSON` };
  }
  const checked = configuration.safeParse(parsed);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    return { ok: false, error: `${VAULT_SECRETS_VAR} at ${issue?.path.join(".") ?? ""}: ${issue?.message ?? "is not valid"}` };
  }
  return { ok: true, entries: checked.data };
}

/** The vault secrets an owner may choose from, as the Set-up tab offers them, or why none can be offered. */
export type VaultChoice = { ok: true; offered: VaultSecretRef[] } | { ok: false; error: string };

export function vaultChoice(environment: Environment = process.env): VaultChoice {
  const offer = vaultOffer(environment);
  if (!offer.ok) {
    return offer;
  }
  return { ok: true, offered: offer.entries.flatMap((entry) => entry.secrets.map((secret) => ({ vault: entry.vault, secret }))) };
}

/** One vault secret as the owner adds it: the name the set-up uses, and which vault and secret it reads. */
export const vaultSecretBody = z.strictObject({
  name: z.string().trim().regex(SECRET_NAME, "must be 1 to 60 letters, digits, dots, hyphens or underscores"),
  vault: z.string().trim().regex(VAULT_NAME, "must be a Key Vault's name"),
  secret: z.string().trim().regex(VAULT_SECRET_NAME, "must be a Key Vault secret's name")
});

export type VaultSecretInput = z.output<typeof vaultSecretBody>;

/** The entry that offers `ref`, if any does. */
export function offering(entries: readonly VaultEntry[], ref: VaultSecretRef): VaultEntry | undefined {
  return entries.find((entry) => entry.vault === ref.vault && entry.secrets.includes(ref.secret));
}

/** What is stored, which the database only checks is an object, as references. */
export function storedVaultSecrets(value: unknown): Record<string, VaultSecretRef> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const refs: Record<string, VaultSecretRef> = {};
  for (const [name, ref] of Object.entries(value)) {
    const { vault, secret } = (ref ?? {}) as Partial<VaultSecretRef>;
    if (typeof vault === "string" && typeof secret === "string") {
      refs[name] = { vault, secret };
    }
  }
  return refs;
}

export interface VaultUse {
  refs: Readonly<Record<string, VaultSecretRef>>;
  setup: VerificationSetup | null;
  referenceUrl: string;
  targetUrl: string;
  signInOrigins: readonly string[];
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname.toLowerCase() : url;
}

/** The names `value` uses as `{{secret:<name>}}`, whatever the nesting. */
function secretsIn(value: unknown): Set<string> {
  const names = new Set<string>();
  for (const [, text] of stringsIn(value, [])) {
    for (const referenced of referencedNames(text)) {
      if (referenced.startsWith("secret:")) {
        names.add(referenced.slice("secret:".length));
      }
    }
  }
  return names;
}

/**
 * The hosts a vault secret can reach: the service of each side whose sign-ins use it, and every sign-in service. Both
 * sides' services when the set-up is not known, so that nothing is let through on a guess.
 */
function reachedBy(name: string, use: VaultUse): string[] {
  const signIns = use.setup?.sign_ins ?? [];
  const sides = SIDES.filter((side) => use.setup === null || signIns.some((signIn) => secretsIn(signIn[side]).has(name)));
  const services = sides.map((side) => (side === "reference" ? use.referenceUrl : use.targetUrl));
  return [...new Set([...services, ...use.signInOrigins].map(hostOf))];
}

/**
 * Why the verification may not use its vault secrets, one line each, or none when it may: each has to be one the hub
 * offers, every host it can reach (the service of each side whose sign-ins use it, and the sign-in services) has to be
 * one its vault allows, and nothing but a sign-in may use it. So a team's vault need allow only its own service and
 * the identity providers, however the other side signs in.
 */
export function vaultSecretProblems(use: VaultUse, entries: readonly VaultEntry[]): string[] {
  return [...Object.keys(use.refs).flatMap((name) => offerProblems(name, use, entries)), ...outsideSignIns(use)];
}

/** Why one vault secret may not be read for this verification: the hub does not offer it, or it could reach a host its vault does not allow. */
function offerProblems(name: string, use: VaultUse, entries: readonly VaultEntry[]): string[] {
  const ref = use.refs[name] as VaultSecretRef;
  const entry = offering(entries, ref);
  if (entry === undefined) {
    return [`the secret ${name} reads ${ref.vault}/${ref.secret}, which this hub is not set up to read`];
  }
  return reachedBy(name, use)
    .filter((host) => !entry.hosts.includes(host))
    .map((host) => `the secret ${name} reads ${ref.vault}, whose secrets may not be sent to ${host}`);
}

/** Every use of a vault secret anywhere in the set-up but its sign-ins, with where it is. */
function outsideSignIns(use: VaultUse): string[] {
  if (use.setup === null) {
    return [];
  }
  const { sign_ins: _signIns, ...rest } = use.setup;
  const problems: string[] = [];
  for (const [path, text] of stringsIn(rest, [])) {
    for (const name of secretsIn(text)) {
      if (Object.hasOwn(use.refs, name)) {
        problems.push(`the secret ${name} is read from a Key Vault, so only a sign-in may use it, not ${path.join(".")}`);
      }
    }
  }
  return problems;
}
