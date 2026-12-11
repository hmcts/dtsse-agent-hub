import type { ReadVaultSecret, VaultSecretRef } from "./vault-reader.ts";

/**
 * Every secret a run is given, by the key the runner reads it under, and the Key Vault secret the hub reads it from
 * with its own identity when the runner asks for its spec. Every run gets all of them, since any run may remove a
 * leftover's data from either service.
 *
 * The pip clients are ui-baseline's own mapping (`environments.json`, aat.pip.api): data management is called as the
 * account management app, and account management as the publication services app.
 *
 * pip's come from its app vault, `pip-ss-kv-stg`, which pip already lets CFT Jenkins read in the same way
 * (`cft_jenkins_access` in hmcts/pip-shared-infrastructures). It holds no tenant, so pip's is CaTH's: both apps are
 * registered in the one HMCTS tenant.
 */
export const FIXED_SECRETS = {
  idam_user: { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account" },
  idam_password: { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" },
  cath_tenant: { vault: "cath-bootstrap-aat", secret: "app-tenant" },
  cath_api_client_id: { vault: "cath-bootstrap-aat", secret: "cath-service-api-client-id" },
  cath_api_client_secret: { vault: "cath-bootstrap-aat", secret: "cath-service-api-client-secret" },
  cath_storage_connection_string: { vault: "cath-bootstrap-aat", secret: "storageaccount-connection-string" },
  pip_tenant: { vault: "cath-bootstrap-aat", secret: "app-tenant" },
  pip_data_management_client_id: { vault: "pip-ss-kv-stg", secret: "app-pip-account-management-id" },
  pip_data_management_client_secret: { vault: "pip-ss-kv-stg", secret: "app-pip-account-management-pwd" },
  pip_data_management_scope: { vault: "pip-ss-kv-stg", secret: "app-pip-data-management-scope" },
  pip_account_management_client_id: { vault: "pip-ss-kv-stg", secret: "app-pip-publication-services-id" },
  pip_account_management_client_secret: { vault: "pip-ss-kv-stg", secret: "app-pip-publication-services-pwd" },
  pip_account_management_scope: { vault: "pip-ss-kv-stg", secret: "app-pip-account-management-scope" },
  pip_storage_connection_string: { vault: "pip-ss-kv-stg", secret: "shared-storageaccount-connection-string" }
} as const satisfies Record<string, VaultSecretRef>;

export type FixedSecretKey = keyof typeof FIXED_SECRETS;

export type FixedSecrets = Record<FixedSecretKey, string>;

/** Why the fixed secrets could not be read: every secret a vault would not give, by vault and name, never a value. */
export class FixedSecretsError extends Error {
  constructor(readonly refused: readonly string[]) {
    super(`the hub could not read the run's secrets: ${refused.join("; ")}`);
    this.name = "FixedSecretsError";
  }
}

/**
 * Reads every fixed secret, each vault secret once however many keys name it. Any refusal fails the whole read, so a
 * run never starts with some of its secrets missing, and every refusal is said at once, so whoever grants the hub's
 * identity access sees each vault it still needs.
 */
export async function readFixedSecrets(read: ReadVaultSecret): Promise<FixedSecrets> {
  const entries = Object.entries(FIXED_SECRETS) as [FixedSecretKey, VaultSecretRef][];
  const refs = new Map(entries.map(([, ref]) => [refName(ref), ref] as const));
  const results = await Promise.allSettled([...refs.values()].map((ref) => read(ref)));
  const values = new Map<string, string>();
  const refused: string[] = [];
  [...refs.values()].forEach((ref, index) => {
    const result = results[index];
    if (result?.status === "fulfilled") {
      values.set(refName(ref), result.value);
    } else {
      refused.push(refusal(ref, result?.reason));
    }
  });
  if (refused.length > 0) {
    throw new FixedSecretsError(refused);
  }
  return Object.fromEntries(entries.map(([key, ref]) => [key, values.get(refName(ref)) ?? ""])) as FixedSecrets;
}

function refName(ref: VaultSecretRef): string {
  return `${ref.vault}/${ref.secret}`;
}

/**
 * The reader's own message names the vault and secret and says why; anything else it throws is not trusted to be
 * free of a value, so only the vault and secret are said.
 */
function refusal(ref: VaultSecretRef, reason: unknown): string {
  const named = refName(ref);
  return reason instanceof Error && reason.message.startsWith(`could not read ${named}: `) ? reason.message : `could not read ${named}`;
}
