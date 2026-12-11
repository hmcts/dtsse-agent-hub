import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { AxeSummary } from "../capture/capture-page.ts";
import type { SheetContent } from "../compare/excel-cells.ts";
import type { FileCompareResult } from "../compare/file-compare.ts";
import { esc, plural, tag } from "./html.ts";
import { type Marking, markedFindings, marksSvg, screenshotSize } from "./marks.ts";

// The cards a report page shows a capture, a sheet or a PDF page in. Each reads what it shows from
// disk, where the report has copied it, and links to it relative to the page it is drawn on.

/** How the two services are labelled wherever both are shown. */
export const SIDE = { reference: { label: "Reference", colour: "blue" }, target: { label: "Target", colour: "purple" } } as const;

export type Side = keyof typeof SIDE;

/** How many rows of an Excel sheet the report draws side by side. */
export const MAX_SHEET_ROWS = 300;

export function readJson<T>(file: string): T | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf-8")) as T) : null;
}

export function readText(file: string): string | null {
  return existsSync(file) ? readFileSync(file, "utf-8") : null;
}

export function readLines<T>(file: string): T[] {
  const text = readText(file);
  return text === null
    ? []
    : text
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as T);
}

/** The page's main heading, as its accessibility tree names it. */
export function ariaHeading(file: string): string {
  return /heading "([^"]*)"/.exec(readText(file) ?? "")?.[1] ?? "";
}

function impactColour(impact: string | null): string {
  if (impact === "critical") {
    return "red";
  }
  return impact === "serious" ? "orange" : "yellow";
}

/** A capture's axe violations, as a count and a list. */
export function axeSummary(file: string): { count: number; html: string } {
  const axe = readJson<AxeSummary>(file);
  if (!axe) {
    return { count: 0, html: "" };
  }
  const items = axe.violations
    .map(
      (v) =>
        `<li>${tag(v.impact ?? "unknown", impactColour(v.impact))} <a class="govuk-link" href="${esc(v.helpUrl)}">${esc(v.id)}</a> – ${esc(v.help)} <span class="govuk-hint parity-inline-hint">(${v.targets.length} ${plural(v.targets.length, "element", "elements")})</span></li>`
    )
    .join("");
  return {
    count: axe.violations.length,
    html: axe.violations.length ? `<ul class="govuk-list parity-axe">${items}</ul>` : `<p class="govuk-body-s parity-ok">No axe violations</p>`
  };
}

const CAPTURE_FILES = ["aria.yml", "page.aria.yml", "text.txt", "meta.json", "axe.json", "provenance.json", "boxes.json", "page.png", "page-full.png"];

function fileLinks(base: string, dirOnDisk: string): string {
  const files = CAPTURE_FILES.filter((file) => existsSync(path.join(dirOnDisk, file)));
  return `<p class="govuk-body-s parity-files">${files.map((file) => `<a class="govuk-link" href="${base}/${file}">${file}</a>`).join(" · ")}</p>`;
}

export function emptyCard(side: Side | string, colour: string, text: string): string {
  const label = side in SIDE ? SIDE[side as Side].label : side;
  return `<div class="parity-card parity-card--empty"><h3 class="govuk-heading-s">${tag(label, colour)}</h3><p class="govuk-body-s">${esc(text)}</p></div>`;
}

/**
 * One capture: its screenshot, its address and status, its axe violations and links to its files.
 * `dirOnDisk` is where it is under the report; `href` the same, relative to the report's root.
 * `marking`, when the card is one side of a comparison, marks the comparison's findings on the screenshot.
 */
export function captureCard(options: { label: string; colour: string; dirOnDisk: string; href: string; depth: number; marking?: Marking }): string {
  const { label, colour, dirOnDisk, href, depth, marking } = options;
  const up = "../".repeat(depth);
  if (!existsSync(path.join(dirOnDisk, "page.png"))) {
    return emptyCard(label, colour, "Not captured");
  }
  const provenance = readJson<{ url?: string; status?: number | null }>(path.join(dirOnDisk, "provenance.json")) ?? {};
  const axe = axeSummary(path.join(dirOnDisk, "axe.json"));
  const wide = existsSync(path.join(dirOnDisk, "page-full.png")) ? ` · <a class="govuk-link" href="${up}${href}/page-full.png">unclipped screenshot</a>` : "";
  return `<div class="parity-card">
    <h3 class="govuk-heading-s">${tag(label, colour)} <span class="parity-url">${esc(provenance.url ?? "")}</span></h3>
    ${screenshot({ label, dirOnDisk, src: `${up}${href}/page.png`, marking })}
    <p class="govuk-body-s">HTTP ${esc(provenance.status ?? "?")}${wide}</p>
    <h4 class="govuk-heading-s parity-subheading">Accessibility (axe)</h4>${axe.html}
    ${fileLinks(`${up}${href}`, dirOnDisk)}
  </div>`;
}

/**
 * The screenshot, with the comparison's findings marked on it where the capture recorded where things
 * are. Marked, it scrolls in its box rather than being cut off, so marks low on a long page can be seen.
 */
