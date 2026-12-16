import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { CompareSummary } from "../compare/compare.ts";
import type { FileCompareSummary } from "../compare/file-compare.ts";
import type { JourneyCompareSummary } from "../journey/compare-journeys.ts";
import { type ReportInput, writeReport } from "./report.ts";

const REFERENCE = "https://pip.test";
const TARGET = "https://cath.test";

let work = "";

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(work, file)), { recursive: true });
  await writeFile(path.join(work, file), content);
}

async function capture(side: string, dir: string, text: string): Promise<void> {
  await put(`${side}/${dir}/page.png`, "png");
  await put(`${side}/${dir}/aria.yml`, `- heading "${text}" [level=1]\n- paragraph: ${text}\n`);
  await put(`${side}/${dir}/text.txt`, `${text}\n`);
  await put(`${side}/${dir}/provenance.json`, JSON.stringify({ url: `https://${side}.test/${dir}`, status: 200 }));
  await put(
    `${side}/${dir}/axe.json`,
    JSON.stringify({ violations: [{ id: "region", impact: "moderate", help: "Region", helpUrl: "https://axe.test", targets: ["div"] }] })
  );
}

async function journey(side: string, ok: boolean): Promise<void> {
  const steps = [
    { step: "01-start", path: "/", via: null, note: null, title: "Start", h1: ["Start"] },
    { step: "02-basket", path: "/basket", via: "click Subscribe", note: "reached by a link", title: "Basket", h1: [] }
  ];
  await put(
    `${side}/journeys/basket/en/journey.json`,
    JSON.stringify({ journey: "basket", description: "Subscribe", viewAs: "verified", ok, error: ok ? null : "<timed out>", steps })
  );
  await put(`${side}/journeys/basket/en/video.webm`, "webm");
  for (const step of steps) {
    await capture(side, `journeys/basket/en/${step.step}`, step.title);
  }
}

async function files(side: string): Promise<void> {
  await put(`${side}/files/civil.pdf`, "%PDF");
  await put(`${side}/files/index.jsonl`, `${JSON.stringify({ id: "civil-pdf", kind: "pdf", file: "civil.pdf", blob: "", bytes: 4 })}\n`);
}

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "report-"));
  for (const side of ["reference", "target"]) {
    await capture(side, "pages/home/en/default", side === "reference" ? "Home <reference>" : "Home");
    await capture(side, "pages/home/en/mobile", "Home");
    await capture(side, "pages/home/cy/default", "Hafan");
    await capture(side, "pages/civil/en/default", "Civil list");
    await journey(side, side === "reference");
    await files(side);
  }
});

const PAGES: ReportInput["pages"] = [
  { id: "home", description: "Home page", referencePath: "/", targetPath: "/", tickets: ["743"] },
  { id: "civil", listType: "CIVIL_DAILY_CAUSE_LIST", referencePath: "/list/1", targetPath: "/lists/1" }
];

function baseline(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    out: path.join(work, "report"),
    title: "CaTH <release> 4",
    kind: "baseline",
    reference: { url: REFERENCE, dir: path.join(work, "reference") },
    target: null,
    compare: null,
    pages: PAGES,
    journeys: [{ id: "basket", description: "Subscribe to a court" }],
    files: [
      { id: "civil-pdf", kind: "pdf", description: "Civil list PDF", page: "civil" },
      { id: "all-excel", kind: "excel" }
    ],
    about: { generatedAt: "2026-12-03T10:00:00Z", scope: "Everything", baselineRecordedAt: null },
    ...overrides
  };
}

const PAGE_COMPARE: CompareSummary = {
  source: "reference",
  target: "target",
  comparedAt: "2026-12-03T10:00:00Z",
  patterns: [
    { category: "page", change: "title", detail: "title gains a suffix", pages: ["home en", "home cy", "civil en", "a en", "b en"] },
    { category: "heading", change: "missing", detail: "Welcome", pages: ["civil en"] }
  ],
  accessibilityPatterns: [
    { change: "link-name", detail: "a link has no name", wcag: "2.4.4", pages: ["home en", "civil en"] },
    { change: "region", detail: "content outside a landmark", wcag: "1.3.1", pages: ["home en"] }
  ],
  totals: { pairs: 4, match: 1, differs: 2, notCaptured: 1, accessibility: 3 },
  results: [
    {
      id: "home",
      locale: "en",
      state: "default",
      verdict: "differs",
      findings: [{ category: "page", change: "title", detail: "<suffix>" }],
      accessibility: []
    },
    { id: "home", locale: "en", state: "mobile", verdict: "differs", findings: [{ category: "text", change: "changed", detail: "wording" }] },
    { id: "home", locale: "cy", state: "default", verdict: "match", findings: [] },
    { id: "civil", locale: "en", state: "default", verdict: "not-captured", findings: [] }
  ]
};

