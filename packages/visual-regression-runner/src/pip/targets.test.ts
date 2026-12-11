import { beforeAll, describe, expect, it } from "vitest";
import { type Fixtures, loadFixtures, type ParityUser, type SeedResult } from "../fixtures/fixtures.ts";
import type { PipSignIns } from "./sign-in.ts";
import { type PipSessions, pipListTargets, pipPageTargets, pipSessions, signedInTargets } from "./targets.ts";

const BASE = "https://pip.test";
const CONSENT = [{ name: "consent", value: "yes" }];
const USERS: ParityUser[] = [
  user("verified-media", "PI_AAD", "VERIFIED"),
  user("system-admin", "SSO", "SYSTEM_ADMIN"),
  user("super-admin-local", "SSO", "INTERNAL_SUPER_ADMIN_LOCAL"),
  { ...user("journey-admin", "SSO", "SYSTEM_ADMIN"), journeysOnly: true }
];
const route = (routePath: string, category: string, queryParams: string[] = [], guard: string | null = null, captureAs: string | null = null) => ({
  path: routePath,
  category,
  guard,
  captureAs,
  controller: `${routePath}-controller`,
  queryParams
});
const ROUTES = [
  route("/", "public"),
  route("/search", "public", ["locationId", "error", "page"]),
  route("/robots.txt", "public"),
  route("/civil-daily-cause-list", "list-page", ["artefactId"]),
  route("/subscription-confirmed", "journey-step"),
  route("/admin-dashboard", "signed-in", [], "isPermittedAdmin", "super-admin-local"),
  route("/user-management", "signed-in", ["email", "roles", "id"], "isPermittedSystemAdmin", "system-admin"),
  route("/manage-third-party-users/view", "signed-in", ["userId"], "isPermittedSystemAdmin", "system-admin"),
  route("/manage-third-party-subscribers/view", "signed-in", ["userId"], "isPermittedSystemAdmin", "system-admin"),
  route("/audit-log-details", "signed-in", ["id", "timestamp"], "isPermittedSystemAdmin", "system-admin"),
  route("/delete-subscription", "signed-in", ["subscription", "listType"], "isPermittedMedia", "verified-media"),
  route("/mystery", "public", ["foo"])
];
const METADATA = { contentDate: "", displayFrom: "", displayTo: "", type: "LIST", language: "ENGLISH", sensitivity: "PUBLIC", provenance: "MANUAL_UPLOAD" };
const SEED: SeedResult = {
  app: "pip",
  seededAt: "2026-10-01T00:00:00Z",
  ingestion: "pip data-management POST /publication",
  runToken: "uib0a1b2c",
  environment: "staging",
  publications: { "civil-and-family-daily-cause-list": { artefactId: "a1", locationId: 7, metadata: METADATA } },
  rejected: {},
  users: { "verified-media": "pip-user-1" },
  records: {
    "legacy-third-party": { userId: "legacy-1" },
    "manage-user-audit": { id: "audit-1", timestamp: "2026-09-30T14:05:06.123Z" },
    "location-subscription": { subscriptionId: "sub-1" }
  }
};

let real: Fixtures;
let fixtures: Fixtures;

beforeAll(async () => {
  real = await loadFixtures();
  fixtures = { ...real, users: USERS, pipRoutes: ROUTES };
});

/** Every fixture user signed in, each language with a session of its own. */
const everyoneSignedIn: PipSessions = {
  baseUrl: BASE,
  cookies: CONSENT,
  signIn: (signedIn, locale) => ({ cookies: [{ name: "session", value: `${signedIn.id}-${locale}` }] })
};

function user(id: string, provenance: ParityUser["provenance"], role: string): ParityUser {
  return { id, provenance, role, provenanceUserId: `pid-${id}`, email: `${id}@example.com`, forenames: id, surname: "User" };
}

