import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as credentialRoute from "../../src/app/api/agent/credentials/[kind]/route.ts";
import { credentialBackend } from "../../src/credentials/backend.ts";
import { DEFAULT_CLAUDE_MD } from "../../src/credentials/claude-md.ts";
import {
  credentialStatus,
  deleteCredential,
  deleteCredentialIf,
  putCredential,
  readCredential,
  readCredentialVersion,
  replaceCredentialIf,
  type SecretStore
} from "../../src/credentials/store.ts";
import { devIdentity } from "../../src/viewer/identity.ts";
import { createVirtualAgent, setDesired } from "../../src/virtual-agents/store.ts";
import { connect, insertUser, type Person, person, prisma, resetDatabase } from "./database.ts";
import { call, jsonOf } from "./routes.ts";
import { azureCacheFor, TENANT } from "./virtual-agent-suite.ts";

vi.mock("next/headers", async () => {
  const { jar } = await import("./web-session.ts");
  return { cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }) };
});
vi.mock("next/cache", async () => {
  const { revalidated } = await import("./web-session.ts");
  return { revalidatePath: (path: string) => void revalidated.push(path) };
});

const { actAs, revalidated } = await import("./web-session.ts");
const { clearGitIdentity, removeCredential, resetClaudeMd, saveClaudeMd, saveCredential, saveGitIdentity } = await import(
  "../../src/app/_actions/credentials.ts"
);
const { claudeMdSettings, credentialSettings, gitIdentitySettings } = await import("../../src/web/data.ts");

const { GET, PUT, DELETE } = credentialRoute;

const ALICE = person("alice");
const BOB = person("bob");

const GITHUB = `ghp_${"A1b2".repeat(9)}`;
const GITHUB_AGAIN = `ghp_${"Z9y8".repeat(9)}`;
const CLAUDE = `sk-ant-oat01-${"Qw_-".repeat(12)}`;
const BEDROCK = `ABSK${"QmVkcm9ja0FQSUtleS1leGFtcGxl".repeat(4)}`;
const JENKINS = "11a2b3c4d5e6f708192a3b4c5d6e7f8091";
const FIGMA = "figd_a2b3c4d5e6f708192a3b4c5d6e7f8091";
const ATLASSIAN = "user=alice@justice.gov.uk\ntoken=oauth-managed\noauth-refresh-token=refresh-0123456789abcdef";
const OTHER_TENANT = "99999999-9999-9999-9999-999999999999";
const GUEST_HOME = `c1b2c3d4-0000-4000-8000-000000000003.${OTHER_TENANT}`;
const AZURE = azureCacheFor(ALICE.oid);

function put(as: Person, kind: string, body: unknown): Promise<Response> {
  return call(PUT, { as, path: `/api/agent/credentials/${kind}`, method: "PUT", params: { kind }, body });
}

function read(as: Person, kind: string): Promise<Response> {
  return call(GET, { as, path: `/api/agent/credentials/${kind}`, params: { kind } });
}

function remove(as: Person, kind: string): Promise<Response> {
  return call(DELETE, { as, path: `/api/agent/credentials/${kind}`, method: "DELETE", params: { kind } });
}

function localStore(): SecretStore {
  const backend = credentialBackend(prisma);
  if (!backend.available) {
    throw new Error(backend.reason);
  }
  return backend.store;
}

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

