import { launchChromium } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Fixtures, loadFixtures } from "../fixtures/fixtures.ts";
import { browserReach } from "../reach.ts";
import { type FakeSite, SECRETS, startFakeIdentityProvider, startFakeSite } from "../service.test-helper.ts";
import { signInToPip } from "./sign-in.ts";

/**
 * Signing in to pip through an identity provider on another origin, in a real Chromium, against a site and an identity
 * provider on this machine, which the tests allow the browser to reach.
 */

const PRIVATE = { env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" } };

let browser: Browser;
let fixtures: Fixtures;
const servers: FakeSite[] = [];

beforeAll(async () => {
  browser = await launchChromium();
  fixtures = await loadFixtures();
});

afterAll(async () => {
  await browser.close();
  await Promise.all(servers.map((server) => server.close()));
});

async function serve(options: { password?: string; form?: "modern" | "classic"; lacksRole?: boolean; noSession?: boolean } = {}) {
  const idp = await startFakeIdentityProvider(options.password, options.form);
  const site = await startFakeSite({ idp: idp.url, lacksRole: options.lacksRole ?? false, noSession: options.noSession ?? false });
  servers.push(idp, site);
  return { idp, site };
}

async function signIn(site: FakeSite, idp: FakeSite, timeoutMs?: number, lines: string[] = []) {
  return signInToPip(browser, {
    baseUrl: site.url,
    reach: browserReach(site.url, [idp.url], PRIVATE),
    email: SECRETS.idam_user,
    password: SECRETS.idam_password,
    users: fixtures.users,
    log: (line) => lines.push(line),
    ...(timeoutMs === undefined ? {} : { timeoutMs })
  });
}

function cftUsers(): string[] {
  return fixtures.users.filter((user) => user.role === "VERIFIED" && user.provenance === "CFT_IDAM").map((user) => user.id);
}

describe("signInToPip", () => {
  it("should sign the test account in once per language and share it with every verified CFT fixture user", async () => {
    // Arrange
    const { idp, site } = await serve();
    const lines: string[] = [];

    // Act
    const result = await signIn(site, idp, undefined, lines);

    // Assert
    const cft = cftUsers();
    expect(Object.keys(result.users)).toEqual(cft);
    expect(result.users[cft[0] as string]).toMatchObject({ account: "VERIFIED/CFT_IDAM", email: SECRETS.idam_user, role: "VERIFIED" });
    expect(result.users[cft[0] as string]?.cookies.en).toEqual([{ name: "session", value: "ok" }]);
    expect(result.users[cft[0] as string]?.cookies.cy).toEqual([{ name: "session", value: "ok" }]);
    expect(site.requests.filter((request) => request.startsWith("GET /cft-login"))).toEqual(["GET /cft-login?lng=en", "GET /cft-login?lng=cy"]);
    expect(site.requests).toContain("GET /account-home?lng=cy");
    expect(idp.requests.filter((request) => request === "POST /done")).toHaveLength(2);
    expect(lines).toEqual([`signed in to pip as the VERIFIED/CFT_IDAM test account for ${cft.join(", ")}`]);
  });

  it("should report every other role and provenance as having no test account", async () => {
    // Arrange
    const { idp, site } = await serve();

    // Act
    const result = await signIn(site, idp);

    // Assert
    const media = fixtures.users.find((user) => user.id === "verified-media");
    expect(result.unavailable["verified-media"]).toBe(`no VERIFIED/${media?.provenance} test account configured`);
    expect(Object.keys(result.unavailable)).toHaveLength(fixtures.users.length - Object.keys(result.users).length);
  });

  it("should fill IDAM's classic one-page form too", async () => {
    // Arrange
    const { idp, site } = await serve({ form: "classic" });

    // Act
    const result = await signIn(site, idp);

    // Assert
    expect(Object.keys(result.users)).toEqual(cftUsers());
  });

  it("should report the account as not signed in when IDAM does not take its password", async () => {
    // Arrange
    const { idp, site } = await serve({ password: "another" });

    // Act
    const result = await signIn(site, idp, 1_500);

    // Assert
    expect(result.users).toEqual({});
    expect(result.unavailable[cftUsers()[0] as string]).toMatch(/^signing in as the VERIFIED\/CFT_IDAM test account failed: .*Timeout/);
  });

  it("should not use a session its role's home page sends away", async () => {
    // Arrange
    const { idp, site } = await serve({ lacksRole: true });

    // Act
    const result = await signIn(site, idp);

    // Assert
    expect(result.unavailable[cftUsers()[0] as string]).toBe(
      "signing in as the VERIFIED/CFT_IDAM test account failed: signed in, but /account-home sent the session to /sign-in: the account may lack the VERIFIED role"
    );
  });

  it("should not use a sign-in that leaves no session", async () => {
    // Arrange
    const { idp, site } = await serve({ noSession: true });

    // Act
    const result = await signIn(site, idp);

    // Assert
    expect(result.unavailable[cftUsers()[0] as string]).toBe(
      "signing in as the VERIFIED/CFT_IDAM test account failed: signing in through CFT IDAM left no pip session"
    );
  });

  it("should not let the browser leave for an identity provider the spec does not name", async () => {
    // Arrange
    const { idp, site } = await serve();

    // Act
    const result = await signInToPip(browser, {
      baseUrl: site.url,
      reach: browserReach(site.url, [], PRIVATE),
      email: SECRETS.idam_user,
      password: SECRETS.idam_password,
      users: fixtures.users,
      log: () => undefined,
      timeoutMs: 1_500
    });

    // Assert
    expect(result.users).toEqual({});
    expect(idp.requests).toEqual([]);
  });
});
