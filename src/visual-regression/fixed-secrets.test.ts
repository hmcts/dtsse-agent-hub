import { describe, expect, it, vi } from "vitest";
import { FIXED_SECRETS, FixedSecretsError, readFixedSecrets } from "./fixed-secrets.ts";
import type { VaultSecretRef } from "./vault-reader.ts";

const vaultValue = ({ vault, secret }: VaultSecretRef) => `value of ${vault}/${secret}`;

describe("FIXED_SECRETS", () => {
  it("should read each secret from the vault the comparison's table names", () => {
    expect(FIXED_SECRETS).toMatchObject({
      idam_user: { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account" },
      idam_password: { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" },
      cath_storage_connection_string: { vault: "cath-bootstrap-aat", secret: "storageaccount-connection-string" },
      pip_data_management_client_id: { vault: "pip-ss-kv-stg", secret: "app-pip-account-management-id" },
      pip_account_management_client_id: { vault: "pip-ss-kv-stg", secret: "app-pip-publication-services-id" },
      pip_storage_connection_string: { vault: "pip-ss-kv-stg", secret: "shared-storageaccount-connection-string" }
    });
    expect(new Set(Object.values(FIXED_SECRETS).map((ref) => ref.vault))).toEqual(new Set(["cath-bootstrap-aat", "pip-ss-kv-stg"]));
  });
});

describe("readFixedSecrets", () => {
  it("should read every fixed secret, by its key", async () => {
    // Arrange
    const read = vi.fn(async (ref: VaultSecretRef) => vaultValue(ref));

    // Act
    const secrets = await readFixedSecrets(read);

    // Assert
    expect(read).toHaveBeenCalledTimes(new Set(Object.values(FIXED_SECRETS).map((ref) => `${ref.vault}/${ref.secret}`)).size);
    expect(secrets.cath_tenant).toBe("value of cath-bootstrap-aat/app-tenant");
    expect(secrets.idam_user).toBe("value of cath-bootstrap-aat/cft-valid-test-account");
    expect(secrets.pip_tenant).toBe("value of cath-bootstrap-aat/app-tenant");
  });

  it("should fail naming every vault and secret that was refused, and no value, when a vault refuses", async () => {
    // Arrange
    const read = vi.fn(async (ref: VaultSecretRef) => {
      if (ref.secret === "shared-storageaccount-connection-string") {
        throw new Error(`could not read ${ref.vault}/${ref.secret}: the hub may not read it`);
      }
      if (ref.secret === "app-tenant" && ref.vault === "cath-bootstrap-aat") {
        throw new Error("hunter2 leaked in an unexpected message");
      }
      return vaultValue(ref);
    });

    // Act
    const failure = await readFixedSecrets(read).catch((error: unknown) => error);

    // Assert
    expect(failure).toBeInstanceOf(FixedSecretsError);
    const message = (failure as Error).message;
    expect(message).toBe(
      "the hub could not read the run's secrets: could not read cath-bootstrap-aat/app-tenant; " +
        "could not read pip-ss-kv-stg/shared-storageaccount-connection-string: the hub may not read it"
    );
    expect(message).not.toContain("hunter2");
    expect(message).not.toContain("value of");
  });
});
