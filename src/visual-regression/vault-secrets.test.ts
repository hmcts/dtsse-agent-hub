import { describe, expect, it } from "vitest";
import type { VerificationSetup } from "./setup.ts";
import { storedVaultSecrets, type VaultEntry, type VaultUse, vaultChoice, vaultOffer, vaultSecretProblems } from "./vault-secrets.ts";

const ENTRY: VaultEntry = {
  vault: "cath-bootstrap-aat",
  secrets: ["cft-valid-test-account", "cft-valid-test-account-password"],
  hosts: ["cath.aat.platform.hmcts.net", "pip-frontend.test.platform.hmcts.net", "idam-web-public.aat.platform.hmcts.net"]
};

const SIGN_IN = [
  { goto: "/cft-login" },
  { fill: "#username", value: "{{secret:cft_user}}" },
  { fill: "#password", value: "{{secret:cft_password}}" },
  { click: "Continue" }
];

const SETUP: VerificationSetup = {
  sign_ins: [{ name: "verified", reference: SIGN_IN, target: SIGN_IN }],
  pages: [{ id: "home", reference: "/", target: "/" }]
};

function use(overrides: Partial<VaultUse> = {}): VaultUse {
  return {
    refs: {
      cft_user: { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account" },
      cft_password: { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" }
    },
    setup: SETUP,
    referenceUrl: "https://pip-frontend.test.platform.hmcts.net",
    targetUrl: "https://cath.aat.platform.hmcts.net",
    signInOrigins: ["https://idam-web-public.aat.platform.hmcts.net"],
    ...overrides
  };
}

describe("vaultOffer", () => {
  it("should offer nothing when the setting is unset or empty", () => {
    expect(vaultOffer({})).toEqual({ ok: true, entries: [] });
    expect(vaultOffer({ VISUAL_REGRESSION_VAULT_SECRETS: "  " })).toEqual({ ok: true, entries: [] });
  });

  it("should read each vault's secrets and hosts, hosts in lower case", () => {
    const offer = vaultOffer({
      VISUAL_REGRESSION_VAULT_SECRETS: JSON.stringify([
        { vault: "cath-bootstrap-aat", secrets: ["cft-valid-test-account"], hosts: ["CATH.aat.platform.hmcts.net"] }
      ])
    });

    expect(offer).toEqual({
      ok: true,
      entries: [{ vault: "cath-bootstrap-aat", secrets: ["cft-valid-test-account"], hosts: ["cath.aat.platform.hmcts.net"] }]
    });
  });

  it.each([
    ["it is not JSON", "[{", /is not JSON$/],
    ["a vault has no hosts", JSON.stringify([{ vault: "cath-aat", secrets: ["s"], hosts: [] }]), /at 0\.hosts: /],
    ["a host is an address rather than a host", JSON.stringify([{ vault: "cath-aat", secrets: ["s"], hosts: ["https://cath.aat"] }]), /at 0\.hosts\.0: /],
    ["a vault's name is not one", JSON.stringify([{ vault: "Cath_AAT", secrets: ["s"], hosts: ["cath.aat.platform.hmcts.net"] }]), /at 0\.vault: /]
  ])("should say why it cannot be read when %s", (_case, raw, error) => {
    const offer = vaultOffer({ VISUAL_REGRESSION_VAULT_SECRETS: raw });

    expect(offer.ok).toBe(false);
    expect(offer.ok ? "" : offer.error).toMatch(error);
  });
});

describe("vaultChoice", () => {
  it("should list every secret the hub offers as the vault and secret it reads", () => {
    const choice = vaultChoice({ VISUAL_REGRESSION_VAULT_SECRETS: JSON.stringify([ENTRY]) });

    expect(choice).toEqual({
      ok: true,
      offered: [
        { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account" },
        { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" }
      ]
    });
  });
});

describe("vaultSecretProblems", () => {
  it("should find nothing wrong when every host is allowed and only a sign-in uses them", () => {
    expect(vaultSecretProblems(use(), [ENTRY])).toEqual([]);
  });

  it("should refuse a secret the hub does not offer", () => {
    const problems = vaultSecretProblems(use({ refs: { admin: { vault: "cath-bootstrap-aat", secret: "sso-client-secret" } } }), [ENTRY]);

    expect(problems).toEqual(["the secret admin reads cath-bootstrap-aat/sso-client-secret, which this hub is not set up to read"]);
  });

  it("should refuse to send one to a service or sign-in service its vault does not allow", () => {
    const problems = vaultSecretProblems(
      use({
        refs: { cft_password: { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" } },
        targetUrl: "https://evil.example.com",
        signInOrigins: ["https://idam-web-public.aat.platform.hmcts.net", "https://login.example.com"]
      }),
      [ENTRY]
    );

    expect(problems).toEqual([
      "the secret cft_password reads cath-bootstrap-aat, whose secrets may not be sent to evil.example.com",
      "the secret cft_password reads cath-bootstrap-aat, whose secrets may not be sent to login.example.com"
    ]);
  });

  it("should need only the service of the side that signs in with it, and the sign-in services", () => {
    // Arrange
    const cathOnly: VaultEntry = { ...ENTRY, hosts: ["cath.aat.platform.hmcts.net", "idam-web-public.aat.platform.hmcts.net"] };
    const pipSignIn = [{ goto: "/cft-login" }, { fill: "#password", value: "{{secret:pip_password}}" }];
    const setup: VerificationSetup = { ...SETUP, sign_ins: [{ name: "verified", reference: pipSignIn, target: SIGN_IN }] };

    // Act
    const onTarget = vaultSecretProblems(use({ setup }), [cathOnly]);
    const onBoth = vaultSecretProblems(use(), [cathOnly]);

    // Assert
    expect(onTarget).toEqual([]);
    expect(onBoth).toEqual([
      "the secret cft_user reads cath-bootstrap-aat, whose secrets may not be sent to pip-frontend.test.platform.hmcts.net",
      "the secret cft_password reads cath-bootstrap-aat, whose secrets may not be sent to pip-frontend.test.platform.hmcts.net"
    ]);
  });

  it("should refuse one used anywhere but a sign-in, saying where", () => {
    const setup: VerificationSetup = {
      ...SETUP,
      pages: [{ id: "search", reference: "/search?q={{ secret:cft_user }}", target: "/search" }],
      set_up: { reference: [], target: [{ label: "Seed", http: { method: "POST", url: "/api", json: { password: "{{secret:cft_password}}" } } }] }
    };

    const problems = vaultSecretProblems(use({ setup }), [ENTRY]);

    expect(problems).toEqual([
      "the secret cft_user is read from a Key Vault, so only a sign-in may use it, not pages.0.reference",
      "the secret cft_password is read from a Key Vault, so only a sign-in may use it, not set_up.target.0.http.json.password"
    ]);
  });

  it("should let pages use a pasted secret however they like", () => {
    const setup: VerificationSetup = { ...SETUP, pages: [{ id: "search", reference: "/search?q={{secret:pasted}}", target: "/search" }] };

    expect(vaultSecretProblems(use({ setup }), [ENTRY])).toEqual([]);
  });
});

describe("storedVaultSecrets", () => {
  it("should keep only well-formed references", () => {
    expect(storedVaultSecrets({ a: { vault: "v", secret: "s" }, b: { vault: 1 }, c: null })).toEqual({ a: { vault: "v", secret: "s" } });
    expect(storedVaultSecrets(["a"])).toEqual({});
    expect(storedVaultSecrets(null)).toEqual({});
  });
});
