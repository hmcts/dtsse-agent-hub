import type { CompareSummary, Finding, PairResult } from "@hmcts-cft/ui-baseline/src/index.ts";
import { describe, expect, it } from "vitest";
import type { PublicationFixture, RouteEntry } from "../fixtures/fixtures.ts";
import { fixTargets, pageLabel, SHARED_TARGET, slug } from "./targets.ts";

const CATALOGUE = {
  manifest: {
    publications: [
      publication("civil-daily", "CIVIL_DAILY_CAUSE_LIST", "CIVIL_DAILY_CAUSE_LIST", { pip: "/civil", cath: "/civil-daily-cause-list" }),
      publication("crown-daily", "CROWN_DAILY_LIST", null, { pip: "/crown", cath: null }),
      publication("sjp-press", "SJP_PRESS_LIST", "SJP_PRESS_REGISTER", { pip: "/sjp", cath: "/sjp-press" })
    ]
  },
  routeMap: [route("/search", "/search"), route("/summary-of-publications", "/summary-of-publications")]
} as Parameters<typeof fixTargets>[1];

describe("fixTargets", () => {
  it("should put a finding seen on one list type's pages under that list type, with every page it is on", () => {
    // Arrange
    const lists = summary([differs("civil-daily", "en", [text("Court one")]), differs("civil-daily", "cy", [text("Court one")])]);

    // Act
    const targets = fixTargets({ lists, pages: null }, CATALOGUE);

    // Assert
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ id: "CIVIL_DAILY_CAUSE_LIST", kind: "list-type", slug: "civil-daily-cause-list", locales: ["cy", "en"] });
    expect(targets[0]?.findings).toHaveLength(1);
    expect(targets[0]?.findings[0]?.pages).toEqual(["civil-daily cy", "civil-daily en"]);
  });

  it("should put a finding seen on more than one list type or page in the shared target only", () => {
    // Arrange
    const footer = { category: "link", change: "missing", detail: "Cookies" };
    const lists = summary([differs("civil-daily", "en", [footer]), differs("crown-daily", "en", [footer, text("Crown")])]);

    // Act
    const targets = fixTargets({ lists, pages: null }, CATALOGUE);

    // Assert
    expect(targets.map((target) => target.id)).toEqual([SHARED_TARGET, "CROWN_DAILY_LIST"]);
    expect(targets[0]?.findings[0]?.pages).toEqual(["civil-daily en", "crown-daily en"]);
    expect(targets[0]?.locales).toEqual(["en"]);
    expect(targets[1]?.findings.map((finding) => finding.detail)).toEqual(['"Court" → "Crown"']);
  });

  it("should use CaTH's name for a renamed list type, and pip's where CaTH has none", () => {
    // Arrange
    const lists = summary([differs("sjp-press", "en", [text("a")]), differs("crown-daily", "en", [text("b")])]);

    // Act
    const targets = fixTargets({ lists, pages: null }, CATALOGUE);

    // Assert
    expect(targets.map((target) => target.id)).toEqual(["CROWN_DAILY_LIST", "SJP_PRESS_REGISTER"]);
  });

  it("should put a page and a role's view of it under its CaTH route, after every list type", () => {
    // Arrange
    const lists = summary([differs("sjp-press", "en", [text("a")])]);
    const pages = summary([differs("page--search", "en", [text("b")]), differs("page--search@media", "en", [text("c")])]);

    // Act
    const targets = fixTargets({ lists, pages }, CATALOGUE);

    // Assert
    expect(targets.map((target) => target.id)).toEqual(["SJP_PRESS_REGISTER", "/search"]);
    expect(targets[1]).toMatchObject({ kind: "page", slug: "search", paths: { pip: "/search", cath: "/search" } });
    expect(targets[1]?.findings).toHaveLength(2);
  });

  it("should leave out pages that match, and findings inherited from pip's accessibility", () => {
    // Arrange
    const lists = summary([
      { ...differs("civil-daily", "en", []), verdict: "match" },
      differs("crown-daily", "en", [{ category: "axe-inherited", change: "kept", detail: "color-contrast" }])
    ]);

    // Act
    const targets = fixTargets({ lists, pages: null }, CATALOGUE);

    // Assert
    expect(targets).toEqual([]);
  });

  it("should include CaTH's own accessibility issues, on compared pages and pages only CaTH has", () => {
    // Arrange
    const issue = { category: "accessibility" as const, change: "violation", detail: "Images must have alternate text (×3)", wcag: "1.1.1" };
    const pages: CompareSummary = {
      ...summary([{ ...differs("page--search", "en", []), verdict: "match", accessibility: [issue] }]),
      targetOnly: [{ id: "page--summary-of-publications", locale: "en", state: "default", accessibility: [issue] }]
    };

    // Act
    const targets = fixTargets({ lists: null, pages }, CATALOGUE);

    // Assert
    expect(targets.map((target) => target.id)).toEqual([SHARED_TARGET]);
    expect(targets[0]?.findings[0]).toMatchObject({ category: "accessibility", detail: "Images must have alternate text", wcag: "1.1.1" });
  });

  it("should give the same finding the same id in another run, which cath-service's workflow reads", () => {
    // Arrange
    const lists = summary([differs("civil-daily", "en", [text("Court one")])]);

    // Act
    const [first] = fixTargets({ lists, pages: null }, CATALOGUE);
    const [again] = fixTargets({ lists: summary([differs("civil-daily", "cy", [text("Court one")])]), pages: null }, CATALOGUE);

    // Assert
    expect(first?.findings[0]?.id).toMatch(/^f-[0-9a-f]{10}$/);
    expect(again?.findings[0]?.id).toBe(first?.findings[0]?.id);
  });

  it("should name a page by its id when neither the fixtures nor the route map know it", () => {
    // Act
    const [target] = fixTargets({ lists: null, pages: summary([differs("page--unknown", "en", [text("a")])]) }, CATALOGUE);

    // Assert
    expect(target).toMatchObject({ id: "page--unknown", kind: "page", slug: "page-unknown", paths: null });
  });
});

