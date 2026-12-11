import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { launchChromium } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Fixtures, loadFixtures, type ParityUser } from "../fixtures/fixtures.ts";
import { browserReach } from "../reach.ts";
import { API, type FakeSite, fakeApis, json, on, SECRETS, startFakeIdentityProvider, startFakeSite } from "../service.test-helper.ts";
import { type CathSignInOptions, signInToCath } from "./sign-in.ts";

/**
 * Signing in to CaTH against a real Chromium: a service on this machine that sends the browser to an identity
 * provider on another port and back, as CaTH AAT does through CFT IDAM. Both are on private addresses, which the
 * tests allow.
 */

const PRIVATE = { env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" } };
const ACCOUNT = { userId: "cath-user", email: SECRETS.idam_user, role: "VERIFIED", userProvenance: "CFT_IDAM" };

let browser: Browser;
let site: FakeSite;
let idp: FakeSite;
let fixtures: Fixtures;

beforeAll(async () => {
  browser = await launchChromium();
  idp = await startFakeIdentityProvider();
  site = await startFakeSite({ idp: idp.url });
  fixtures = await loadFixtures();
});

afterAll(async () => {
  await browser.close();
  await site.close();
  await idp.close();
});

function options(overrides: Partial<CathSignInOptions> = {}): CathSignInOptions & { lines: string[] } {
  const lines: string[] = [];
  const users = fixtures.users.filter((user) => !user.journeysOnly);
  return {
    baseUrl: site.url,
    apiUrl: API.cath,
    reach: browserReach(site.url, [idp.url], PRIVATE),
    email: SECRETS.idam_user,
    password: SECRETS.idam_password,
    users,
    send: fakeApis(on("GET", API.cath, "/test-support/users", () => json(ACCOUNT))).fetch,
    log: (line) => lines.push(line),
    timeoutMs: 5_000,
    lines,
    ...overrides
  };
}

describe("signInToCath", () => {
  it("should sign in once per language through the identity provider and share the account among the role's users", async () => {
    // Arrange
    const { timeoutMs: _, ...signingIn } = options();
    const verified = signingIn.users.filter((user) => user.role === "VERIFIED").map((user) => user.id);

    // Act
    const result = await signInToCath(browser, signingIn);

    // Assert
    expect(Object.keys(result.users).toSorted()).toEqual(verified.toSorted());
    const first = result.users[verified[0] as string];
    expect(first?.userId).toBe("cath-user");
    expect(first?.cookies.en).toEqual([{ name: "session", value: "ok" }]);
    expect(first?.cookies.cy).toEqual([{ name: "session", value: "ok" }]);
    expect(result.cathUsers[verified[0] as string]).toEqual({ userId: "cath-user", email: SECRETS.idam_user, role: "VERIFIED", provenance: "CFT_IDAM" });
    expect(site.requests.filter((request) => request.startsWith("GET /cft-login"))).toEqual(["GET /cft-login?lng=en", "GET /cft-login?lng=cy"]);
    expect(signingIn.lines).toEqual([`signed in to CaTH as the VERIFIED test account for ${verified.join(", ")}`]);
  });

  it("should report users whose role has no test account, as admins have none", async () => {
    // Act
    const result = await signInToCath(browser, options());

    // Assert
    expect(result.unavailable["system-admin"]).toBe("no SYSTEM_ADMIN test account configured");
    expect(result.unavailable["super-admin-ctsc"]).toBe("no INTERNAL_ADMIN_CTSC test account configured");
  });

  it("should fail for a fixture user with no CaTH role", async () => {
    // Arrange
    const stranger: ParityUser = { ...(fixtures.users[0] as ParityUser), id: "stranger", role: "ALIEN" };

    // Act
    const work = signInToCath(browser, options({ users: [stranger] }));

    // Assert
    await expect(work).rejects.toThrow("missing CaTH role for stranger (ALIEN)");
  });

  it("should report a role as not compared, and go on, when signing in fails", async () => {
    // Arrange
    const signingIn = options({ password: "wrong", timeoutMs: 1_500 });

    // Act
    const result = await signInToCath(browser, signingIn);

    // Assert
    expect(result.users).toEqual({});
    expect(result.unavailable["verified-media"]).toMatch(/^signing in as the VERIFIED test account failed: /);
  });

  it("should report a role as not compared when CaTH has no user for the account after signing in", async () => {
    // Arrange
    const signingIn = options({ send: fakeApis().fetch });

    // Act
    const result = await signInToCath(browser, signingIn);

    // Assert
    expect(result.users).toEqual({});
    expect(result.unavailable["verified-media"]).toBe(
      "signing in as the VERIFIED test account failed: CaTH has no user for the test account after it signed in: 404"
    );
  });

  it("should report a role as not compared when signing in leaves no session cookie", async () => {
    // Arrange
    const server = createServer((request, response) => {
      const back = encodeURIComponent(`http://localhost:${(server.address() as AddressInfo).port}/`);
      response.writeHead(
        request.url?.startsWith("/cft-login") ? 302 : 200,
        request.url?.startsWith("/cft-login") ? { location: `${idp.url}/login?return=${back}` } : { "content-type": "text/html" }
      );
      response.end("<!doctype html><title>Home</title>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://localhost:${(server.address() as AddressInfo).port}`;

    // Act
    const result = await signInToCath(browser, options({ baseUrl: url, reach: browserReach(url, [idp.url], PRIVATE) }));
    await new Promise((resolve) => server.close(resolve));

    // Assert
    expect(result.unavailable["verified-media"]).toBe("signing in as the VERIFIED test account failed: signing in through CFT IDAM left no CaTH session");
  });
});
