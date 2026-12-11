import { describe, expect, it } from "vitest";
import { API, entraTokens, fakeApis, json, on, SECRETS, specFor } from "../service.test-helper.ts";
import { DEFAULT_REQUESTER_ID, pipApi, pipApiFor, pipCommits } from "./api.ts";

const URLS = { data: API.pipData, account: API.pipAccount };
const TOKENS = { data: "data-token", account: "account-token" };

describe("pipApiFor", () => {
  it("should take a client-credentials token for each API from pip's tenant and send each with its own", async () => {
    // Arrange
    const apis = fakeApis(
      entraTokens,
      on("GET", API.pipData, "/locations", () => json([])),
      on("GET", API.pipAccount, "/application", () => json([]))
    );

    // Act
    const api = await pipApiFor(specFor(), apis.fetch);
    await api.json("data", "/locations");
    await api.json("account", "/application");

    // Assert
    const [data, account, ...calls] = apis.sent;
    expect(data?.url.pathname).toBe(`/${SECRETS.pip_tenant}/oauth2/v2.0/token`);
    expect(new URLSearchParams(data?.body as string).get("scope")).toBe(`${SECRETS.pip_data_management_scope}/.default`);
    expect(new URLSearchParams(account?.body as string).get("client_id")).toBe(SECRETS.pip_account_management_client_id);
    expect(calls.map((call) => call.headers.get("authorization"))).toEqual([
      `Bearer token-${SECRETS.pip_data_management_client_id}`,
      `Bearer token-${SECRETS.pip_account_management_client_id}`
    ]);
  });

  it("should fail naming the API when Entra ID refuses a token, without echoing its answer", async () => {
    // Arrange
    const apis = fakeApis(() => new Response(`bad secret ${SECRETS.pip_data_management_client_secret}`, { status: 401 }));

    // Act
    const work = pipApiFor(specFor(), apis.fetch);

    // Assert
    await expect(work).rejects.toThrow("Entra ID refused a token for pip data-management: 401");
  });
});

describe("pipApi", () => {
  it("should send the requester and the token, and JSON-encode an object body", async () => {
    // Arrange
    const apis = fakeApis(on("POST", API.pipAccount, "/subscription", () => json({ id: "s1" })));
    const api = pipApi({ ...URLS, account: `${API.pipAccount}/` }, TOKENS, apis.fetch);

    // Act
    const answer = await api.json("account", "/subscription", { method: "POST", body: { a: 1 } });

    // Assert
    expect(answer).toEqual({ id: "s1" });
    const [sent] = apis.sent;
    expect(sent?.headers.get("x-requester-id")).toBe(DEFAULT_REQUESTER_ID);
    expect(sent?.headers.get("authorization")).toBe("Bearer account-token");
    expect(sent?.headers.get("content-type")).toBe("application/json");
    expect(sent?.body).toBe('{"a":1}');
  });

  it("should send a form as it is, and no requester when asked for none", async () => {
    // Arrange
    const apis = fakeApis(on("POST", API.pipData, "/upload", () => new Response("created")));
    const api = pipApi(URLS, TOKENS, apis.fetch);
    const form = new FormData();
    form.append("a", "b");

    // Act
    const answer = await api.json("data", "/upload", { method: "POST", body: form, requester: false });

    // Assert
    expect(answer).toBe("created");
    expect(apis.sent[0]?.headers.get("x-requester-id")).toBeNull();
    expect(apis.sent[0]?.body).toBeInstanceOf(FormData);
  });

  it("should make requests as another user once asked to", async () => {
    // Arrange
    const apis = fakeApis(on("GET", API.pipData, "/locations", () => json([])));

    // Act
    const other = pipApi(URLS, TOKENS, apis.fetch).asRequester("admin-1");
    await other.request("data", "/locations");

    // Assert
    expect(other.requesterId).toBe("admin-1");
    expect(apis.sent[0]?.headers.get("x-requester-id")).toBe("admin-1");
  });

  it("should throw with pip's answer when a request fails or reports errored accounts", async () => {
    // Arrange
    const apis = fakeApis(
      on("GET", API.pipData, "/missing", () => new Response("no such thing", { status: 404 })),
      on("POST", API.pipAccount, "/account/add/pi", () => json({ ERRORED_ACCOUNTS: [{ email: "x" }] }, 201))
    );
    const api = pipApi(URLS, TOKENS, apis.fetch);

    // Act
    const missing = api.json("data", "/missing");
    const errored = api.json("account", "/account/add/pi", { method: "POST", body: "[]" });

    // Assert
    await expect(missing).rejects.toThrow("pip GET /missing failed: 404 no such thing");
    await expect(errored).rejects.toThrow("pip POST /account/add/pi failed: 201");
  });
});

describe("pipCommits", () => {
  it("should name the commit each API was built from, cut to eight characters", async () => {
    // Arrange
    const apis = fakeApis(
      on("GET", API.pipData, "/info", () => json({ build: { commit: "0123456789abcdef" } })),
      on("GET", API.pipAccount, "/info", () => json({ build: { commit: "fedcba9876543210" } }))
    );

    // Act
    const commits = await pipCommits(specFor(), apis.fetch);

    // Assert
    expect(commits).toBe("pip-frontend@staging+pip-data-management@01234567+pip-account-management@fedcba98");
  });

  it("should say unknown for an API that does not say or cannot be reached", async () => {
    // Arrange
    const apis = fakeApis(
      on("GET", API.pipData, "/info", () => json({})),
      on("GET", API.pipAccount, "/info", () => Promise.reject(new Error("down")))
    );

    // Act
    const commits = await pipCommits(specFor(), apis.fetch);

    // Assert
    expect(commits).toBe("pip-frontend@staging+pip-data-management@unknown+pip-account-management@unknown");
  });
});
