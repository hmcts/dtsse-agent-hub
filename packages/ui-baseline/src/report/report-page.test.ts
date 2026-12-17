import { describe, expect, it } from "vitest";
import { footerMeta, type ReportSections, reportPageContext } from "./report-page.ts";

const NONE: ReportSections = { comparison: false, accessibility: false, lists: false, pages: false, journeys: false, pdfs: false, excel: false };

describe("reportPageContext", () => {
  it("should leave out the sections a run did not produce, and a menu with nothing in it", () => {
    // Act
    const context = reportPageContext({
      title: "t",
      body: "",
      depth: 0,
      active: "index.html",
      has: { ...NONE, pages: true },
      footerMeta: "",
      filterScript: ""
    });

    // Assert
    expect(context.navigation).toEqual([
      { text: "Overview", href: "./index.html", active: true, ariaCurrent: "page" },
      { text: "Pages", items: [{ text: "Other pages", href: "./pages.html", active: false, ariaCurrent: "page" }] }
    ]);
  });

  it("should lead back up from a page inside a section, marking the section as current", () => {
    // Act
    const context = reportPageContext({
      title: "t",
      body: "",
      depth: 1,
      active: "pdfs.html",
      has: { ...NONE, comparison: true, pdfs: true },
      footerMeta: "",
      filterScript: ""
    });

    // Assert
    expect(context.up).toBe("../");
    expect(context.navigation).toContainEqual({ text: "Comparison", href: "../comparison.html", active: false, ariaCurrent: "true" });
    expect(context.navigation).toContainEqual({ text: "Files", items: [{ text: "PDF files", href: "../pdfs.html", active: true, ariaCurrent: "true" }] });
  });
});

describe("footerMeta", () => {
  it("should say when the baseline was recorded, when there is one", () => {
    expect(footerMeta("3 December 2026")).toContain("Baseline recorded 3 December 2026.");
    expect(footerMeta(null)).not.toContain("Baseline");
  });
});
