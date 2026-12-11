import { launchChromium } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiOrigins, browserReach, clientCredentialsToken, confinedFetch, confinedPage, LOGIN_ORIGIN } from "./reach.ts";
import { type FakeSite, fakeApis, json, on, specFor, startFakeIdentityProvider, startFakeSite } from "./service.test-helper.ts";

const PRIVATE = { env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" } };

describe("apiOrigins", () => {
  it("should be the spec's three endpoints and Entra ID, as origins", () => {
    // Arrange
    const spec = specFor({
      endpoints: {
        cath_api: "https://cath-api.test/api/",
        pip_data_management: "https://pip-data.test",
        pip_account_management: "https://pip-account.test:8443/x"
      }
    });

    // Act
    const origins = apiOrigins(spec);

    // Assert
    expect(origins).toEqual(["https://cath-api.test", "https://pip-data.test", "https://pip-account.test:8443", LOGIN_ORIGIN]);
  });
});

describe("confinedFetch", () => {
  it("should send to an origin it was given, however the address is given", async () => {
    // Arrange
    const apis = fakeApis(on("GET", "https://cath-api.test", "/ok", () => json({ ok: true })));
    const send = confinedFetch(["https://cath-api.test"], apis.fetch);

    // Act
    const answers = await Promise.all([
      send("https://cath-api.test/ok"),
      send(new URL("https://cath-api.test/ok")),
      send(new Request("https://cath-api.test/ok"))
    ]);

    // Assert
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(apis.sent).toHaveLength(3);
  });

  it("should refuse any other origin before anything is sent", async () => {
    // Arrange
    const apis = fakeApis();
    const send = confinedFetch(["https://cath-api.test"], apis.fetch);

    // Act
    const other = send("https://elsewhere.test/secrets");
    const notHttp = send("file:///etc/passwd");

    // Assert
    await expect(other).rejects.toThrow("the run may not call https://elsewhere.test");
    await expect(notHttp).rejects.toThrow("the run may not call that address");
    expect(apis.sent).toEqual([]);
  });
});

describe("clientCredentialsToken", () => {
  const client = { tenant: "tenant id", clientId: "client", clientSecret: "shh", scope: "api://pip" };

  it("should ask Entra ID for a client-credentials token for the scope's default", async () => {
    // Arrange
    const apis = fakeApis(on("POST", LOGIN_ORIGIN, "/tenant%20id/oauth2/v2.0/token", () => json({ access_token: "t1" })));

    // Act
    const token = await clientCredentialsToken(apis.fetch, client, "pip");

    // Assert
    expect(token).toBe("t1");
    expect(Object.fromEntries(new URLSearchParams(apis.sent[0]?.body as string))).toEqual({
      client_id: "client",
      client_secret: "shh",
      scope: "api://pip/.default",
      grant_type: "client_credentials"
    });
  });

  it("should report only the status when Entra ID refuses, as its answer can echo the request", async () => {
    // Arrange
    const apis = fakeApis(on("POST", LOGIN_ORIGIN, /token$/, () => json({ error: "bad secret shh" }, 401)));

    // Act
    const work = clientCredentialsToken(apis.fetch, client, "pip data-management");

    // Assert
    await expect(work).rejects.toThrow(new Error("Entra ID refused a token for pip data-management: 401"));
  });
});

describe("browserReach and confinedPage", () => {
  let browser: Browser;
  let idp: FakeSite;
  let site: FakeSite;

  beforeAll(async () => {
    browser = await launchChromium();
    idp = await startFakeIdentityProvider();
    site = await startFakeSite({ idp: idp.url });
  });

  afterAll(async () => {
    await browser.close();
    await site.close();
    await idp.close();
  });

  it("should refuse a service address that is not http or https", () => {
    expect(() => browserReach("ftp://pip.test", [])).toThrow("a service's address is not an http or https URL");
    expect(() => browserReach("https://pip.test", ["not a url"])).toThrow("a service's address is not an http or https URL");
  });

  it("should reach the service and the sign-in origins it was given, and nothing else", async () => {
    // Arrange
    const withIdp = await confinedPage(browser, browserReach(site.url, [idp.url], PRIVATE));
    const alone = await confinedPage(browser, browserReach(site.url, [], PRIVATE));

    try {
      // Act
      const home = await withIdp.page.goto(site.url);
      const login = await withIdp.page.goto(`${idp.url}/login`);
      const refused = alone.page.goto(`${idp.url}/login`);

      // Assert
      expect(home?.status()).toBe(200);
      expect(login?.status()).toBe(200);
      await expect(refused).rejects.toThrow();
    } finally {
      await withIdp.context.close();
      await alone.context.close();
    }
  });

  it("should refuse a private address unless private addresses are allowed", async () => {
    // Arrange
    const { context, page } = await confinedPage(browser, browserReach(site.url, [], { env: {} }));

    try {
      // Act
      const work = page.goto(site.url);

      // Assert
      await expect(work).rejects.toThrow();
    } finally {
      await context.close();
    }
  });
});