describe("pipPageTargets", () => {
  it("should build a target for each page with its query filled from the seed, as each role its guard lets in", () => {
    // Act
    const { targets } = pipPageTargets(fixtures, SEED, everyoneSignedIn);

    // Assert
    const desktop = targets.filter((target) => !target.viewport);
    const ids = [...new Set(desktop.map((target) => target.id))];
    expect(ids).toEqual([
      "page--",
      "page--@verified-media",
      "page--search",
      "page--search@verified-media",
      "page--admin-dashboard",
      "page--admin-dashboard@system-admin",
      "page--user-management",
      "page--manage-third-party-users--view",
      "page--audit-log-details",
      "page--delete-subscription",
      "page--not-found-address"
    ]);
    const byId = (id: string) => desktop.filter((target) => target.id === id);
    expect(byId("page--")).toEqual([
      {
        id: "page--",
        url: "https://pip.test/",
        locales: ["en", "cy"],
        cookies: CONSENT,
        source: {
          app: "pip",
          kind: "page",
          route: "/",
          guard: null,
          viewAs: null,
          controller: "/-controller",
          seededAt: SEED.seededAt,
          runToken: "uib0a1b2c",
          environment: "staging"
        }
      }
    ]);
    expect(byId("page--@verified-media").map((target) => [target.locales, target.cookies])).toEqual([
      [["en"], [...CONSENT, { name: "session", value: "verified-media-en" }]],
      [["cy"], [...CONSENT, { name: "session", value: "verified-media-cy" }]]
    ]);
    expect(byId("page--search")[0]?.url).toBe("https://pip.test/search?locationId=7");
    expect(byId("page--admin-dashboard")[0]?.source.viewAs).toBe("super-admin-local");
    expect(byId("page--admin-dashboard@system-admin")[0]?.source.viewAs).toBe("system-admin");
    expect(byId("page--user-management")[0]?.url).toBe("https://pip.test/user-management?id=pip-user-1");
    expect(byId("page--manage-third-party-users--view")[0]?.url).toBe("https://pip.test/manage-third-party-users/view?userId=legacy-1");
    expect(byId("page--audit-log-details")[0]?.url).toBe(
      `https://pip.test/audit-log-details?${new URLSearchParams({ id: "audit-1", timestamp: "30/09/2026 14:05:06" })}`
    );
    expect(byId("page--delete-subscription")[0]?.url).toBe(
      "https://pip.test/delete-subscription?subscription=sub-1&listType=CIVIL_AND_FAMILY_DAILY_CAUSE_LIST"
    );
    expect(byId("page--not-found-address")[0]).toMatchObject({
      url: "https://pip.test/ui-baseline-page-that-does-not-exist",
      source: { expectedStatus: 404, viewAs: null }
    });
    expect(new Set(targets.filter((target) => target.viewport === "mobile").map((target) => target.id)).size).toBe(8);
  });

  it("should report a page as pending when its data was not seeded or has no value rule", () => {
    // Act
    const { skipped } = pipPageTargets(fixtures, SEED, everyoneSignedIn);

    // Assert
    expect(skipped).toEqual([
      'pending /manage-third-party-subscribers/view: records.json "third-party-subscriber" was not seeded',
      'pending /mystery: no value rule for query parameter "foo"'
    ]);
  });

  it("should report pages as pending when the records, users or reference publication were not seeded", () => {
    // Arrange
    const seed: SeedResult = { ...SEED, publications: {}, records: undefined, users: undefined } as unknown as SeedResult;

    // Act
    const { skipped } = pipPageTargets(fixtures, seed, everyoneSignedIn);

    // Assert
    expect(skipped).toEqual(
      expect.arrayContaining([
        "pending /search: civil-and-family-daily-cause-list was not seeded",
        "pending /user-management: the seed has no pip id for verified-media",
        'pending /manage-third-party-users/view: records.json "legacy-third-party" was not seeded',
        'pending /audit-log-details: records.json "manage-user-audit" was not seeded',
        'pending /delete-subscription: records.json "location-subscription" was not seeded'
      ])
    );
  });

  it("should leave out a page as a user with no session, saying why", () => {
    // Arrange
    const signIns: PipSignIns = {
      users: {
        "verified-media": {
          account: "VERIFIED/CFT_IDAM",
          email: "t@example.com",
          role: "VERIFIED",
          cookies: { en: [{ name: "s", value: "en" }], cy: [{ name: "s", value: "cy" }] }
        }
      },
      unavailable: { "system-admin": "no SYSTEM_ADMIN/SSO test account configured" }
    };

    // Act
    const { targets, skipped } = pipPageTargets(fixtures, SEED, pipSessions(BASE, CONSENT, signIns));

    // Assert
    expect(targets.some((target) => target.id === "page--user-management")).toBe(false);
    expect(targets.filter((target) => target.id === "page--delete-subscription" && !target.viewport)).toHaveLength(2);
    expect(skipped).toContain("not captured page--user-management: no SYSTEM_ADMIN/SSO test account configured");
    expect(skipped).toContain("not captured page--admin-dashboard: super-admin-local was not signed in to pip");
  });

  it("should stop when a fixture user it needs is missing", () => {
    // Arrange
    const missing = { ...fixtures, users: USERS.filter((candidate) => candidate.id !== "verified-media") };

    // Act
    const build = () => pipPageTargets(missing, SEED, everyoneSignedIn);

    // Assert
    expect(build).toThrow("missing verified-media");
  });
});

