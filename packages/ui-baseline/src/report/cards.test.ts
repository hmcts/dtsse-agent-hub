import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PairResult } from "../compare/compare.ts";
import type { FileCompareResult } from "../compare/file-compare.ts";
import { ariaHeading, axeSummary, captureCard, cellPosition, columnName, MAX_SHEET_ROWS, pdfPagePairs, readLines, sheetPair } from "./cards.ts";

// A PNG's signature and IHDR chunk, which is all the marks read of a screenshot
function pngHeader(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

async function scratch(): Promise<string> {
  return await mkdtemp(path.join(tmpdir(), "report-cards-"));
}

describe("cellPosition and columnName", () => {
  it("should read a cell address and name a column, past Z", () => {
    expect(cellPosition("AB12")).toEqual({ row: 12, column: 28 });
    expect(cellPosition("not a cell")).toEqual({ row: 0, column: 1 });
    expect(columnName(1)).toBe("A");
    expect(columnName(28)).toBe("AB");
  });
});

describe("axeSummary", () => {
  it("should count violations and tag each by impact", async () => {
    // Arrange
    const dir = await scratch();
    const violation = (impact: string | null) => ({ id: "rule", impact, help: "<help>", helpUrl: "https://axe.test", targets: ["a"] });
    await writeFile(
      path.join(dir, "axe.json"),
      JSON.stringify({ violations: [violation("critical"), violation("serious"), violation(null)], incomplete: [], incompleteCount: 0, passesCount: 0 })
    );

    // Act
    const summary = axeSummary(path.join(dir, "axe.json"));

    // Assert
    expect(summary.count).toBe(3);
    expect(summary.html).toContain("govuk-tag--red");
    expect(summary.html).toContain("govuk-tag--orange");
    expect(summary.html).toContain("unknown");
    expect(summary.html).toContain("&lt;help&gt;");
  });

  it("should say there are none, or nothing when axe did not run", async () => {
    // Arrange
    const dir = await scratch();
    await writeFile(path.join(dir, "axe.json"), JSON.stringify({ violations: [] }));

    // Act
    const none = axeSummary(path.join(dir, "axe.json"));
    const absent = axeSummary(path.join(dir, "missing.json"));

    // Assert
    expect(none.html).toContain("No axe violations");
    expect(absent).toEqual({ count: 0, html: "" });
  });
});

describe("captureCard", () => {
  it("should show a capture's screenshot, address, status and files, relative to the page it is on", async () => {
    // Arrange
    const dir = await scratch();
    await writeFile(path.join(dir, "page.png"), "png");
    await writeFile(path.join(dir, "page-full.png"), "png");
    await writeFile(path.join(dir, "provenance.json"), JSON.stringify({ url: "https://ref.test/a?<b>", status: 200 }));

    // Act
    const html = captureCard({ label: "Reference", colour: "blue", dirOnDisk: dir, href: "data/reference/pages/a/en/default", depth: 1 });

    // Assert
    expect(html).toContain('src="../data/reference/pages/a/en/default/page.png"');
    expect(html).toContain("https://ref.test/a?&lt;b&gt;");
    expect(html).toContain("HTTP 200");
    expect(html).toContain("unclipped screenshot");
    expect(html).toContain(">provenance.json<");
  });

  it("should say a page was not captured when it has no screenshot", async () => {
    // Act
    const html = captureCard({ label: "Target", colour: "purple", dirOnDisk: await scratch(), href: "x", depth: 0 });

    // Assert
    expect(html).toContain("Not captured");
  });

  it("should show an unknown status when the capture recorded none", async () => {
    // Arrange
    const dir = await scratch();
    await writeFile(path.join(dir, "page.png"), "png");

    // Act
    const html = captureCard({ label: "Target", colour: "purple", dirOnDisk: dir, href: "x", depth: 0 });

    // Assert
    expect(html).toContain("HTTP ?");
  });

  const RESULT: PairResult = {
    id: "a",
    locale: "en",
    state: "default",
    verdict: "differs",
    findings: [
      { category: "heading", change: "missing", detail: "Welcome", regions: { source: [{ x: 10, y: 100, width: 300, height: 40 }], target: [] } },
      { category: "link", change: "extra", detail: "Help", regions: { source: [], target: [{ x: 10, y: 200, width: 80, height: 20 }] } }
    ]
  };

  it("should mark the findings on the screenshot, in a box that scrolls, when the capture recorded where things are", async () => {
    // Arrange
    const dir = await scratch();
    await writeFile(path.join(dir, "page.png"), pngHeader(1280, 2000));
    await writeFile(path.join(dir, "boxes.json"), JSON.stringify({ scale: 1, width: 1280, height: 2000, boxes: [] }));

    // Act
    const html = captureCard({
      label: "Reference",
      colour: "blue",
      dirOnDisk: dir,
      href: "x",
      depth: 0,
      marking: { result: RESULT, side: "source", ids: "en" }
    });

    // Assert
    expect(html).toContain("parity-shot--marked");
    expect(html).toContain('aria-label="Reference screenshot, 1 difference marked"');
    expect(html).toContain('viewBox="0 0 1280 2000"');
    expect(html).toContain('id="mark-en-1"');
    expect(html).not.toContain('id="mark-en-2"');
    expect(html).toContain("Open the screenshot");
    expect(html).toContain(">boxes.json<");
  });

  it("should say nothing is marked when the capture did not record where things are, and mark nothing outside a comparison", async () => {
    // Arrange
    const dir = await scratch();
    await writeFile(path.join(dir, "page.png"), pngHeader(1280, 2000));

    // Act
    const unrecorded = captureCard({
      label: "Target",
      colour: "purple",
      dirOnDisk: dir,
      href: "x",
      depth: 0,
      marking: { result: RESULT, side: "target", ids: "en" }
    });
    const notCompared = captureCard({
      label: "Target",
      colour: "purple",
      dirOnDisk: dir,
      href: "x",
      depth: 0,
      marking: { result: null, side: "target", ids: "en" }
    });

    // Assert
    expect(unrecorded).toContain("Nothing is marked on this screenshot");
    expect(notCompared).not.toContain("parity-shot--marked");
    expect(notCompared).not.toContain("Nothing is marked");
  });
});

describe("sheetPair", () => {
  it("should draw both sheets over the same cells, marking those that differ", () => {
    // Act
    const html = sheetPair({
      source: { name: "Sheet1", cells: { A1: { type: "text", text: "<a>" } }, merges: [] },
      target: { name: "Sheet1", cells: { B2: { type: "text", text: "b" } }, merges: [] },
      differing: ["A1"]
    });

    // Assert
    expect(html).toContain('<td class="parity-cell--differs">&lt;a&gt;</td>');
    expect(html).toContain('<th scope="col">B</th>');
    expect(html).not.toContain("Only the first");
  });

  it("should say a side has no sheet, and that only the first rows are drawn of a long one", () => {
    // Act
    const html = sheetPair({
      source: null,
      target: { name: "Long", cells: { [`A${MAX_SHEET_ROWS + 1}`]: { type: "text", text: "x" } }, merges: [] },
      differing: []
    });

    // Assert
    expect(html).toContain("No sheet here");
    expect(html).toContain(`Only the first ${MAX_SHEET_ROWS} rows are shown.`);
  });
});

describe("pdfPagePairs", () => {
  const result = (pages: { source: number; target: number }): FileCompareResult => ({
    id: "list",
    kind: "pdf",
    verdict: "differs",
    findings: [],
    source: { bytes: 1, pages: pages.source },
    target: { bytes: 1, pages: pages.target }
  });

  it("should draw each page of both PDFs side by side, saying where a side has no such page", async () => {
    // Arrange
    const dir = await scratch();
    await mkdir(path.join(dir, "list"));
    for (const file of ["pdf-source-1.png", "pdf-source-2.png", "pdf-target-1.png"]) {
      await writeFile(path.join(dir, "list", file), "png");
    }

    // Act
    const html = pdfPagePairs(dir, result({ source: 2, target: 1 }), "../");

    // Assert
    expect(html).toContain('src="../data/compare/files/list/pdf-source-2.png"');
    expect(html).toContain("No page 2");
    expect(html).not.toContain("Only the first");
  });

  it("should say only the first pages are drawn, and draw nothing when there are none", async () => {
    // Arrange
    const dir = await scratch();
    await mkdir(path.join(dir, "list"));
    await writeFile(path.join(dir, "list", "pdf-source-1.png"), "png");
    await writeFile(path.join(dir, "list", "pdf-target-1.png"), "png");

    // Act
    const some = pdfPagePairs(dir, result({ source: 5, target: 5 }), "");
    const none = pdfPagePairs(await scratch(), result({ source: 1, target: 1 }), "");

    // Assert
    expect(some).toContain("Only the first 1 pages are shown");
    expect(none).toBe("");
  });
});

describe("readLines and ariaHeading", () => {
  it("should read JSON lines and a page's heading, and nothing from a missing file", async () => {
    // Arrange
    const dir = await scratch();
    await writeFile(path.join(dir, "index.jsonl"), '{"a":1}\n\n{"a":2}\n');
    await writeFile(path.join(dir, "aria.yml"), '- banner\n- heading "Find a court" [level=1]\n');

    // Act / Assert
    expect(readLines(path.join(dir, "index.jsonl"))).toEqual([{ a: 1 }, { a: 2 }]);
    expect(readLines(path.join(dir, "none.jsonl"))).toEqual([]);
    expect(ariaHeading(path.join(dir, "aria.yml"))).toBe("Find a court");
    expect(ariaHeading(path.join(dir, "none.yml"))).toBe("");
  });
});