/** Every column of every row the hub keeps about credentials, as text, so a test can say a value is nowhere in it. */
async function everythingStored(): Promise<string> {
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT row_to_json(c)::text AS row FROM credential c
    UNION ALL
    SELECT row_to_json(d)::text FROM (SELECT secret_name, encode(ciphertext, 'escape') AS ciphertext, updated_at FROM dev_credential_value) d
  `;
  return JSON.stringify(rows);
}

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", "a-test-session-secret-long-enough-to-be-plausible");
  vi.stubEnv("ENTRA_TENANT_ID", TENANT);
  await resetDatabase();
  revalidated.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("PUT /api/agent/credentials/{kind}", () => {
  it("should store the caller's credential and its metadata when the value is valid", async () => {
    const response = await put(ALICE, "github", { value: GITHUB });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    const row = await prisma.credential.findUniqueOrThrow({ where: { ownerOid_kind: { ownerOid: ALICE.oid, kind: "github" } } });
    expect(row).toMatchObject({ secretName: "u-dev-alice-github", accountLabel: null });
    expect(await readCredential(prisma, localStore(), ALICE.oid, "github")).toBe(GITHUB);
  });

  it("should tag the stored value and its row with where it was saved from when it saves one", async () => {
    await insertUser(ALICE);
    const tags: Record<string, string>[] = [];
    const store: SecretStore = {
      acceptsDevIdentities: true,
      put: async (_name, _value, tag) => void tags.push(tag),
      get: async () => undefined,
      remove: async () => undefined
    };

    await putCredential(prisma, store, { actorOid: ALICE.oid, ownerOid: ALICE.oid, kind: "github", value: GITHUB, via: "pod" });

    expect(tags).toEqual([{ owner: ALICE.oid, kind: "github", via: "pod" }]);
    expect(await prisma.credential.findFirstOrThrow({ select: { updatedVia: true } })).toEqual({ updatedVia: "pod" });
  });

  it("should keep the value out of every column the hub stores when it saves one", async () => {
    await put(ALICE, "github", { value: GITHUB });
    await put(ALICE, "azure", { value: AZURE });

    const stored = await everythingStored();
    expect(stored).toContain("u-dev-alice-github");
    expect(stored).not.toContain(GITHUB);
    expect(stored).not.toContain(AZURE);
    expect(stored).not.toContain("refresh-secret");
  });

  it("should label an Azure token cache with its account when it is saved", async () => {
    expect((await put(ALICE, "azure", { value: AZURE })).status).toBe(204);

    expect((await credentialStatus(prisma, ALICE.oid)).find((status) => status.kind === "azure")).toMatchObject({
      stored: true,
      accountLabel: "alice@example.com"
    });
  });

  it("should refuse an Azure token cache with 400 when it is signed in as someone else", async () => {
    const response = await put(ALICE, "azure", { value: azureCacheFor(BOB.oid) });

    expect(response.status).toBe(400);
    expect((await jsonOf<{ error: string }>(response)).error).toContain("someone other than you");
    expect(await prisma.credential.count()).toBe(0);
    expect(await prisma.devCredentialValue.count()).toBe(0);
  });

  it("should store an Azure token cache when the owner signed in to this tenant as a guest", async () => {
    const guest = azureCacheFor(ALICE.oid, { home: GUEST_HOME });

    expect((await put(ALICE, "azure", { value: guest })).status).toBe(204);
    expect(await readCredential(prisma, localStore(), ALICE.oid, "azure")).toBe(guest);
  });

  it("should store an Azure token cache when the owner signed in with az login and no tenant", async () => {
    const laptop = azureCacheFor(ALICE.oid, { realms: ["organizations", TENANT, OTHER_TENANT] });

    expect((await put(ALICE, "azure", { value: laptop })).status).toBe(204);
    expect(await readCredential(prisma, localStore(), ALICE.oid, "azure")).toBe(laptop);
  });

  it("should refuse an Azure token cache with 400 when a guest owner signed in to another tenant", async () => {
    const response = await put(ALICE, "azure", { value: azureCacheFor(ALICE.oid, { realms: [OTHER_TENANT], home: GUEST_HOME }) });

    expect(response.status).toBe(400);
    const { error } = await jsonOf<{ error: string }>(response);
    expect(error).toContain("signed in to another tenant");
    expect(error).toContain(`az login --tenant ${TENANT}`);
    expect(error).not.toContain(OTHER_TENANT);
    expect(await prisma.credential.count()).toBe(0);
    expect(await prisma.devCredentialValue.count()).toBe(0);
  });

  it("should refuse an Azure token cache with 400 when it holds a refresh token for no account in it", async () => {
    const response = await put(ALICE, "azure", { value: azureCacheFor(ALICE.oid, { refreshTokens: [`${ALICE.oid}.${TENANT}`, `${BOB.oid}.${TENANT}`] }) });

    expect(response.status).toBe(400);
    expect((await jsonOf<{ error: string }>(response)).error).toContain("someone other than you");
    expect(await prisma.credential.count()).toBe(0);
    expect(await prisma.devCredentialValue.count()).toBe(0);
  });

  it("should answer 503 for an Azure token cache when the hub's tenant is not configured", async () => {
    vi.stubEnv("ENTRA_TENANT_ID", "");

    expect((await put(ALICE, "azure", { value: AZURE })).status).toBe(503);
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should replace the value and move the timestamp when the same kind is saved again", async () => {
    await put(ALICE, "github", { value: GITHUB });
    const first = await prisma.credential.findUniqueOrThrow({ where: { ownerOid_kind: { ownerOid: ALICE.oid, kind: "github" } } });

    expect((await put(ALICE, "github", { value: GITHUB_AGAIN })).status).toBe(204);

    const second = await prisma.credential.findUniqueOrThrow({ where: { ownerOid_kind: { ownerOid: ALICE.oid, kind: "github" } } });
    expect(second.updatedAt.getTime()).toBeGreaterThanOrEqual(first.updatedAt.getTime());
    expect(await readCredential(prisma, localStore(), ALICE.oid, "github")).toBe(GITHUB_AGAIN);
    expect(await prisma.devCredentialValue.count()).toBe(1);
  });

  it.each([
    ["a value of the wrong shape", "github", { value: "not-a-token" }, 400, "GitHub token"],
    ["a body without a value", "github", {}, 400, "value"],
    ["a value that is not a string", "claude", { value: 42 }, 400, "value"],
    ["an Azure value that is not a token cache", "azure", { value: "abcd" }, 400, "Azure token cache"],
    ["an unknown kind", "ssh", { value: GITHUB }, 404, "no such kind"]
  ])("should refuse %s without storing anything", async (_label, kind, body, status, error) => {
    const response = await put(ALICE, kind, body);

    expect(response.status).toBe(status);
    expect((await jsonOf<{ error: string }>(response)).error).toContain(error);
    expect(await prisma.credential.count()).toBe(0);
    expect(await prisma.devCredentialValue.count()).toBe(0);
  });

  it("should never echo the value back when it refuses one", async () => {
    const response = await put(ALICE, "claude", { value: `sk-ant-${"x".repeat(5)}` });

    expect(await response.text()).not.toContain("sk-ant-xxxxx");
  });

  it("should answer 503 and store nothing when the deployment's credentials store is unusable", async () => {
    vi.stubEnv("CREDENTIALS_VAULT_URL", "http://not-a-vault.example");

    const response = await put(ALICE, "github", { value: GITHUB });

    expect(response.status).toBe(503);
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should refuse a development identity before touching the vault when the deployment has one", async () => {
    vi.stubEnv("CREDENTIALS_VAULT_URL", "https://dtsse-ah-creds-test.vault.azure.net/");

    const response = await put(ALICE, "github", { value: GITHUB });

    expect(response.status).toBe(403);
    expect((await jsonOf<{ error: string }>(response)).error).toContain("development identity");
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should tell the owner's pods when a credential is saved, naming the kind and never the value", async () => {
    const listener = await connect();
    try {
      const payloads: string[] = [];
      listener.on("notification", (message) => payloads.push(message.payload ?? ""));
      await listener.query("LISTEN hub_events");

      await put(ALICE, "github", { value: GITHUB });
      await remove(ALICE, "github");

      await expect.poll(() => payloads.length).toBe(2);
      expect(payloads.map((payload) => JSON.parse(payload))).toEqual([
        { type: "credential", owner_oid: ALICE.oid, kind: "github" },
        { type: "credential", owner_oid: ALICE.oid, kind: "github" }
      ]);
      expect(payloads.join("")).not.toContain(GITHUB);
    } finally {
      await listener.end();
    }
  });
});

describe("DELETE /api/agent/credentials/{kind}", () => {
  it("should remove the value and the metadata when the caller has one stored", async () => {
    await put(ALICE, "github", { value: GITHUB });

    expect((await remove(ALICE, "github")).status).toBe(204);

    expect(await prisma.credential.count()).toBe(0);
    expect(await prisma.devCredentialValue.count()).toBe(0);
    expect(await readCredential(prisma, localStore(), ALICE.oid, "github")).toBeUndefined();
  });

  it("should succeed when there is nothing to delete", async () => {
    expect((await remove(ALICE, "claude")).status).toBe(204);
  });

  it("should answer 404 when the kind is unknown", async () => {
    expect((await remove(ALICE, "ssh")).status).toBe(404);
  });
});

// Agents reach Claude through the gateway or their owner's own licence, so there is no key to store under any name.
describe("an Amazon Bedrock API key", () => {
  it("should answer 404 and store nothing when one is sent from the command line", async () => {
    const response = await put(ALICE, "bedrock", { value: BEDROCK });

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(BEDROCK);
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should answer 404 when one is read back or deleted", async () => {
    expect((await read(ALICE, "bedrock")).status).toBe(404);
    expect((await remove(ALICE, "bedrock")).status).toBe(404);
  });

  it("should refuse one and never echo it when it is pasted from the web", async () => {
    actAs("alice");

    const result = await saveCredential(form({ kind: "bedrock", value: BEDROCK }));

    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("can be pasted here") });
    expect(JSON.stringify(result)).not.toContain(BEDROCK);
    expect(await prisma.credential.count()).toBe(0);
  });
});

describe("reading credentials back", () => {
  it.each(["github", "azure", "claude", "jenkins", "atlassian"])(
    "should answer 405 and never the value when the owner asks for their stored %s",
    async (kind) => {
      const values: Record<string, string> = { github: GITHUB, azure: AZURE, claude: CLAUDE, jenkins: JENKINS, atlassian: ATLASSIAN };
      expect((await put(ALICE, kind, { value: values[kind] })).status).toBe(204);

      const response = await read(ALICE, kind);

      expect(response.status).toBe(405);
      const body = await response.text();
      expect(body).toContain("write-only");
      expect(body).not.toContain(values[kind]!);
    }
  );

  it("should answer 404 when the owner asks for an unknown kind", async () => {
    expect((await read(ALICE, "ssh")).status).toBe(404);
  });

  it("should report what is stored as metadata alone when the status is read", async () => {
    await put(ALICE, "github", { value: GITHUB });
    await put(ALICE, "azure", { value: AZURE });

    const statuses = await credentialStatus(prisma, ALICE.oid);

    expect(statuses.map((status) => [status.kind, status.stored])).toEqual([
      ["github", true],
      ["azure", true],
      ["claude", false],
      ["jenkins", false],
      ["claude_md", false],
      ["git_identity", false],
      ["atlassian", false],
      ["microsoft", false],
      ["figma", false]
    ]);
    expect(JSON.stringify(statuses)).not.toContain(GITHUB);
    expect(JSON.stringify(statuses)).not.toContain(AZURE);
  });

  it("should give the settings page metadata and never a value when the viewer has credentials stored", async () => {
    await put(ALICE, "github", { value: GITHUB });

    const settings = await credentialSettings({ ...devIdentity("alice"), modelRoute: "gateway", actionLogReader: false });

    expect(settings).toMatchObject({ available: true, modelRoute: "gateway" });
    expect(JSON.stringify(settings)).not.toContain(GITHUB);
  });

  it("should tell the settings page credentials are unavailable when the deployment cannot store them", async () => {
    vi.stubEnv("CREDENTIALS_VAULT_URL", "https://dtsse-ah-creds-test.vault.azure.net/");

    expect(await credentialSettings({ ...devIdentity("alice"), modelRoute: "gateway", actionLogReader: false })).toMatchObject({
      available: false,
      reason: expect.stringContaining("development identity")
    });

    vi.stubEnv("CREDENTIALS_VAULT_URL", "");
    vi.stubEnv("SESSION_SECRET", "");
    expect(await credentialSettings({ ...devIdentity("alice"), modelRoute: "gateway", actionLogReader: false })).toMatchObject({ available: false });
  });
});

describe("ownership", () => {
  it("should keep each person's credentials apart when two people store the same kind", async () => {
    await put(ALICE, "github", { value: GITHUB });
    await put(BOB, "github", { value: GITHUB_AGAIN });

    expect(await readCredential(prisma, localStore(), ALICE.oid, "github")).toBe(GITHUB);
    expect(await readCredential(prisma, localStore(), BOB.oid, "github")).toBe(GITHUB_AGAIN);

    await remove(BOB, "github");
    expect(await readCredential(prisma, localStore(), ALICE.oid, "github")).toBe(GITHUB);
  });

  it("should refuse to save or delete someone else's credential when the actor is not the owner", async () => {
    await insertUser(ALICE);
    await insertUser(BOB);
    await put(ALICE, "github", { value: GITHUB });

    await expect(
      putCredential(prisma, localStore(), { actorOid: BOB.oid, ownerOid: ALICE.oid, kind: "github", value: GITHUB_AGAIN, via: "web" })
    ).rejects.toThrow("your own credentials");
    await expect(deleteCredential(prisma, localStore(), { actorOid: BOB.oid, ownerOid: ALICE.oid, kind: "github" })).rejects.toThrow("your own credentials");
    expect(await readCredential(prisma, localStore(), ALICE.oid, "github")).toBe(GITHUB);
  });

  it("should refuse an owner whose oid could not name a secret", async () => {
    await expect(putCredential(prisma, localStore(), { actorOid: "dev-a_b", ownerOid: "dev-a_b", kind: "github", value: GITHUB, via: "web" })).rejects.toThrow(
      "Entra user"
    );
  });

  it("should drop a person's credential metadata when the person is deleted", async () => {
    await put(ALICE, "github", { value: GITHUB });

    await prisma.user.delete({ where: { oid: ALICE.oid } });

    expect(await prisma.credential.count()).toBe(0);
  });
});

describe("saveCredential and removeCredential", () => {
  it("should save a pasted GitHub token as the signed-in person, from the web, when it is valid", async () => {
    actAs("alice");

    const result = await saveCredential(form({ kind: "github", value: ` ${GITHUB}\n`, ownerOid: BOB.oid }));

    expect(result).toEqual({ ok: true, confirmation: "Your GitHub token is stored. Your assistant uses it from its next start." });
    const row = await prisma.credential.findFirstOrThrow();
    expect(row).toMatchObject({ ownerOid: devIdentity("alice").oid, kind: "github" });
    expect(revalidated).toContain("/assistant");
    expect(JSON.stringify(result)).not.toContain(GITHUB);
  });

  it("should refuse a pasted GitHub App token, which expires within hours, while the agent API still stores one", async () => {
    actAs("alice");
    const shortLived = `ghs_${"c".repeat(36)}`;

    expect(await saveCredential(form({ kind: "github", value: shortLived }))).toEqual({
      ok: false,
      error: "that GitHub token expires within hours; use a personal access token (ghp_ or github_pat_) instead"
    });
    expect(await prisma.credential.count()).toBe(0);
    expect((await put(ALICE, "github", { value: shortLived })).status).toBe(204);
  });

  it("should refuse a Claude token when the viewer's agents reach Claude through HMCTS", async () => {
    actAs("alice");

    expect(await saveCredential(form({ kind: "claude", value: CLAUDE }))).toMatchObject({
      ok: false,
      error: expect.stringContaining("reach Claude through HMCTS")
    });
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should save a Claude token when the viewer is on their own licence", async () => {
    actAs("own-licence");

    expect(await saveCredential(form({ kind: "claude", value: CLAUDE }))).toEqual({
      ok: true,
      confirmation: "Your Claude token is stored. Your assistant uses it from its next start."
    });
    expect(await readCredential(prisma, localStore(), devIdentity("own-licence").oid, "claude")).toBe(CLAUDE);
  });

  it("should save a Claude token when the viewer and their agent are both on their own licence", async () => {
    const who = person("own-licence");
    await insertUser(who);
    await createVirtualAgent(prisma, { owner: who, modelRoute: "own-licence", name: "assistant" });
    actAs("own-licence");

    await saveCredential(form({ kind: "claude", value: CLAUDE }));

    expect(await readCredential(prisma, localStore(), who.oid, "claude")).toBe(CLAUDE);
  });

  // The agent's route is fixed on its row when it is created, and its pod boots on that; the viewer's follows their
  // `AIGateway.User` app role. Someone granted that role afterwards is on the gateway while an agent of theirs is
  // still on their own licence, waiting for the Claude token the web refused to take.
  it("should save a Claude token when the viewer is on the gateway but an agent of theirs is on their own licence", async () => {
    await insertUser(ALICE);
    await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "own-licence", name: "assistant" });
    actAs("alice");

    expect(await saveCredential(form({ kind: "claude", value: CLAUDE }))).toEqual({
      ok: true,
      confirmation: "Your Claude token is stored. Your assistant uses it from its next start."
    });
    expect(await readCredential(prisma, localStore(), ALICE.oid, "claude")).toBe(CLAUDE);
  });

  it("should save a Claude token when the viewer is on their own licence but every agent of theirs is on the gateway", async () => {
    const who = person("own-licence");
    await insertUser(who);
    await createVirtualAgent(prisma, { owner: who, modelRoute: "gateway", name: "assistant" });
    actAs("own-licence");

    expect(await saveCredential(form({ kind: "claude", value: CLAUDE }))).toEqual({
      ok: true,
      confirmation: "Your Claude token is stored. Your assistant uses it from its next start."
    });
    expect(await readCredential(prisma, localStore(), who.oid, "claude")).toBe(CLAUDE);
  });

  it("should refuse a Claude token when the only agent that wanted one is being deleted", async () => {
    await insertUser(ALICE);
    const agent = await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "own-licence", name: "assistant" });
    await setDesired(prisma, ALICE.oid, agent.id, "deleted");
    actAs("alice");

    expect(await saveCredential(form({ kind: "claude", value: CLAUDE }))).toMatchObject({
      ok: false,
      error: expect.stringContaining("reach Claude through HMCTS")
    });
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should tell the settings page a Claude token is wanted when the viewer is on the gateway and an agent of theirs is not", async () => {
    await insertUser(ALICE);
    await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "own-licence", name: "assistant" });

    expect(await credentialSettings({ ...devIdentity("alice"), modelRoute: "gateway", actionLogReader: false })).toMatchObject({
      modelRoute: "gateway",
      claudeTokenUsable: true
    });
  });

  it.each([
    ["an Azure cache, which comes from the virtual agent", { kind: "azure", value: AZURE }, "can be pasted here"],
    ["an unknown kind", { kind: "ssh", value: GITHUB }, "can be pasted here"],
    ["a property every object has", { kind: "toString", value: GITHUB }, "can be pasted here"],
    ["a malformed token", { kind: "github", value: "nope" }, "GitHub token"]
  ])("should refuse %s when it is pasted", async (_label, values, error) => {
    actAs("alice");

    expect(await saveCredential(form(values))).toMatchObject({ ok: false, error: expect.stringContaining(error) });
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should say why when the deployment cannot store credentials", async () => {
    actAs("alice");
    vi.stubEnv("CREDENTIALS_VAULT_URL", "http://not-a-vault.example");

    expect(await saveCredential(form({ kind: "github", value: GITHUB }))).toMatchObject({ ok: false, error: expect.stringContaining("https") });
    expect(await removeCredential(form({ kind: "github" }))).toMatchObject({ ok: false, error: expect.stringContaining("https") });
  });

  it("should delete the signed-in person's own credential when asked", async () => {
    actAs("alice");
    await saveCredential(form({ kind: "github", value: GITHUB }));

    expect(await removeCredential(form({ kind: "github" }))).toEqual({ ok: true });
    expect(await prisma.credential.count()).toBe(0);
  });

  describe("when a sign-in a running assistant may hold is removed", () => {
    /** Alice's assistant on `modelRoute`, meant to be running and at `status`, and its status after `act`. */
    async function statusAfter(
      act: () => Promise<unknown>,
      modelRoute: "own-licence" | "gateway" = "own-licence",
      status: "running" | "requested" | "failed" = "running"
    ): Promise<string> {
      const running = await createVirtualAgent(prisma, { owner: ALICE, modelRoute, name: "assistant" });
      await prisma.virtualAgent.update({ where: { id: running.id }, data: { status } });
      await act();
      return (await prisma.virtualAgent.findUniqueOrThrow({ where: { id: running.id } })).status;
    }

    beforeEach(async () => {
      await insertUser(ALICE);
      actAs("alice");
    });

    it("should restart a running assistant when a sign-in it holds is removed, so it stops using it, and leave a stopped one", async () => {
      const stopped = await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "own-licence", name: "spare" });
      await setDesired(prisma, ALICE.oid, stopped.id, "stopped");
      await saveCredential(form({ kind: "github", value: GITHUB }));

      expect(await statusAfter(async () => expect(await removeCredential(form({ kind: "github" }))).toEqual({ ok: true }))).toBe("provisioning");
      expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id: stopped.id } })).desired).toBe("stopped");
    });

    it("should restart a running assistant when the agent API removes a sign-in it holds, as the web does", async () => {
      await put(ALICE, "github", { value: GITHUB });

      expect(await statusAfter(() => remove(ALICE, "github"))).toBe("provisioning");
    });

    it.each([
      ["the sign-in removed was never stored", "jenkins", "own-licence"],
      ["a sign-in the hub reads for itself is removed", "microsoft", "own-licence"],
      ["a Claude token is removed from an assistant on the HMCTS gateway, which never used it", "claude", "gateway"]
    ] as const)("should restart nothing when %s", async (_when, kind, modelRoute) => {
      if (kind === "claude") {
        await put(ALICE, "claude", { value: CLAUDE });
      }

      expect(await statusAfter(() => removeCredential(form({ kind })), modelRoute)).toBe("running");
    });

    it.each(["requested", "failed"] as const)("should leave an assistant %s as it is, since it reads its sign-ins when it starts", async (status) => {
      await put(ALICE, "github", { value: GITHUB });

      expect(await statusAfter(() => removeCredential(form({ kind: "github" })), "own-licence", status)).toBe(status);
    });
  });

  it("should refuse to delete when no kind is named", async () => {
    actAs("alice");

    expect(await removeCredential(form({ kind: "" }))).toMatchObject({ ok: false, error: "no credential was named" });
  });
});

describe("a Jenkins API token", () => {
  it("should store the caller's token from the command line when it is valid", async () => {
    expect((await put(ALICE, "jenkins", { value: ` ${JENKINS}\n` })).status).toBe(204);

    expect(await prisma.credential.findFirstOrThrow()).toMatchObject({
      ownerOid: ALICE.oid,
      kind: "jenkins",
      secretName: "u-dev-alice-jenkins"
    });
    expect(await readCredential(prisma, localStore(), ALICE.oid, "jenkins")).toBe(JENKINS);
    expect(await everythingStored()).not.toContain(JENKINS);
  });

  it("should refuse a pasted Claude token with an error saying what it is, never echoing it", async () => {
    const response = await put(ALICE, "jenkins", { value: CLAUDE });

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("Claude token, not a Jenkins API token");
    expect(body).not.toContain(CLAUDE);
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should save a pasted token from the web and list it with the others", async () => {
    actAs("alice");

    expect(await saveCredential(form({ kind: "jenkins", value: JENKINS }))).toEqual({
      ok: true,
      confirmation: "Your Jenkins API token is stored. Your assistant uses it from its next start."
    });

    const statuses = await credentialStatus(prisma, devIdentity("alice").oid);
    expect(statuses.map((status) => [status.kind, status.stored])).toContainEqual(["jenkins", true]);
    expect(revalidated).toContain("/assistant");
  });
});

describe("a Figma personal access token", () => {
  function figmaAnswers(status: number, body: unknown = { email: "alice@justice.gov.uk", handle: "Alice" }): void {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("should store the token Figma accepts, labelled with the account it belongs to", async () => {
    figmaAnswers(200);

    expect((await put(ALICE, "figma", { value: ` ${FIGMA}\n` })).status).toBe(204);

    expect(await prisma.credential.findFirstOrThrow()).toMatchObject({
      ownerOid: ALICE.oid,
      kind: "figma",
      secretName: "u-dev-alice-figma",
      accountLabel: "alice@justice.gov.uk"
    });
    expect(await readCredential(prisma, localStore(), ALICE.oid, "figma")).toBe(FIGMA);
    expect(await everythingStored()).not.toContain(FIGMA);
  });

  it("should refuse a token Figma rejects, store nothing, and never echo it", async () => {
    figmaAnswers(403, { status: 403, err: "Invalid token" });

    const response = await put(ALICE, "figma", { value: FIGMA });

    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(FIGMA);
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should answer 502 and store nothing when Figma cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));

    expect((await put(ALICE, "figma", { value: FIGMA })).status).toBe(502);
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should save a pasted token from the web and list it with the others", async () => {
    figmaAnswers(200);
    actAs("alice");

    expect(await saveCredential(form({ kind: "figma", value: FIGMA }))).toEqual({
      ok: true,
      confirmation: "Your Figma personal access token is stored. Your assistant uses it from its next start."
    });

    const statuses = await credentialStatus(prisma, devIdentity("alice").oid);
    expect(statuses.map((status) => [status.kind, status.stored])).toContainEqual(["figma", true]);
  });
});

describe("a CLAUDE.md", () => {
  const TEXT = "# Alice\n\n- I work on PCS; private: the payments outage.\n\tIndented line, trailing spaces  \n\n";

  it("should store the caller's text from the command line and give it back to them exactly when they read it", async () => {
    expect((await put(ALICE, "claude_md", { value: TEXT })).status).toBe(204);

    const response = await read(ALICE, "claude_md");

    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toEqual({ value: TEXT });
    expect(await prisma.credential.findFirstOrThrow()).toMatchObject({
      ownerOid: ALICE.oid,
      kind: "claude_md",
      secretName: "u-dev-alice-claude-md"
    });
    expect(await everythingStored()).not.toContain("payments outage");
  });

  it("should answer 404, not the default, when the owner has stored none", async () => {
    const response = await read(ALICE, "claude_md");

    expect(response.status).toBe(404);
    expect(await jsonOf(response)).toEqual({ error: "no claude_md credential is stored" });
  });

  it("should never give one person another's CLAUDE.md when both read theirs", async () => {
    await put(ALICE, "claude_md", { value: TEXT });

    const response = await read(BOB, "claude_md");

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("payments outage");
  });

  it("should refuse text with a control character with 400, never echoing it", async () => {
    const response = await put(ALICE, "claude_md", { value: "private context\u0007" });

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("printable text");
    expect(body).not.toContain("private context");
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should refuse text over the byte limit with 400 when it is within the character limit", async () => {
    const response = await put(ALICE, "claude_md", { value: "é".repeat(12_001) });

    expect(response.status).toBe(400);
    expect((await jsonOf(response)).error).toContain("bytes");
  });

  it("should remove it when the owner deletes it from the command line", async () => {
    await put(ALICE, "claude_md", { value: TEXT });

    expect((await remove(ALICE, "claude_md")).status).toBe(204);
    expect((await read(ALICE, "claude_md")).status).toBe(404);
  });

  it("should save the text from the web with LF line endings, as the viewer, and tell the Assistant's pages", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    actAs("alice");

    const result = await saveClaudeMd(form({ value: "# Me\r\n\r\nBe brief.\r\n", ownerOid: BOB.oid }));

    expect(result).toEqual({ ok: true, confirmation: "Your CLAUDE.md is saved. Each agent uses it from its next Claude start" });
    expect(await readCredential(prisma, localStore(), devIdentity("alice").oid, "claude_md")).toBe("# Me\n\nBe brief.\n");
    expect(await prisma.credential.findFirstOrThrow()).toMatchObject({ ownerOid: devIdentity("alice").oid, kind: "claude_md" });
    expect(revalidated).toContain("/assistant");
  });

  it("should say why and store nothing when the web save is refused", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    actAs("alice");

    expect(await saveClaudeMd(form({ value: "  \n " }))).toEqual({ ok: false, error: "write your CLAUDE.md, or reset it to the default" });
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should delete the stored text when the viewer resets it to the default", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    actAs("alice");
    await saveClaudeMd(form({ value: TEXT }));

    expect(await resetClaudeMd()).toEqual({ ok: true, confirmation: "Your CLAUDE.md is back to the default" });
    expect(await prisma.credential.count()).toBe(0);
    expect(await prisma.devCredentialValue.count()).toBe(0);
  });

  it("should refuse to save or reset when virtual agents are off", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "");
    actAs("alice");

    expect(await saveClaudeMd(form({ value: TEXT }))).toMatchObject({ ok: false, error: expect.stringContaining("not available") });
    expect(await resetClaudeMd()).toMatchObject({ ok: false, error: expect.stringContaining("not available") });
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should say why when the deployment cannot store it", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    actAs("alice");
    vi.stubEnv("CREDENTIALS_VAULT_URL", "http://not-a-vault.example");

    expect(await saveClaudeMd(form({ value: TEXT }))).toMatchObject({ ok: false, error: expect.stringContaining("https") });
    expect(await resetClaudeMd()).toMatchObject({ ok: false, error: expect.stringContaining("https") });
  });

  it("should give the page the default when nothing is stored, and the viewer's own text once it is", async () => {
    const viewer = devIdentity("alice");

    expect(await claudeMdSettings(viewer)).toEqual({ available: true, stored: false, text: DEFAULT_CLAUDE_MD, updatedAt: null });

    await put(ALICE, "claude_md", { value: TEXT });

    expect(await claudeMdSettings(viewer)).toEqual({ available: true, stored: true, text: TEXT, updatedAt: expect.any(String) });
    expect(await claudeMdSettings(devIdentity("bob"))).toMatchObject({ stored: false, text: DEFAULT_CLAUDE_MD });
  });

  it("should tell the page it is unavailable when the deployment cannot store it", async () => {
    vi.stubEnv("CREDENTIALS_VAULT_URL", "https://dtsse-ah-creds-test.vault.azure.net/");
    expect(await claudeMdSettings(devIdentity("alice"))).toMatchObject({ available: false, reason: expect.stringContaining("development identity") });

    vi.stubEnv("CREDENTIALS_VAULT_URL", "");
    vi.stubEnv("SESSION_SECRET", "");
    expect(await claudeMdSettings(devIdentity("alice"))).toMatchObject({ available: false });
  });

  it("should leave it out of the credentials the settings list shows when one is stored", async () => {
    await put(ALICE, "claude_md", { value: TEXT });

    const settings = await credentialSettings({ ...devIdentity("alice"), modelRoute: "gateway", actionLogReader: false });

    expect(settings.available && settings.statuses.map((status) => status.kind)).toEqual([
      "github",
      "azure",
      "claude",
      "jenkins",
      "atlassian",
      "microsoft",
      "figma"
    ]);
  });

  it("should not be pasteable as an ordinary credential when the credentials form names it", async () => {
    actAs("alice");

    expect(await saveCredential(form({ kind: "claude_md", value: TEXT }))).toMatchObject({ ok: false, error: expect.stringContaining("can be pasted here") });
  });
});

describe("a git identity", () => {
  const IDENTITY = JSON.stringify({ name: "Alice Example", email: "alice@example.com" });

  it("should store the caller's identity from the command line and give it back to them when they read it", async () => {
    expect((await put(ALICE, "git_identity", { value: IDENTITY })).status).toBe(204);

    const response = await read(ALICE, "git_identity");

    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toEqual({ value: IDENTITY });
    expect(await prisma.credential.findFirstOrThrow()).toMatchObject({
      ownerOid: ALICE.oid,
      kind: "git_identity",
      secretName: "u-dev-alice-git-identity"
    });
  });

  it("should answer 404 when the owner has stored none", async () => {
    const response = await read(ALICE, "git_identity");

    expect(response.status).toBe(404);
    expect(await jsonOf(response)).toEqual({ error: "no git_identity credential is stored" });
  });

  it("should never give one person another's git identity when both read theirs", async () => {
    await put(ALICE, "git_identity", { value: IDENTITY });

    const response = await read(BOB, "git_identity");

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("alice@example.com");
  });

  it("should refuse an identity with 400 when its email is not an address", async () => {
    const response = await put(ALICE, "git_identity", { value: JSON.stringify({ email: "alice" }) });

    expect(response.status).toBe(400);
    expect(await jsonOf(response)).toEqual({ error: "that is not an email address" });
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should save the fields from the web as the viewer, storing only those set, and tell the Assistant's pages", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    actAs("alice");

    const result = await saveGitIdentity(form({ name: "", email: " alice@example.com ", ownerOid: BOB.oid }));

    expect(result).toEqual({ ok: true, confirmation: "Your git identity is saved. Each agent uses it from its next Claude start" });
    expect(await readCredential(prisma, localStore(), devIdentity("alice").oid, "git_identity")).toBe('{"email":"alice@example.com"}');
    expect(await prisma.credential.findFirstOrThrow()).toMatchObject({ ownerOid: devIdentity("alice").oid, kind: "git_identity" });
    expect(revalidated).toContain("/assistant");
  });

  it("should say why and store nothing when the web save has neither field", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    actAs("alice");

    expect(await saveGitIdentity(form({ name: " ", email: "" }))).toEqual({ ok: false, error: "set a name or an email, or clear the git identity" });
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should delete the stored identity when the viewer clears it", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    actAs("alice");
    await saveGitIdentity(form({ name: "Alice", email: "" }));

    expect(await clearGitIdentity()).toEqual({ ok: true, confirmation: "Your virtual agents are back to the default git identity" });
    expect(await prisma.credential.count()).toBe(0);
    expect(await prisma.devCredentialValue.count()).toBe(0);
  });

  it("should refuse to save or clear when virtual agents are off", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "");
    actAs("alice");

    expect(await saveGitIdentity(form({ name: "Alice", email: "" }))).toMatchObject({ ok: false, error: expect.stringContaining("not available") });
    expect(await clearGitIdentity()).toMatchObject({ ok: false, error: expect.stringContaining("not available") });
    expect(await prisma.credential.count()).toBe(0);
  });

  it("should say why when the deployment cannot store it", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "true");
    actAs("alice");
    vi.stubEnv("CREDENTIALS_VAULT_URL", "http://not-a-vault.example");

    expect(await saveGitIdentity(form({ name: "Alice", email: "" }))).toMatchObject({ ok: false, error: expect.stringContaining("https") });
    expect(await clearGitIdentity()).toMatchObject({ ok: false, error: expect.stringContaining("https") });
  });

  it("should give the page empty fields when nothing is stored, and the viewer's own once it is", async () => {
    const viewer = devIdentity("alice");

    expect(await gitIdentitySettings(viewer)).toEqual({ available: true, stored: false, identity: {} });

    await put(ALICE, "git_identity", { value: IDENTITY });

    expect(await gitIdentitySettings(viewer)).toEqual({ available: true, stored: true, identity: { name: "Alice Example", email: "alice@example.com" } });
    expect(await gitIdentitySettings(devIdentity("bob"))).toEqual({ available: true, stored: false, identity: {} });
  });

  it("should tell the page it is unavailable when the deployment cannot store it", async () => {
    vi.stubEnv("CREDENTIALS_VAULT_URL", "https://dtsse-ah-creds-test.vault.azure.net/");
    expect(await gitIdentitySettings(devIdentity("alice"))).toMatchObject({ available: false, reason: expect.stringContaining("development identity") });

    vi.stubEnv("CREDENTIALS_VAULT_URL", "");
    vi.stubEnv("SESSION_SECRET", "");
    expect(await gitIdentitySettings(devIdentity("alice"))).toMatchObject({ available: false });
  });

  it("should leave it out of the credentials the settings list shows when one is stored", async () => {
    await put(ALICE, "git_identity", { value: IDENTITY });

    const settings = await credentialSettings({ ...devIdentity("alice"), modelRoute: "gateway", actionLogReader: false });

    expect(settings.available && settings.statuses.map((status) => status.kind)).toEqual([
      "github",
      "azure",
      "claude",
      "jenkins",
      "atlassian",
      "microsoft",
      "figma"
    ]);
  });

  it("should not be pasteable as an ordinary credential when the credentials form names it", async () => {
    actAs("alice");

    expect(await saveCredential(form({ kind: "git_identity", value: IDENTITY }))).toMatchObject({
      ok: false,
      error: expect.stringContaining("can be pasted here")
    });
  });
});

describe("a Microsoft 365 connection's conditional writes", () => {
  const connection = (refresh: string) => JSON.stringify({ refresh_token: refresh, account: "alice@hmcts.net", scope: "Mail.Read" });
  const target = { actorOid: ALICE.oid, ownerOid: ALICE.oid, kind: "microsoft" as const };

  async function connected(refresh = "first-refresh"): Promise<Date> {
    await insertUser(ALICE);
    await putCredential(prisma, localStore(), { ...target, value: connection(refresh), via: "web" });
    return (await readCredentialVersion(prisma, localStore(), ALICE.oid, "microsoft"))!.updatedAt;
  }

  it("should keep a rotated refresh token when the connection is still the one read", async () => {
    const read = await connected();

    expect(await replaceCredentialIf(prisma, localStore(), { ...target, value: connection("rotated"), via: "pod" }, read)).toMatchObject({ written: true });
    expect(await readCredential(prisma, localStore(), ALICE.oid, "microsoft")).toBe(connection("rotated"));
  });

  it("should let a disconnect win and write nothing back when the disconnect lands before the rotation", async () => {
    const read = await connected();
    await deleteCredential(prisma, localStore(), target);

    expect(await replaceCredentialIf(prisma, localStore(), { ...target, value: connection("rotated"), via: "pod" }, read)).toEqual({
      written: false,
      reason: "gone"
    });
    expect((await credentialStatus(prisma, ALICE.oid)).find((row) => row.kind === "microsoft")?.stored).toBe(false);
  });

  it("should let a disconnect win when it lands after the rotation", async () => {
    const read = await connected();
    await replaceCredentialIf(prisma, localStore(), { ...target, value: connection("rotated"), via: "pod" }, read);
    await deleteCredential(prisma, localStore(), target);

    expect((await credentialStatus(prisma, ALICE.oid)).find((row) => row.kind === "microsoft")?.stored).toBe(false);
    expect(await readCredential(prisma, localStore(), ALICE.oid, "microsoft")).toBeUndefined();
  });

  it("should end disconnected whichever commits first when a disconnect and a rotation run at once", async () => {
    const read = await connected();

    await Promise.all([
      replaceCredentialIf(prisma, localStore(), { ...target, value: connection("rotated"), via: "pod" }, read),
      deleteCredential(prisma, localStore(), target)
    ]);

    expect((await credentialStatus(prisma, ALICE.oid)).find((row) => row.kind === "microsoft")?.stored).toBe(false);
  });

  it("should not overwrite a connection made again since the one read", async () => {
    const read = await connected();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await putCredential(prisma, localStore(), { ...target, value: connection("reconnected"), via: "web" });

    expect(await replaceCredentialIf(prisma, localStore(), { ...target, value: connection("rotated"), via: "pod" }, read)).toEqual({
      written: false,
      reason: "changed"
    });
    expect(await deleteCredentialIf(prisma, localStore(), target, read)).toBe(false);
    expect(await readCredential(prisma, localStore(), ALICE.oid, "microsoft")).toBe(connection("reconnected"));
  });

  it("should delete a refused connection when it is still the one read", async () => {
    const read = await connected();

    expect(await deleteCredentialIf(prisma, localStore(), target, read)).toBe(true);
    expect(await readCredential(prisma, localStore(), ALICE.oid, "microsoft")).toBeUndefined();
  });
});
