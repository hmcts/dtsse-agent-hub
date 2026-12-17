import { beforeAll, describe, expect, it } from "vitest";
import { type Fixtures, loadFixtures, type SeedResult } from "../fixtures/fixtures.ts";
import type { ScopeRoute } from "../fixtures/scope.ts";
import { cathIdsFor, cathUrlFor, expectedCathTarget } from "./ids.ts";
import type { SignInResult } from "./sign-in.ts";

const METADATA = { contentDate: "", displayFrom: "", displayTo: "", type: "", language: "", sensitivity: "", provenance: "" };

function seed(app: string, overrides: Partial<SeedResult>): SeedResult {
  return { app, seededAt: "2026-01-01T00:00:00.000Z", ingestion: "", publications: {}, rejected: {}, ...overrides };
}

const PIP = seed("pip", {
  locations: { "9": 10_000_009 },
  publications: { "sjp-press-list": { artefactId: "pip-art", locationId: 10_000_009, metadata: METADATA } },
  records: { "pending-application": { applicantId: "pip-applicant" }, "location-subscription": { subscriptionId: "pip-sub" } },
  users: { "verified-media": "pip-user", "system-admin": "pip-admin" }
});
const CATH = seed("cath", {
  locations: { "9": 90_009 },
  publications: { "sjp-press-list": { artefactId: "cath-art", locationId: 90_009, metadata: METADATA } }
});
const SIGNED_IN: SignInResult = {
  users: { "verified-media": { userId: "cath-user", role: "VERIFIED", cookies: {} } },
  unavailable: {},
  records: { "pending-application": { applicantId: "cath-applicant" } },
  listTypes: { SJP_PRESS_LIST: "7" }
};

let fixtures: Fixtures;

beforeAll(async () => {
  fixtures = await loadFixtures();
});

describe("cathIdsFor", () => {
  it("should pair pip's ids with CaTH's through the fixture each came from", () => {
    // Act
    const ids = cathIdsFor(PIP, CATH, SIGNED_IN);

    // Assert
    expect(Object.fromEntries(ids.ids)).toEqual({ "10000009": "90009", "pip-art": "cath-art", "pip-applicant": "cath-applicant", "pip-user": "cath-user" });
    expect(Object.fromEntries(ids.publications)).toEqual({ "sjp-press-list": "cath-art" });
    expect(Object.fromEntries(ids.listTypes)).toEqual({ SJP_PRESS_LIST: "7" });
  });

  it("should take a fixture court to itself on a side that seeded none, and pair nothing else, when nothing was seeded", () => {
    // Act
    const local = cathIdsFor(seed("pip", { locations: { "9": 10_000_009 } }), null, null);
    const none = cathIdsFor(null, null, null);

    // Assert
    expect(Object.fromEntries(local.ids)).toEqual({ "10000009": "9" });
    expect(none.ids.size + none.publications.size + none.listTypes.size).toBe(0);
  });
});