describe("slug", () => {
  it("should make a list type, a route and the home page into branch segments", () => {
    expect(slug("CIVIL_DAILY_CAUSE_LIST")).toBe("civil-daily-cause-list");
    expect(slug("/summary-of-publications")).toBe("summary-of-publications");
    expect(slug("/case/[id]/details")).toBe("case-id-details");
    expect(slug("/")).toBe("home");
    expect(slug(SHARED_TARGET)).toBe(SHARED_TARGET);
  });
});

describe("pageLabel", () => {
  it("should name a page's state only when it is not the default", () => {
    expect(pageLabel({ id: "civil-daily", locale: "en", state: "default" })).toBe("civil-daily en");
    expect(pageLabel({ id: "civil-daily", locale: "cy", state: "mobile" })).toBe("civil-daily cy (mobile)");
  });
});

function summary(results: PairResult[]): CompareSummary {
  return {
    source: "pip",
    target: "cath",
    comparedAt: "2026-12-18T00:00:00.000Z",
    patterns: [],
    totals: { pairs: results.length, match: 0, differs: results.length, notCaptured: 0 },
    results
  };
}

function differs(id: string, locale: string, findings: Finding[]): PairResult {
  return { id, locale, state: "default", verdict: "differs", findings };
}

function text(after: string): Finding {
  return { category: "text", change: "changed", detail: `"Court" → "${after}"` };
}

function publication(id: string, listType: string, cathListType: string | null, paths: PublicationFixture["paths"]): Partial<PublicationFixture> {
  return { id, listType, cathListType, paths };
}

function route(pip: string, cath: string | null): RouteEntry {
  return { pip, cath, match: "same-path", reviewed: true, pipRole: null };
}
