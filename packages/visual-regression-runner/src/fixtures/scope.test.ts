import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Fixtures, PublicationFixture, RouteEntry } from "./fixtures.ts";
import { inCath, isConfident, mentionsPublication, mentionsRoute, pageId, selectScope } from "./scope.ts";

const publication = (overrides: Partial<PublicationFixture> = {}) =>
  ({
    id: "civil-daily",
    listType: "CIVIL_DAILY_CAUSE_LIST",
    cathListType: null,
    format: "json",
    paths: { pip: "/civil", cath: "/civil" },
    ...overrides
  }) as PublicationFixture;

const route = (overrides: Partial<RouteEntry> = {}): RouteEntry => ({
  pip: "/summary-of-publications",
  cath: "/summary-of-publications",
  match: "renamed",
  reviewed: false,
  pipRole: null,
  ...overrides
});

const mentions = (listTypes: string[], routes: string[]) => ({ listTypes: new Set(listTypes), routes: new Set(routes) });

describe("mentionsPublication", () => {
  it("should match on pip's list type name when mentioned", () => {
    expect(mentionsPublication(mentions(["CIVIL_DAILY_CAUSE_LIST"], []), publication())).toBe(true);
  });

  it("should match on CaTH's list type name when it differs from pip's", () => {
    // Arrange
    const named = mentions(["CATH_CIVIL_LIST"], []);

    // Act and assert
    expect(mentionsPublication(named, publication({ cathListType: "CATH_CIVIL_LIST" }))).toBe(true);
    expect(mentionsPublication(named, publication())).toBe(false);
  });
});

describe("mentionsRoute", () => {
  it("should match on the pip route or the CaTH route when either is mentioned", () => {
    // Arrange
    const entry = route({ pip: "/pip-page", cath: "/cath-page" });

    // Act and assert
    expect(mentionsRoute(mentions([], ["/pip-page"]), entry)).toBe(true);
    expect(mentionsRoute(mentions([], ["/cath-page"]), entry)).toBe(true);
  });

  it("should not match when the route has no CaTH page and pip's is not mentioned", () => {
    expect(mentionsRoute(mentions([], ["/other"]), route({ pip: "/pip-page", cath: null }))).toBe(false);
  });
});

describe("pageId, isConfident and inCath", () => {
  it("should turn each slash of the pip path into a double dash", () => {
    expect(pageId("/admin/manage-users")).toBe("page--admin--manage-users");
  });

  it("should be confident when reviewed, same-path or high confidence, and not for an unreviewed suggestion", () => {
    expect(isConfident(route({ reviewed: true }))).toBe(true);
    expect(isConfident(route({ match: "same-path" }))).toBe(true);
    expect(isConfident(route({ confidence: "high" }))).toBe(true);
    expect(isConfident(route({ confidence: "low" }))).toBe(false);
  });

  it("should have a list in CaTH when it has a page there, or is a flat file CaTH has a list type for", () => {
    expect(inCath(publication())).toBe(true);
    expect(inCath(publication({ paths: { pip: "/x", cath: null } }))).toBe(false);
    expect(inCath(publication({ format: "flat-file", paths: { pip: "/x", cath: null }, cathListType: "SJP" }))).toBe(true);
    expect(inCath(publication({ format: "flat-file", paths: { pip: "/x", cath: null } }))).toBe(false);
  });
});

describe("selectScope", () => {
  let baseline: string;
  const fixtures = {
    manifest: {
      displayWindowDays: { before: 1, after: 30 },
      publications: [
        publication(),
        publication({ id: "sjp", listType: "SJP_PUBLIC_LIST", cathListType: "SJP_LIST" }),
        publication({ id: "pip-only", listType: "PIP_ONLY", paths: { pip: "/pip-only", cath: null } })
      ]
    },
    routeMap: [
      route({ pip: "/search", cath: "/search", match: "same-path", pipRole: null }),
      route({ pip: "/account-home", cath: "/account-home", reviewed: true, pipRole: "verified-media", cathParams: { id: "publication:sjp" } }),
      route({ pip: "/unmapped", cath: null }),
      route({ pip: "/guess", cath: "/maybe" }),
      route({ pip: "/not-recorded", cath: "/not-recorded", match: "same-path" })
    ]
  } as unknown as Fixtures;

  beforeAll(async () => {
    baseline = await mkdtemp(path.join(tmpdir(), "scope-"));
    for (const id of ["page--search", "page--account-home"]) {
      await mkdir(path.join(baseline, "pages", id, "en/default"), { recursive: true });
      await writeFile(path.join(baseline, "pages", id, "en/default/provenance.json"), "{}");
    }
  });

  it("should take every list CaTH has and every confident mapped page the baseline has, saying why the rest are left out", () => {
    // Act
    const scope = selectScope(fixtures, { scope: "all", scope_value: null }, baseline);

    // Assert
    expect(scope.everything).toBe(true);
    expect(scope.publications.map((p) => p.id)).toEqual(["civil-daily", "sjp"]);
    expect(scope.routes).toEqual([
      { id: "page--search", pip: "/search", cath: "/search", viewAs: null, cathParams: undefined },
      { id: "page--account-home", pip: "/account-home", cath: "/account-home", viewAs: "verified-media", cathParams: { id: "publication:sjp" } }
    ]);
    expect(scope.skipped).toEqual([
      "PIP_ONLY: CaTH has no page for it",
      "/unmapped: no CaTH page mapped",
      "/guess: route-map suggestion (/maybe) not reviewed yet",
      "/not-recorded: not in the pip baseline"
    ]);
  });

  it("should take one list type by its CaTH name and no pages when the scope is a list type", () => {
    // Act
    const scope = selectScope(fixtures, { scope: "list-type", scope_value: "SJP_LIST" }, baseline);

    // Assert
    expect(scope.everything).toBe(false);
    expect(scope.publications.map((p) => p.id)).toEqual(["sjp"]);
    expect(scope.routes).toEqual([]);
    expect(scope.mentionedRoutes.size).toBe(0);
  });

  it("should take one page by its route and no lists when the scope is a route", () => {
    // Act
    const scope = selectScope(fixtures, { scope: "route", scope_value: "/search" }, baseline);

    // Assert
    expect(scope.publications).toEqual([]);
    expect(scope.routes.map((r) => r.id)).toEqual(["page--search"]);
    expect([...scope.mentionedRoutes]).toEqual(["/search"]);
    expect(scope.skipped).toEqual([]);
  });

  it("should name a route the scope gives even when no page has it, for the downloads and not-found page", () => {
    // Act
    const scope = selectScope(fixtures, { scope: "route", scope_value: null }, baseline);

    // Assert
    expect(scope.routes).toEqual([]);
    expect([...scope.mentionedRoutes]).toEqual([""]);
  });
});
