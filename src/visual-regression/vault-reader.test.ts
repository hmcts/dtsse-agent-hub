import type { TokenCredential } from "@azure/identity";
import { beforeEach, describe, expect, it, vi } from "vitest";

const client = { getSecret: vi.fn() };
const made: string[] = [];

vi.mock("@azure/keyvault-secrets", () => ({
  SecretClient: vi.fn(function SecretClient(url: string) {
    made.push(url);
    return client;
  })
}));

const { createVaultReader } = await import("./vault-reader.ts");

const CREDENTIAL = {} as TokenCredential;
const REF = { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" };

function restError(statusCode: number): Error {
  return Object.assign(new Error("refused"), { statusCode });
}

describe("createVaultReader", () => {
  beforeEach(() => {
    client.getSecret.mockReset();
    made.length = 0;
  });

  it("should read the secret from its vault, with one client per vault", async () => {
    // Arrange
    client.getSecret.mockResolvedValue({ value: "hunter2" });
    const read = createVaultReader(CREDENTIAL);

    // Act
    const values = [await read(REF), await read({ ...REF, secret: "cft-valid-test-account" })];

    // Assert
    expect(values).toEqual(["hunter2", "hunter2"]);
    expect(made).toEqual(["https://cath-bootstrap-aat.vault.azure.net"]);
    expect(client.getSecret.mock.calls.map(([name]) => name)).toEqual(["cft-valid-test-account-password", "cft-valid-test-account"]);
  });

  it.each([
    [403, "the hub may not read it"],
    [404, "it is not there"],
    [500, "the vault could not be read"]
  ])("should say which secret could not be read, and why, when the vault answers %i", async (status, why) => {
    // Arrange
    client.getSecret.mockRejectedValue(restError(status));

    // Act
    const work = createVaultReader(CREDENTIAL)(REF);

    // Assert
    await expect(work).rejects.toThrow(`could not read cath-bootstrap-aat/cft-valid-test-account-password: ${why}`);
  });

  it("should refuse a secret with no value", async () => {
    // Arrange
    client.getSecret.mockResolvedValue({ value: "" });

    // Act
    const work = createVaultReader(CREDENTIAL)(REF);

    // Assert
    await expect(work).rejects.toThrow("could not read cath-bootstrap-aat/cft-valid-test-account-password: it has no value");
  });
});