const JOURNEY_COMPARE: JourneyCompareSummary = {
  source: "reference",
  target: "target",
  comparedAt: "2026-12-03T10:00:00Z",
  totals: { runs: 1, match: 0, differs: 1, notRun: 0 },
  results: [
    {
      journey: "basket",
      locale: "en",
      verdict: "differs",
      findings: [{ category: "journey", change: "step-missing", detail: "the basket step" }],
      steps: [
        {
          name: "start",
          source: { name: "start", step: "01-start", path: "/", via: null },
          target: { name: "start", step: "01-start", path: "/", via: null },
          verdict: "match"
        },
        { name: "basket", source: { name: "basket", step: "02-basket", path: "/basket", via: "click" }, target: null, verdict: "not-captured" },
        { name: "extra", source: null, target: { name: "extra", step: "02-basket", path: "/extra", via: "click" }, verdict: "not-captured" }
      ] as JourneyCompareSummary["results"][number]["steps"]
    }
  ],
  pages: {
    source: "reference",
    target: "target",
    comparedAt: "2026-12-03T10:00:00Z",
    patterns: [],
    accessibilityPatterns: [],
    totals: { pairs: 1, match: 1, differs: 0, notCaptured: 0 },
    results: [{ id: "basket", locale: "en", state: "start", verdict: "match", findings: [] }]
  }
};

const FILE_COMPARE: FileCompareSummary = {
  source: "reference",
  target: "target",
  comparedAt: "2026-12-03T10:00:00Z",
  totals: { files: 4, match: 1, differs: 1, missing: 1, extra: 1 },
  results: [
    {
      id: "civil-pdf",
      kind: "pdf",
      verdict: "differs",
      findings: [{ category: "pdf", change: "text-differs", detail: "line 3" }],
      source: { bytes: 4, pages: 1 },
      target: { bytes: 4, pages: 1 }
    },
    { id: "all-excel", kind: "excel", verdict: "match", findings: [] },
    { id: "gone", kind: "pdf", verdict: "missing", findings: [] },
    { id: "new", kind: "excel", verdict: "extra", findings: [] }
  ]
};

async function check(overrides: Partial<ReportInput> = {}): Promise<ReportInput> {
  await put("compare/files/civil-pdf/pdf-source-1.png", "png");
  await put("compare/files/civil-pdf/pdf-target-1.png", "png");
  await put(
    "compare/files/all-excel/excel-sheets.json",
    JSON.stringify([{ source: { name: "Sheet1", cells: { A1: { type: "text", text: "a" } }, merges: [] }, target: null, differing: ["A1"] }])
  );
  return baseline({
    kind: "check",
    target: { url: TARGET, dir: path.join(work, "target") },
    compare: { pages: PAGE_COMPARE, journeys: JOURNEY_COMPARE, files: FILE_COMPARE, filesDir: path.join(work, "compare", "files") },
    about: { generatedAt: "2026-12-03T10:00:00Z", scope: "Everything", baselineRecordedAt: "2026-12-01T09:00:00Z" },
    ...overrides
  });
}

const read = (file: string) => readFile(path.join(work, "report", file), "utf-8");

