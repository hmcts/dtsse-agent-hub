import { DefaultAzureCredential, type TokenCredential } from "@azure/identity";
import { SecretClient } from "@azure/keyvault-secrets";

/** A Key Vault secret by its vault and name: never its value. */
export interface VaultSecretRef {
  vault: string;
  secret: string;
}

/**
 * Reads a vault secret a run uses, with the hub's own identity: its workload identity in a pod, the developer's
 * `az login` locally. Each vault grants that identity Get on its own terms, so a vault that has not is refused with a
 * message that says which one.
 */
export type ReadVaultSecret = (ref: VaultSecretRef) => Promise<string>;

/** Why a vault refused, by its status; anything else is the vault not being read at all. */
const REFUSALS: Readonly<Record<number, string>> = { 403: "the hub may not read it", 404: "it is not there" };

export function createVaultReader(credential: TokenCredential = new DefaultAzureCredential()): ReadVaultSecret {
  const clients = new Map<string, SecretClient>();
  return async ({ vault, secret }) => {
    let client = clients.get(vault);
    if (client === undefined) {
      client = new SecretClient(`https://${vault}.vault.azure.net`, credential);
      clients.set(vault, client);
    }
    let value: string | undefined;
    try {
      value = (await client.getSecret(secret)).value;
    } catch (error) {
      const status = (error as { statusCode?: unknown }).statusCode;
      const why = (typeof status === "number" ? REFUSALS[status] : undefined) ?? "the vault could not be read";
      throw new Error(`could not read ${vault}/${secret}: ${why}`);
    }
    if (value === undefined || value === "") {
      throw new Error(`could not read ${vault}/${secret}: it has no value`);
    }
    return value;
  };
}

let shared: ReadVaultSecret | undefined;

/** The hub's one reader, made when a run first needs a vault secret, so a hub that never reads one never asks for a credential. */
export const readVaultSecret: ReadVaultSecret = async (ref) => {
  shared ??= createVaultReader();
  return await shared(ref);
};
