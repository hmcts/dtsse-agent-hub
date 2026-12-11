import { lstat, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CompareSummary } from "@hmcts-cft/ui-baseline/src/index.ts";
import { beforeAll, describe, expect, it } from "vitest";
import { type Fixtures, loadFixtures } from "./fixtures/fixtures.ts";
import { NOT_FOUND_ID, NOT_FOUND_PATH } from "./fixtures/variants.ts";
import { mergeCompare, reportFiles, reportPages, reportSides } from "./report-input.ts";

async function folder(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "report-input-"));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content);
  }
  return dir;
}

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

describe("reportSides", () => {
  it("should put each side's lists and pages in one pages folder, and its files and downloads in one files folder, as copies", async () => {
    // Arrange
    const reference = await folder({
      "lists/civil/en/default/page.png": "list",
      "lists/index.jsonl": line({ id: "civil" }),
      "pages/page--search/en/default/page.png": "page",
      "pages/index.jsonl": line({ id: "page--search" }),
      "files/civil/pdf.pdf": "%PDF",
      "files/index.jsonl": line({ id: "civil", kind: "pdf" }),
      "downloads/media/csv.csv": "a,b",
      "downloads/index.jsonl": line({ id: "media", kind: "csv" }),
      "seed.json": "{}"
    });
    const target = await folder({ "pages/page--search/en/default/page.png": "cath", "pages/index.jsonl": line({ id: "page--search" }) });
    const out = await folder({ "stale/old.txt": "old" });

    // Act
    const sides = await reportSides({ reference, target, ids: { lists: [], pages: [] }, compare: null, incomplete: null, skipped: [] }, out);

    // Assert
    expect(sides).toEqual({ reference: path.join(out, "reference"), target: path.join(out, "target") });
    expect(await readFile(path.join(out, "reference/pages/index.jsonl"), "utf-8")).toBe(line({ id: "civil" }) + line({ id: "page--search" }));
    expect(await readFile(path.join(out, "reference/files/index.jsonl"), "utf-8")).toBe(
      line({ id: "civil", kind: "pdf" }) + line({ id: "media", kind: "csv" })
    );
    expect((await lstat(path.join(out, "reference/pages/civil/en/default/page.png"))).isFile()).toBe(true);
    expect(await readFile(path.join(out, "reference/files/media/csv.csv"), "utf-8")).toBe("a,b");
    expect(await readFile(path.join(out, "target/pages/index.jsonl"), "utf-8")).toBe(line({ id: "page--search" }));
    expect(await readFile(path.join(out, "target/files/index.jsonl"), "utf-8")).toBe("");
    await expect(lstat(path.join(out, "stale"))).rejects.toThrow();
  });

  it("should stage no target for a baseline", async () => {
    // Arrange
    const reference = await folder({ "seed.json": "{}" });
    const out = path.join(await folder({}), "staged");

    // Act
    const sides = await reportSides({ reference, target: null, ids: { lists: [], pages: [] }, compare: null, incomplete: null, skipped: [] }, out);

    // Assert
    expect(sides.target).toBeNull();
    expect(await readFile(path.join(out, "reference/pages/index.jsonl"), "utf-8")).toBe("");
  });
});