describe("writeReport for a baseline", () => {
  it("should write what was recorded from the reference, with no comparison", async () => {
    // Act
    const written = await writeReport(baseline());

    // Assert
    expect(written.pages).toBe(9);
    const index = await read("index.html");
    expect(index).toContain("Baseline");
    expect(index).toContain("CaTH &lt;release&gt; 4");
    expect(index).toContain("What pip.test shows");
    expect(index).not.toContain("comparison.html");
    expect(existsSync(path.join(work, "report", "comparison.html"))).toBe(false);
  });

  it("should copy GOV.UK Frontend, its own assets and the captures inside the report", async () => {
    // Act
    await writeReport(baseline());

    // Assert
    for (const file of [
      "assets/govuk-frontend.min.css",
      "assets/govuk-frontend.min.js",
      "assets/report.css",
      "assets/navigation.js",
      "data/reference/pages/home/en/default/page.png"
    ]) {
      expect(existsSync(path.join(work, "report", file))).toBe(true);
    }
  });

  it("should escape what the reference's pages said", async () => {
    // Act
    await writeReport(baseline());

    // Assert
    const home = await read("pages/home.html");
    expect(home).toContain("Home &lt;reference&gt;");
    expect(home).not.toContain("Home <reference>");
    expect(home).toContain("Welsh");
    expect(home).toContain("On mobile");
    expect(home).toContain("743");
  });

  it("should list the list pages apart from the other pages", async () => {
    // Act
    await writeReport(baseline());

    // Assert
    expect(await read("lists.html")).toContain("CIVIL_DAILY_CAUSE_LIST");
    expect(await read("lists/civil.html")).toContain("List page");
    expect(await read("pages.html")).not.toContain("CIVIL_DAILY_CAUSE_LIST");
  });

  it("should show the reference's journeys with their steps and video", async () => {
    // Act
    await writeReport(baseline());

    // Assert
    const page = await read("journeys/basket.html");
    expect(page).toContain("The reference completed it · 2 steps");
    expect(page).toContain("reached by a link");
    expect(page).toContain("video.webm");
    expect(await read("journeys.html")).toContain("2 steps");
  });

  it("should offer the reference's files to download, saying which were not recorded", async () => {
    // Act
    await writeReport(baseline());

    // Assert
    expect(await read("pdfs.html")).toContain('href="data/reference/files/civil.pdf"');
    expect(await read("excel.html")).toContain("not recorded");
  });

  it("should replace a report already written there", async () => {
    // Arrange
    await put("report/stale.html", "old");

    // Act
    await writeReport(baseline());

    // Assert
    expect(existsSync(path.join(work, "report", "stale.html"))).toBe(false);
  });

  it("should leave out what the run captured none of", async () => {
    // Act
    const written = await writeReport(baseline({ pages: [], journeys: [], files: [] }));

    // Assert
    expect(written.pages).toBe(1);
    expect(await read("index.html")).not.toContain("journeys.html");
  });
});