describe("cathUrlFor", () => {
  const ids = () => cathIdsFor(PIP, CATH, SIGNED_IN);
  const route = (cath: string, cathParams?: Record<string, string>): ScopeRoute => ({
    id: "page",
    pip: "/pip",
    cath,
    viewAs: null,
    ...(cathParams ? { cathParams } : {})
  });

  it("should swap each id in pip's query for CaTH's, keeping other values", () => {
    // Act
    const url = cathUrlFor(route("/summary-of-publications"), new URL("https://pip.test/pip?locationId=10000009&lng=cy"), ids());

    // Assert
    expect(url).toEqual({ path: "/summary-of-publications?locationId=90009&lng=cy" });
  });

  it("should fill path segments and renamed parameters from the route's cathParams", () => {
    // Act
    const segment = cathUrlFor(
      route("/media-applications/[id]/approve", { id: "applicantId" }),
      new URL("https://pip.test/pip?applicantId=pip-applicant"),
      ids()
    );
    const renamed = cathUrlFor(
      route("/sjp-press-list/list-download-disclaimer", { artefactId: "publication:sjp-press-list" }),
      new URL("https://pip.test/pip"),
      ids()
    );
    const listType = cathUrlFor(route("/lists/[listTypeId]", { listTypeId: "listType" }), new URL("https://pip.test/pip?listType=SJP_PRESS_LIST"), ids());

    // Assert
    expect(segment).toEqual({ path: "/media-applications/cath-applicant/approve" });
    expect(renamed).toEqual({ path: "/sjp-press-list/list-download-disclaimer?artefactId=cath-art" });
    expect(listType).toEqual({ path: "/lists/7" });
  });

  it("should say why when it has no CaTH value for a parameter, or the route needs one it was not given", () => {
    // Act
    const missingValue = cathUrlFor(route("/x/[id]", { id: "applicantId" }), new URL("https://pip.test/pip?applicantId=unknown"), ids());
    const missingParam = cathUrlFor(route("/x/[id]", { id: "applicantId" }), new URL("https://pip.test/pip"), ids());
    const missingPublication = cathUrlFor(route("/x", { artefactId: "publication:nothing" }), new URL("https://pip.test/pip"), ids());
    const unfilled = cathUrlFor(route("/x/[id]"), new URL("https://pip.test/pip"), ids());

    // Assert
    expect(missingValue).toEqual({ unmapped: "no CaTH value for id (from applicantId = unknown)" });
    expect(missingParam).toEqual({ unmapped: "no CaTH value for id (from applicantId)" });
    expect(missingPublication).toEqual({ unmapped: "no CaTH value for artefactId (from publication:nothing)" });
    expect(unfilled).toEqual({ unmapped: "CaTH route /x/[id] needs [id]: add it to the route's cathParams in routes/route-map.json" });
  });
});

describe("expectedCathTarget", () => {
  const pages = { source: new URL("https://pip.test/account-home"), target: new URL("https://cath.test/account-home") };
  const target = () => expectedCathTarget(fixtures, cathIdsFor(PIP, CATH, SIGNED_IN));

  it("should keep a link to another site, and take the page itself to the CaTH page compared with it", () => {
    expect(target()(new URL("https://gov.uk/help?x=1"), pages)).toBe("https://gov.uk/help");
    expect(target()(new URL("https://pip.test/account-home?lng=cy"), pages)).toBe("/account-home");
  });

  it("should take a list's page to CaTH's page for the list, and a reviewed pip page to its CaTH route", () => {
    // Arrange
    const list = fixtures.manifest.publications.find((p) => p.paths.cath && p.paths.pip !== p.paths.cath) ?? fixtures.manifest.publications[0];
    const noCath = fixtures.manifest.publications.find((p) => !p.paths.cath && p.format !== "flat-file");
    const plain = fixtures.routeMap.find(
      (entry) => entry.cath && !entry.cath.includes("[") && entry.reviewed && !fixtures.manifest.publications.some((p) => p.paths.pip === entry.pip)
    );

    // Act
    const answers = [list, noCath].map((p) => target()(new URL(`https://pip.test${p?.paths.pip}`), pages));

    // Assert
    expect(answers).toEqual([list?.paths.cath, undefined]);
    expect(target()(new URL(`https://pip.test${plain?.pip}`), pages)).toBe(plain?.cath);
  });

  it("should map a reviewed route with path segments, and tell nothing of a route it cannot map or that is not confident", () => {
    // Arrange
    const approval = new URL("https://pip.test/media-account-approval?applicantId=pip-applicant");
    const unknownApplicant = new URL("https://pip.test/media-account-approval?applicantId=nobody");
    const unconfident = fixtures.routeMap.find((entry) => entry.cath && !entry.reviewed && entry.match !== "same-path" && entry.confidence !== "high");

    // Act
    const answers = [approval, unknownApplicant, new URL("https://pip.test/not-a-route")].map((url) => target()(url, pages));

    // Assert
    expect(answers).toEqual(["/media-applications/cath-applicant/approve", undefined, undefined]);
    expect(unconfident).toBeDefined();
    expect(target()(new URL(`https://pip.test${unconfident?.pip}`), pages)).toBeUndefined();
  });
});