describe("pipListTargets", () => {
  it("should capture each seeded list at its pip address, a flat file on its court's summary, and again signed in", () => {
    // Arrange
    const flat = real.manifest.publications.find((publication) => publication.format === "flat-file" && !publication.viewAs);
    const json = real.manifest.publications.find((publication) => publication.format === "json" && !publication.viewAs);
    const seed: SeedResult = {
      ...SEED,
      publications: {
        [flat?.id as string]: { artefactId: "f1", locationId: 10_300_009, metadata: METADATA },
        [json?.id as string]: { artefactId: "j1", locationId: 10_300_001, metadata: METADATA }
      }
    };

    // Act
    const { targets, skipped } = pipListTargets(real, seed, everyoneSignedIn, "pip@abc");

    // Assert
    const main = targets.filter((target) => !target.viewport && !target.id.includes("@"));
    expect(main.map((target) => target.url)).toEqual([
      ...real.manifest.publications
        .filter((publication) => publication.id === flat?.id || publication.id === json?.id)
        .map((publication) =>
          publication.format === "flat-file"
            ? "https://pip.test/summary-of-publications?locationId=10300009"
            : `https://pip.test${json?.paths.pip}?artefactId=j1`
        )
    ]);
    expect(main[0]?.source).toMatchObject({ app: "pip", commit: "pip@abc", runToken: "uib0a1b2c", environment: "staging", viewAs: null });
    expect(targets.filter((target) => target.id === `${json?.id}@verified-media`).map((target) => target.locales)).toEqual([["en"], ["cy"]]);
    expect(targets.filter((target) => target.viewport === "mobile")).toHaveLength(2);
    expect(skipped).toEqual([]);
  });

  it("should capture a list that is for a user as that user, and report it when that user has no session", () => {
    // Arrange
    const forUser = real.manifest.publications.find((publication) => publication.viewAs);
    const seed: SeedResult = { ...SEED, publications: { [forUser?.id as string]: { artefactId: "u1", locationId: 1, metadata: METADATA } } };
    const nobody = pipSessions(BASE, CONSENT, { users: {}, unavailable: {} });

    // Act
    const signedIn = pipListTargets(real, seed, everyoneSignedIn, "c");
    const signedOut = pipListTargets(real, seed, nobody, "c");

    // Assert
    expect(signedIn.targets.filter((target) => target.id === forUser?.id).every((target) => target.source.viewAs === forUser?.viewAs)).toBe(true);
    expect(signedIn.targets.filter((target) => target.id === forUser?.id && !target.viewport)).toHaveLength(2);
    expect(signedOut.targets).toEqual([]);
    expect(signedOut.skipped).toEqual([`${forUser?.id} (${forUser?.viewAs} was not signed in to pip)`]);
  });
});

describe("signedInTargets", () => {
  it("should keep only the languages a user has a session in", () => {
    // Arrange
    const sessions = pipSessions(BASE, CONSENT, {
      users: { "verified-media": { account: "VERIFIED/CFT_IDAM", email: "t@example.com", role: "VERIFIED", cookies: { en: [{ name: "s", value: "en" }] } } },
      unavailable: {}
    });

    // Act
    const result = signedInTargets(sessions, { locales: ["en", "cy"] }, USERS[0] as ParityUser);

    // Assert
    expect(result).toEqual({ targets: [{ locales: ["en"], cookies: [{ name: "s", value: "en" }] }] });
  });
});