describe("writeReport for a check", () => {
  it("should lead with how the target differs, and write a page for each part compared", async () => {
    // Act
    const written = await writeReport(await check());

    // Assert
    expect(written.pages).toBeGreaterThan(10);
    const index = await read("index.html");
    expect(index).toContain("The target differs");
    expect(index).toContain("cath.test compared with the baseline recorded from pip.test");
    expect(index).toContain("Baseline recorded 2026-12-01T09:00:00Z");
  });

  it("should say the target matches when nothing differs", async () => {
    // Arrange
    const matching: CompareSummary = { ...PAGE_COMPARE, results: [{ id: "home", locale: "en", state: "default", verdict: "match", findings: [] }] };

    // Act
    await writeReport(await check({ compare: { pages: matching, journeys: null, files: null, filesDir: null } }));

    // Assert
    expect(await read("index.html")).toContain("The target matches the reference");
  });

  it("should put each page's two captures side by side with what differs between them", async () => {
    // Act
    await writeReport(await check());

    // Assert
    const home = await read("pages/home.html");
    expect(home).toContain("data/target/pages/home/en/default/page.png");
    expect(home).toContain("&lt;suffix&gt;");
    expect(home).toContain("Raw visible text differences");
    expect(home).toContain("-Home &lt;reference&gt;");
    expect(home).toContain("Findings");
    expect(await read("lists/civil.html")).toContain("Not compared");
  });

  it("should group the comparison's patterns and link each to its page", async () => {
    // Act
    await writeReport(await check());

    // Assert
    const comparison = await read("comparison.html");
    expect(comparison).toContain('href="lists/civil.html#tab-en"');
    expect(comparison).toContain('href="pages/home.html#tab-cy"');
    expect(comparison).toContain("1 smaller pattern");
  });

  it("should list the target's accessibility issues by area", async () => {
    // Act
    await writeReport(await check());

    // Assert
    const accessibility = await read("accessibility.html");
    expect(accessibility).toContain("List pages");
    expect(accessibility).toContain("Other pages");
    expect(accessibility).toContain("link name");
    expect(accessibility).toContain("No accessibility issues found.");
  });

  it("should compare journeys step by step, with the steps only the target reached", async () => {
    // Act
    await writeReport(await check());

    // Assert
    const page = await read("journeys/basket.html");
    expect(page).toContain("The target differs");
    expect(page).toContain("did not reach this step");
    expect(page).toContain("Only in the target");
    expect(await read("journeys.html")).toContain("Target differs");
  });

  it("should mark a page's findings on both screenshots, and a journey step's on the target's alone", async () => {
    // Arrange
    const png = Buffer.alloc(24);
    png.write("IHDR", 12, "latin1");
    png.writeUInt32BE(1280, 16);
    png.writeUInt32BE(2000, 20);
    const boxes = JSON.stringify({ scale: 1, width: 1280, height: 2000, boxes: [] });
    for (const dir of ["reference/pages/home/en/default", "target/pages/home/en/default", "target/journeys/basket/en/01-start"]) {
      await mkdir(path.join(work, dir), { recursive: true });
      await writeFile(path.join(work, dir, "page.png"), png);
      await put(`${dir}/boxes.json`, boxes);
    }
    const rect = { x: 10, y: 100, width: 300, height: 40 };
    const heading = { category: "heading", change: "level", detail: "Welcome", regions: { source: [rect], target: [rect] } };
    const pages: CompareSummary = {
      ...PAGE_COMPARE,
      results: [{ id: "home", locale: "en", state: "default", verdict: "differs", findings: [heading] }]
    };
    const journeyPages = {
      ...JOURNEY_COMPARE.pages,
      results: [{ id: "basket", locale: "en", state: "start", verdict: "differs" as const, findings: [heading] }]
    };
    const journeys: JourneyCompareSummary = { ...JOURNEY_COMPARE, pages: journeyPages };

    // Act
    await writeReport(await check({ compare: { pages, journeys, files: null, filesDir: null } }));

    // Assert
    const home = await read("pages/home.html");
    expect(home.match(/class="parity-shot parity-shot--marked"/g)).toHaveLength(2);
    expect(home.match(/id="mark-en-1"/g)).toHaveLength(1);
    expect(home).toContain('id="finding-en-1" href="#mark-en-1"');
    const basket = await read("journeys/basket.html");
    expect(basket.match(/class="parity-shot parity-shot--marked"/g)).toHaveLength(1);
    expect(basket).toContain('id="mark-en-step1-1"');
    expect(basket).toContain('id="finding-en-step1-1" href="#mark-en-step1-1"');
  });

  it("should say a journey the reference could not finish stopped", async () => {
    // Arrange
    const input = await check();
    input.reference.dir = path.join(work, "target");

    // Act
    await writeReport(input);

    // Assert
    expect(await read("journeys/basket.html")).toContain("&lt;timed out&gt;");
    expect(await read("journeys.html")).toContain("stopped");
  });

  it("should draw PDFs page by page and sheets cell by cell, and say which side has no file", async () => {
    // Act
    await writeReport(await check());

    // Assert
    expect(await read("pdfs/civil-pdf.html")).toContain("Pages side by side");
    expect(await read("pdfs/civil-pdf.html")).toContain("Reference text");
    expect(await read("pdfs/gone.html")).toContain("the target did not");
    expect(await read("excel/all-excel.html")).toContain("Sheets side by side");
    expect(await read("excel/new.html")).toContain("the reference did not");
    expect(await read("pdfs.html")).toContain("Civil list PDF");
  });

  it("should say a target journey did not run", async () => {
    // Arrange
    const notRun = { ...JOURNEY_COMPARE, results: [{ ...JOURNEY_COMPARE.results[0], verdict: "not-run" as const, steps: [] }] } as JourneyCompareSummary;

    // Act
    await writeReport(await check({ compare: { pages: null, journeys: notRun, files: null, filesDir: null } }));

    // Assert
    expect(await read("journeys/basket.html")).toContain("The target did not run this journey.");
  });
});