function screenshot(options: { label: string; dirOnDisk: string; src: string; marking: Marking | undefined }): string {
  const { label, dirOnDisk, src, marking } = options;
  const plain = `<a href="${src}" class="parity-shot"><img src="${src}" alt="${esc(label)} screenshot" loading="lazy"></a>`;
  if (!marking?.result || marking.result.verdict === "not-captured") {
    return plain;
  }
  const size = screenshotSize(dirOnDisk);
  if (!size) {
    return `${plain}<p class="govuk-body-s parity-unmarked">Nothing is marked on this screenshot: its capture did not record where things are on the page.</p>`;
  }
  const marked = markedFindings(marking.result, marking.sides);
  const count = marked.filter((m) => m.finding.regions[marking.side].length).length;
  const svg = marksSvg({ size, marked, side: marking.side, ids: marking.ids });
  return `<div class="parity-shot parity-shot--marked" tabindex="0" role="region" aria-label="${esc(label)} screenshot, ${count} ${plural(count, "difference", "differences")} marked">
      <div class="parity-shot__canvas"><img src="${src}" alt="${esc(label)} screenshot" loading="lazy">${svg}</div>
    </div>
    <p class="govuk-body-s"><a class="govuk-link" href="${src}">Open the screenshot</a> (unmarked)</p>`;
}

export function cellPosition(address: string): { row: number; column: number } {
  const [, letters = "A", row = "0"] = /^([A-Z]+)(\d+)$/.exec(address) ?? [];
  return { row: Number(row), column: [...letters].reduce((column, letter) => column * 26 + (letter.codePointAt(0) ?? 64) - 64, 0) };
}

export function columnName(column: number): string {
  let name = "";
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCodePoint(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

function sheetCard(side: Side, sheet: SheetContent | null, rows: number, columns: number, differing: ReadonlySet<string>): string {
  const { label, colour } = SIDE[side];
  if (!sheet) {
    return emptyCard(side, colour, "No sheet here");
  }
  const header = `<tr><th></th>${Array.from({ length: columns }, (_, c) => `<th scope="col">${columnName(c + 1)}</th>`).join("")}</tr>`;
  const body = Array.from({ length: rows }, (_, r) => {
    const cells = Array.from({ length: columns }, (_, c) => {
      const address = `${columnName(c + 1)}${r + 1}`;
      const marked = differing.has(address) ? ' class="parity-cell--differs"' : "";
      return `<td${marked}>${esc(sheet.cells[address]?.text ?? "")}</td>`;
    }).join("");
    return `<tr><th scope="row">${r + 1}</th>${cells}</tr>`;
  }).join("");
  return `<div class="parity-card">
    <h3 class="govuk-heading-s">${tag(label, colour)} <span class="parity-url">${esc(sheet.name)}</span></h3>
    <div class="parity-sheet"><table>${header}${body}</table></div>
  </div>`;
}

/** One sheet of each workbook side by side, over the same rows and columns, with the cells that differ marked in both. */
export function sheetPair(pair: { source: SheetContent | null; target: SheetContent | null; differing: string[] }): string {
  const sheets = [pair.source, pair.target].filter((sheet): sheet is SheetContent => sheet !== null);
  const extent = sheets.flatMap((sheet) => Object.keys(sheet.cells).map(cellPosition));
  const rows = Math.min(Math.max(0, ...extent.map((p) => p.row)), MAX_SHEET_ROWS);
  const columns = Math.max(0, ...extent.map((p) => p.column));
  const differing = new Set(pair.differing);
  const truncated = extent.some((p) => p.row > MAX_SHEET_ROWS) ? `<p class="govuk-body-s">Only the first ${MAX_SHEET_ROWS} rows are shown.</p>` : "";
  return `<div class="parity-pair">
    ${sheetCard("reference", pair.source, rows, columns, differing)}
    ${sheetCard("target", pair.target, rows, columns, differing)}
  </div>${truncated}`;
}

/**
 * Each page of the two services' PDFs side by side, as compareFileRuns drew them
 * (<kind>-source-<n>.png and <kind>-target-<n>.png) into `filesDir`, or "" when it drew none. up
 * leads from the page it is on to the report's root, under which the drawings are at data/compare/files.
 */
export function pdfPagePairs(filesDir: string, result: FileCompareResult, up: string): string {
  const dir = path.join(filesDir, result.id);
  const pattern = (side: string) => new RegExp(`^${result.kind}-${side}-\\d+\\.png$`);
  const drawn = (side: string) => (existsSync(dir) ? readdirSync(dir).filter((name) => pattern(side).test(name)).length : 0);
  const count = Math.max(drawn("source"), drawn("target"));
  if (!count) {
    return "";
  }
  const pageCard = (side: Side, file: string, number: number, total: number | undefined) => {
    const { label, colour } = SIDE[side];
    if (!existsSync(path.join(dir, file))) {
      return emptyCard(side, colour, `No page ${number}`);
    }
    const href = `${up}data/compare/files/${encodeURIComponent(result.id)}/${file}`;
    return `<div class="parity-card">
    <h3 class="govuk-heading-s">${tag(label, colour)} <span class="parity-url">page ${number} of ${total ?? "?"}</span></h3>
    <a href="${href}" class="parity-shot"><img src="${href}" alt="${esc(label)} PDF, page ${number}" loading="lazy"></a>
  </div>`;
  };
  const shownAll = (result.source?.pages ?? 0) <= count && (result.target?.pages ?? 0) <= count;
  const pairs = Array.from(
    { length: count },
    (_, index) => `<div class="parity-pair">
    ${pageCard("reference", `${result.kind}-source-${index + 1}.png`, index + 1, result.source?.pages)}
    ${pageCard("target", `${result.kind}-target-${index + 1}.png`, index + 1, result.target?.pages)}
  </div>`
  ).join("");
  return shownAll ? pairs : `${pairs}<p class="govuk-body-s">Only the first ${count} pages are shown; the text of every page is compared.</p>`;
}