describe("reportPages", () => {
  let fixtures: Fixtures;

  beforeAll(async () => {
    fixtures = await loadFixtures();
  });

  it("should list each list page with its list type and each variant as who it was seen as", () => {
    // Arrange
    const flat = fixtures.manifest.publications.find((p) => p.format === "flat-file" && p.paths.cath === null);
    const json = fixtures.manifest.publications.find((p) => p.id === "sjp-public-list");

    // Act
    const pages = reportPages(fixtures, { lists: ["sjp-public-list", "sjp-public-list@verified-media", flat?.id ?? "", "no-such-fixture"], pages: [] });

    // Assert
    expect(pages).toEqual([
      {
        id: "sjp-public-list",
        description: "SJP_PUBLIC_LIST (json)",
        listType: "SJP_PUBLIC_LIST",
        referencePath: json?.paths.pip,
        targetPath: json?.paths.cath
      },
      {
        id: "sjp-public-list@verified-media",
        description: "SJP_PUBLIC_LIST (json) as verified-media",
        listType: "SJP_PUBLIC_LIST",
        referencePath: json?.paths.pip,
        targetPath: json?.paths.cath
      },
      {
        id: flat?.id,
        description: `${flat?.listType} (flat-file)`,
        listType: flat?.cathListType ?? flat?.listType,
        referencePath: flat?.paths.pip,
        targetPath: "/summary-of-publications"
      }
    ]);
  });

  it("should list other pages by their pip and CaTH paths, the not-found page by its address", () => {
    // Act
    const pages = reportPages(fixtures, { lists: [], pages: ["page--accessibility-statement@admin-ctsc", NOT_FOUND_ID, "page--gone"] });

    // Assert
    expect(pages).toEqual([
      {
        id: "page--accessibility-statement@admin-ctsc",
        description: "/accessibility-statement as admin-ctsc",
        referencePath: "/accessibility-statement",
        targetPath: "/accessibility-statement"
      },
      { id: NOT_FOUND_ID, description: "An address neither service has", referencePath: NOT_FOUND_PATH, targetPath: NOT_FOUND_PATH },
      { id: "page--gone", description: "page--gone", referencePath: "page--gone", targetPath: "not in CaTH" }
    ]);
  });

  it("should say a mapped page is not in CaTH when the route map has no CaTH page for it", () => {
    // Arrange
    const unmapped = fixtures.routeMap.find((route) => !route.cath);

    // Act
    const [page] = reportPages(fixtures, { lists: [], pages: [`page${unmapped?.pip.replace(/\//g, "--")}`] });

    // Assert
    expect(page?.targetPath).toBe("not in CaTH");
    expect(page?.referencePath).toBe(unmapped?.pip);
  });
});

describe("reportFiles", () => {
  it("should list each PDF and Excel file once, leaving out the kinds the report cannot list", async () => {
    // Arrange
    const reference = await folder({
      "files/index.jsonl": [
        { id: "civil", kind: "pdf" },
        { id: "civil", kind: "excel" },
        { id: "civil", kind: "excel" },
        { id: "civil", kind: "pdf-welsh" },
        { id: "media", kind: "csv" }
      ]
        .map(line)
        .join("")
    });

    // Act
    const files = await reportFiles(reference);

    // Assert
    expect(files).toEqual([
      { id: "civil", kind: "pdf" },
      { id: "civil", kind: "excel" }
    ]);
  });

  it("should list none when the side has no files", async () => {
    expect(await reportFiles(await folder({}))).toEqual([]);
  });
});

describe("mergeCompare", () => {
  const summary = (area: string, overrides: Partial<CompareSummary> = {}): CompareSummary =>
    ({
      source: `/ref/${area}`,
      target: `/target/${area}`,
      comparedAt: `${area}-time`,
      patterns: [{ area }],
      totals: { pairs: 4, match: 2, differs: 1, notCaptured: 1 },
      results: [{ area }],
      ...overrides
    }) as unknown as CompareSummary;

  it("should give back whichever area was compared when only one was", () => {
    // Arrange
    const lists = summary("lists");

    // Act and assert
    expect(mergeCompare(lists, null)).toBe(lists);
    expect(mergeCompare(null, lists)).toBe(lists);
    expect(mergeCompare(null, null)).toBeNull();
  });

  it("should add up both areas' totals and put their findings together", () => {
    // Act
    const merged = mergeCompare(summary("lists"), summary("pages"));

    // Assert
    expect(merged).toEqual({
      source: "/ref",
      target: "/target",
      comparedAt: "pages-time",
      patterns: [{ area: "lists" }, { area: "pages" }],
      totals: { pairs: 8, match: 4, differs: 2, notCaptured: 2 },
      results: [{ area: "lists" }, { area: "pages" }]
    });
  });

  it("should keep accessibility findings and captures only the target has from either area", () => {
    // Arrange
    const lists = summary("lists", {
      accessibilityPatterns: [{ a: 1 }] as unknown as CompareSummary["accessibilityPatterns"],
      totals: { pairs: 1, match: 1, differs: 0, notCaptured: 0, accessibility: 2 }
    });
    const pages = summary("pages", { targetOnly: [{ t: 1 }] as unknown as CompareSummary["targetOnly"] });

    // Act
    const merged = mergeCompare(lists, pages);
    const other = mergeCompare(pages, lists);

    // Assert
    expect(merged?.accessibilityPatterns).toEqual([{ a: 1 }]);
    expect(merged?.totals.accessibility).toBe(2);
    expect(merged?.targetOnly).toEqual([{ t: 1 }]);
    expect(other?.accessibilityPatterns).toEqual([{ a: 1 }]);
    expect(other?.totals.accessibility).toBe(2);
    expect(other?.targetOnly).toEqual([{ t: 1 }]);
  });
});
