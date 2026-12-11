import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nunjucks from "nunjucks";
import type { AccessibilityPattern, CompareSummary, PairResult, Pattern } from "../compare/compare.ts";
import { NOT_DECIDING } from "../compare/compare.ts";
import type { SheetContent } from "../compare/excel-cells.ts";
import type { FileCompareResult, FileCompareSummary, FileEntry } from "../compare/file-compare.ts";
import type { JourneyCompareResult, JourneyCompareSummary } from "../journey/compare-journeys.ts";
import { ariaHeading, axeSummary, captureCard, pdfPagePairs, readJson, readLines, readText, SIDE, type Side, sheetPair } from "./cards.ts";
import {
  categoryTag,
  change,
  changedLineCount,
  diffBlock,
  differenceCount,
  esc,
  FILTER_SCRIPT,
  filterBox,
  findingList,
  findingsBlock,
  groupBy,
  lineDiff,
  plural,
  statCard,
  tag,
  verdictTag
} from "./html.ts";
import type { Marking } from "./marks.ts";
import { footerMeta, type ReportSections, reportPageContext } from "./report-page.ts";

/**
 * The report of a visual regression run: a static GOV.UK-styled site that opens from any folder, as
 * every link in it is relative and everything it shows is copied inside it. A baseline's report
 * shows what was recorded from the reference; a check's is the comparison of the target with it.
 */

export interface ReportPage {
  id: string;
  description?: string;
  listType?: string;
  tickets?: string[];
  referencePath: string;
  targetPath: string;
}

export interface ReportJourney {
  id: string;
  description: string;
}

export interface ReportFile {
  id: string;
  kind: "pdf" | "excel";
  description?: string;
  page?: string;
}

export interface ReportInput {
  /** The site is written here, replacing what is there. */
  out: string;
  /** The verification's name. */
  title: string;
  kind: "baseline" | "check";
  /** `dir` holds pages/, journeys/ and files/ as the runner captured them. */
  reference: { url: string; dir: string };
  /** Null for a baseline. */
  target: { url: string; dir: string } | null;
  /** Null for a baseline. */
  compare: { pages: CompareSummary | null; journeys: JourneyCompareSummary | null; files: FileCompareSummary | null; filesDir: string | null } | null;
  pages: ReportPage[];
  journeys: ReportJourney[];
  files: ReportFile[];
  about: { generatedAt: string; scope: string; baselineRecordedAt: string | null };
}

const GOVUK = path.dirname(fileURLToPath(import.meta.resolve("govuk-frontend")));
const VIEWS = path.join(import.meta.dirname, "views");
const ASSETS = path.join(import.meta.dirname, "assets");
const GOVUK_ASSETS = ["govuk-frontend.min.css", "govuk-frontend.min.js", "assets/images", "assets/fonts", "assets/manifest.json"];
const OWN_ASSETS = ["report.css", "navigation.css", "navigation.js"];

/** Patterns on at least this many pages are listed first: the same finding on several pages usually has one cause. */
const WIDE = 5;
const DEFAULT_STATE = "default";

const LOCALE_NAMES: Readonly<Record<string, string>> = { en: "English", cy: "Welsh" };

const byCodePoint = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

/** English first, then Welsh, then any other language by its code. */
function byLocale(a: string, b: string): number {
  const rank = (locale: string) => ["en", "cy"].indexOf(locale) >>> 0;
  return rank(a) - rank(b) || byCodePoint(a, b);
}

/** A name safe as a file name and in a link: what a page's id already is, so only an odd one changes. */
const fileName = (id: string): string => id.replaceAll(/[^A-Za-z0-9._-]/g, "_");

const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);

function subdirectories(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => statSync(path.join(dir, name)).isDirectory() && !name.startsWith("."))
        .sort(byCodePoint)
    : [];
}

interface Site {
  input: ReportInput;
  data: string;
  has: ReportSections;
  views: nunjucks.Environment;
  footer: string;
  written: number;
  listIds: Set<string>;
}

function layout(site: Site, page: { file: string; title: string; active: string; body: string; depth?: number }): void {
  const context = reportPageContext({
    title: page.title,
    body: page.body,
    depth: page.depth ?? 0,
    active: page.active,
    has: site.has,
    footerMeta: site.footer,
    filterScript: FILTER_SCRIPT
  });
  const file = path.join(site.input.out, page.file);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, site.views.render("report-page.njk", context));
  site.written += 1;
}

function copyInto(source: string | null | undefined, target: string): void {
  if (source && existsSync(source)) {
    cpSync(source, target, { recursive: true });
  }
}

/** Removes what was there, then copies GOV.UK Frontend, the report's own assets and every capture it shows. */
function scaffold(input: ReportInput): string {
  rmSync(input.out, { recursive: true, force: true });
  mkdirSync(path.join(input.out, "assets"), { recursive: true });
  for (const source of GOVUK_ASSETS) {
    copyInto(path.join(GOVUK, source), path.join(input.out, "assets", path.basename(source)));
  }
  for (const asset of OWN_ASSETS) {
    copyInto(path.join(ASSETS, asset), path.join(input.out, "assets", asset));
  }
  const data = path.join(input.out, "data");
  for (const part of ["pages", "journeys", "files"]) {
    copyInto(path.join(input.reference.dir, part), path.join(data, "reference", part));
    copyInto(input.target && path.join(input.target.dir, part), path.join(data, "target", part));
  }
  copyInto(input.compare?.filesDir, path.join(data, "compare", "files"));
  mkdirSync(data, { recursive: true });
  return data;
}

function sectionsOf(input: ReportInput): ReportSections {
  const compared = input.compare;
  const fileKinds = new Set(compared?.files ? compared.files.results.map((r) => r.kind) : input.files.map((file) => file.kind));
  const patterns = [compared?.pages?.accessibilityPatterns, compared?.journeys?.pages.accessibilityPatterns];
  return {
    comparison: Boolean(compared?.pages || compared?.journeys),
    accessibility: patterns.some((list) => list !== undefined),
    lists: input.pages.some((page) => page.listType !== undefined),
    pages: input.pages.some((page) => page.listType === undefined),
    journeys: input.journeys.length > 0,
    pdfs: fileKinds.has("pdf") || fileKinds.has("pdf-welsh"),
    excel: fileKinds.has("excel")
  };
}

// ---------- pages ----------

type Area = "lists" | "pages";

const pageResult = (site: Site, id: string, locale: string, state: string): PairResult | null =>
  site.input.compare?.pages?.results.find((r) => r.id === id && r.locale === locale && r.state === state) ?? null;

function pageLocales(site: Site, id: string): string[] {
  const sides: Side[] = site.input.target ? ["reference", "target"] : ["reference"];
  const found = new Set(sides.flatMap((side) => subdirectories(path.join(site.data, side, "pages", id))));
  return [...found].sort(byLocale);
}

function captureOf(site: Site, side: Side, id: string, locale: string, state: string, depth: number, marking?: Marking): string {
  const { label, colour } = SIDE[side];
  const rel = `${side}/pages/${id}/${locale}/${state}`;
  return captureCard({ label, colour, dirOnDisk: path.join(site.data, rel), href: `data/${rel}`, depth, marking });
}

function rawDiffs(site: Site, id: string, locale: string): string {
  const read = (side: Side, file: string) => readText(path.join(site.data, side, "pages", id, locale, DEFAULT_STATE, file));
  return [
    ["aria.yml", "Raw accessibility tree differences"],
    ["text.txt", "Raw visible text differences"]
  ]
    .map(([file, title]) => {
      const reference = read("reference", file as string);
      const target = read("target", file as string);
      if (reference === null || target === null) {
        return "";
      }
      const lines = lineDiff(reference, target);
      let summary = tag("too different to show", "grey");
      let body = "The two are too different to show line by line.";
      if (lines !== null) {
        summary = lines.length ? tag(`${changedLineCount(lines)} lines`, "red") : tag("identical", "green");
        body = lines.length ? diffBlock(lines) : "Identical.";
      }
      return `<details class="govuk-details"><summary class="govuk-details__summary"><span class="govuk-details__summary-text">${esc(title)} ${summary}</span></summary><div class="govuk-details__text">${body}</div></details>`;
    })
    .join("");
}

/** The page's other states, such as opened up or on mobile, each with its verdict and links to both captures. */
function otherStates(site: Site, id: string, locale: string): string {
  const sides: Side[] = site.input.target ? ["reference", "target"] : ["reference"];
  const states = [...new Set(sides.flatMap((side) => subdirectories(path.join(site.data, side, "pages", id, locale))))].filter(
    (state) => state !== DEFAULT_STATE
  );
  if (!states.length) {
    return "";
  }
  const rows = states
    .map((state) => {
      const result = pageResult(site, id, locale, state);
      const links = sides
        .filter((side) => existsSync(path.join(site.data, side, "pages", id, locale, state, "page.png")))
        .map((side) => `<a class="govuk-link" href="../data/${side}/pages/${encodeURIComponent(id)}/${locale}/${state}/page.png">${SIDE[side].label}</a>`)
        .join(" · ");
      const verdict = site.input.target ? verdictTag(result) : tag("recorded", "blue");
      const findings =
        result && result.verdict !== "not-captured" && differenceCount(result)
          ? `<details class="govuk-details"><summary class="govuk-details__summary"><span class="govuk-details__summary-text">Findings</span></summary><div class="govuk-details__text">${findingsBlock(result)}</div></details>`
          : "";
      const label = state === "mobile" ? "On mobile" : `${state[0]?.toUpperCase() ?? ""}${state.slice(1)}`;
      return `<tr class="govuk-table__row"><td class="govuk-table__cell">${esc(label)}</td><td class="govuk-table__cell">${verdict}</td><td class="govuk-table__cell govuk-body-s">${links}${findings}</td></tr>`;
    })
    .join("");
  return `<h3 class="govuk-heading-s">Also captured</h3><table class="govuk-table"><tbody class="govuk-table__body">${rows}</tbody></table>`;
}

function tabs(panels: { locale: string; html: string }[]): string {
  if (!panels.length) {
    return `<div class="govuk-inset-text">Nothing was captured.</div>`;
  }
  const list = panels
    .map(
      ({ locale }, index) =>
        `<li class="govuk-tabs__list-item${index === 0 ? " govuk-tabs__list-item--selected" : ""}"><a class="govuk-tabs__tab" href="#tab-${esc(locale)}">${esc(LOCALE_NAMES[locale] ?? locale)}</a></li>`
    )
    .join("");
  const body = panels
    .map(({ locale, html }, index) => `<div class="govuk-tabs__panel${index === 0 ? "" : " govuk-tabs__panel--hidden"}" id="tab-${esc(locale)}">${html}</div>`)
    .join("");
  return `<div class="govuk-tabs" data-module="govuk-tabs"><ul class="govuk-tabs__list">${list}</ul>${body}</div>`;
}

function summaryList(rows: [string, string][]): string {
  return `<dl class="govuk-summary-list govuk-summary-list--no-border parity-meta">${rows
    .map(
      ([key, value]) =>
        `<div class="govuk-summary-list__row"><dt class="govuk-summary-list__key">${esc(key)}</dt><dd class="govuk-summary-list__value">${value}</dd></div>`
    )
    .join("")}</dl>`;
}

function writePage(site: Site, area: Area, page: ReportPage): string[] {
  const locales = pageLocales(site, page.id);
  const checking = site.input.target !== null;
  const panels = locales.map((locale) => {
    const result = checking ? pageResult(site, page.id, locale, DEFAULT_STATE) : null;
    const pair = checking
      ? `${captureOf(site, "reference", page.id, locale, DEFAULT_STATE, 1, { result, side: "source", ids: locale })}${captureOf(site, "target", page.id, locale, DEFAULT_STATE, 1, { result, side: "target", ids: locale })}`
      : captureOf(site, "reference", page.id, locale, DEFAULT_STATE, 1);
    const compared = checking ? `${findingsBlock(result, { ids: locale })}${rawDiffs(site, page.id, locale)}` : "";
    return { locale, html: `<div class="parity-pair">${pair}</div>${compared}${otherStates(site, page.id, locale)}` };
  });
  const heading = ariaHeading(path.join(site.data, "reference", "pages", page.id, locales[0] ?? "en", DEFAULT_STATE, "aria.yml"));
  const rows: [string, string][] = [
    ["Reference page", `<code>${esc(page.referencePath)}</code>`],
    ["Target page", `<code>${esc(page.targetPath)}</code>`]
  ];
  if (page.listType) {
    rows.push(["List type", `<code>${esc(page.listType)}</code>`]);
  }
  if (page.tickets?.length) {
    rows.push(["Tickets", page.tickets.map(esc).join(", ")]);
  }
  const back = area === "lists" ? ["lists.html", "All list pages"] : ["pages.html", "All pages"];
  layout(site, {
    file: `${area}/${fileName(page.id)}.html`,
    depth: 1,
    active: `${area}.html`,
    title: page.description ?? page.id,
    body: `<a href="../${back[0]}" class="govuk-back-link">${back[1]}</a>
    <span class="govuk-caption-l">${area === "lists" ? "List page" : "Page"} · ${esc(page.id)}</span><h1 class="govuk-heading-l parity-break">${esc(page.description ?? page.id)}</h1>
    ${heading ? `<p class="govuk-body">${esc(heading)}</p>` : ""}
    ${summaryList(rows)}
    ${tabs(panels)}`
  });
  return locales;
}

function writePageArea(site: Site, area: Area): void {
  const pages = site.input.pages.filter((page) => (page.listType !== undefined) === (area === "lists"));
  if (!pages.length) {
    return;
  }
  const checking = site.input.target !== null;
  const allLocales = new Set<string>();
  const rows = pages.map((page) => ({ page, locales: writePage(site, area, page) }));
  for (const { locales } of rows) {
    for (const locale of locales) {
      allLocales.add(locale);
    }
  }
  const columns = [...allLocales].sort(byLocale);
  const cell = (page: ReportPage, locale: string, locales: string[]) => {
    if (!locales.includes(locale)) {
      return `<td class="govuk-table__cell">${tag("not captured", "grey")}</td>`;
    }
    return `<td class="govuk-table__cell">${checking ? verdictTag(pageResult(site, page.id, locale, DEFAULT_STATE)) : tag("recorded", "blue")}</td>`;
  };
  const body = rows
    .map(({ page, locales }) => {
      const href = `${area}/${fileName(page.id)}.html`;
      const thumb = `data/reference/pages/${encodeURIComponent(page.id)}/${locales[0] ?? "en"}/${DEFAULT_STATE}/page.png`;
      return `<tr class="govuk-table__row">
    <td class="govuk-table__cell"><a class="govuk-link parity-break" href="${href}">${esc(page.description ?? page.id)}</a>${page.listType ? `<br><code>${esc(page.listType)}</code>` : ""}</td>
    <td class="govuk-table__cell"><code>${esc(page.referencePath)}</code></td>
    <td class="govuk-table__cell"><code>${esc(page.targetPath)}</code></td>
    ${columns.map((locale) => cell(page, locale, locales)).join("")}
    <td class="govuk-table__cell"><a href="${href}"><img class="parity-thumb" src="${thumb}" alt="" loading="lazy"></a></td></tr>`;
    })
    .join("");
  const title = area === "lists" ? "List pages" : "Other pages";
  const intro =
    area === "lists"
      ? "The pages that show a list, each captured on both services from the same seeded data."
      : "The other pages, each captured on both services as the user it is viewed as.";
  layout(site, {
    file: `${area}.html`,
    active: `${area}.html`,
    title,
    body: `<h1 class="govuk-heading-l">${title}</h1>
  <p class="govuk-body">${intro}${checking ? " Each is compared after removing known noise, such as seeded IDs and dates." : ""}</p>
  ${filterBox(`${area}-table`, "page, path or list type")}
  <table class="govuk-table" id="${area}-table"><thead class="govuk-table__head"><tr class="govuk-table__row">
    <th class="govuk-table__header">Page</th><th class="govuk-table__header">Reference path</th><th class="govuk-table__header">Target path</th>
    ${columns.map((locale) => `<th class="govuk-table__header">${esc(LOCALE_NAMES[locale] ?? locale)}</th>`).join("")}<th class="govuk-table__header">Preview</th>
  </tr></thead><tbody class="govuk-table__body">${body}</tbody></table>`
  });
}

// ---------- journeys ----------

interface JourneyStepRecord {
  step: string;
  path: string;
  via: string | null;
  note: string | null;
  title: string;
  h1: string[];
}

interface JourneyRecord {
  description: string;
  viewAs: string | null;
  ok: boolean;
  error: string | null;
  steps: JourneyStepRecord[];
}

const JOURNEY_VERDICT: Readonly<Record<JourneyCompareResult["verdict"], [string, string]>> = {
  match: ["matches", "green"],
  differs: ["differs", "red"],
  "not-run": ["not run", "grey"]
};

const journeyResult = (site: Site, id: string, locale: string): JourneyCompareResult | null =>
  site.input.compare?.journeys?.results.find((r) => r.journey === id && r.locale === locale) ?? null;

function journeyVerdict(compared: JourneyCompareResult | null): string {
  if (!compared) {
    return "";
  }
  if (compared.verdict === "not-run") {
    return `<div class="govuk-inset-text">The target did not run this journey.</div>`;
  }
  if (compared.verdict === "match") {
    return `<div class="govuk-panel parity-outcome parity-outcome--ok"><p class="govuk-panel__body">The target matches the reference · every step reached in order, each page matching after normalisation</p></div>`;
  }
  const differing = compared.steps.filter((s) => s.source && s.target && s.verdict === "differs").length;
  const findings = compared.findings.map((f) => `<li><span class="parity-change">${change(f)}</span> ${esc(f.detail)}</li>`);
  if (differing) {
    findings.push(`<li>${differing} step ${plural(differing, "page differs", "pages differ")} from the reference: see each step below</li>`);
  }
  return `<div class="govuk-inset-text"><h3 class="govuk-heading-s">${tag("The target differs", "red")}</h3><ul class="govuk-list govuk-list--bullet">${findings.join("")}</ul></div>`;
}

function journeyCapture(site: Site, side: Side, id: string, locale: string, step: string, label: string, marking?: Marking): string {
  const rel = `${side}/journeys/${id}/${locale}/${step}`;
  return captureCard({ label, colour: SIDE[side].colour, dirOnDisk: path.join(site.data, rel), href: `data/${rel}`, depth: 1, marking });
}

/**
 * The target's capture of the checkpoint a reference step reached, with how its page compares. The
 * reference's steps are thumbnails, so only the target's screenshot is marked.
 */
function targetStep(site: Site, id: string, locale: string, pair: JourneyCompareResult["steps"][number] | undefined, number: number): string {
  if (!site.input.compare?.journeys || !pair) {
    return "";
  }
  if (!pair.target) {
    return `<p class="govuk-body-s">${tag(SIDE.target.label, SIDE.target.colour)} did not reach this step</p>`;
  }
  const result = site.input.compare.journeys.pages.results.find((r) => r.id === id && r.locale === locale && r.state === pair.name) ?? null;
  const ids = `${locale}-step${number}`;
  return `<details class="govuk-details parity-pages"><summary class="govuk-details__summary"><span class="govuk-details__summary-text">Target: ${esc(pair.target.path)}</span></summary><div class="govuk-details__text">${verdictTag(result)}
    ${journeyCapture(site, "target", id, locale, pair.target.step, SIDE.target.label, { result, side: "target", ids, sides: ["target"] })}
    ${findingsBlock(result, { ids, sides: ["target"] })}</div></details>`;
}

function stepItem(site: Site, id: string, locale: string, step: JourneyStepRecord, index: number): string {
  const base = `../data/reference/journeys/${encodeURIComponent(id)}/${locale}/${step.step}`;
  const note = step.note
    ? `<div class="govuk-warning-text parity-note"><span class="govuk-warning-text__icon" aria-hidden="true">!</span><strong class="govuk-warning-text__text">${esc(step.note)}</strong></div>`
    : "";
  const pair = journeyResult(site, id, locale)?.steps.find((p) => p.source?.step === step.step);
  return `<li class="parity-step">
        <div class="parity-step__number">${index + 1}</div>
        <div class="parity-step__body">
          <p class="parity-step__via">${esc(step.via ?? "Start")}</p>
          <div class="parity-step__card">
            <a href="${base}/page.png" class="parity-step__shot"><img src="${base}/page.png" alt="${esc(step.step)}" loading="lazy"></a>
            <div>
              <h3 class="govuk-heading-s">${esc(step.h1[0] || step.title || step.step)}</h3>
              <p class="govuk-body-s"><code>${esc(step.path)}</code></p>
              ${note}
              <p class="govuk-body-s parity-files">${["aria.yml", "text.txt", "axe.json", "meta.json"].map((file) => `<a class="govuk-link" href="${base}/${file}">${file}</a>`).join(" · ")}</p>
            </div>
          </div>
          ${targetStep(site, id, locale, pair, index + 1)}
        </div></li>`;
}

/** Checkpoints the target reached that the reference did not. */
function targetOnlySteps(site: Site, id: string, locale: string, compared: JourneyCompareResult | null): string {
  const extra = compared?.steps.filter((pair) => pair.target && !pair.source) ?? [];
  if (!extra.length) {
    return "";
  }
  const items = extra.map((pair) => `<li>${journeyCapture(site, "target", id, locale, pair.target?.step ?? "", `Target: ${pair.name}`)}</li>`).join("");
  return `<h2 class="govuk-heading-m">Only in the target</h2><ul class="govuk-list">${items}</ul>`;
}

function writeJourneys(site: Site): void {
  if (!site.input.journeys.length) {
    return;
  }
  const checking = site.input.target !== null;
  const rows = site.input.journeys.map((journey) => {
    const dir = path.join(site.data, "reference", "journeys", journey.id);
    const records = subdirectories(dir)
      .sort(byLocale)
      .map((locale) => ({ locale, record: readJson<JourneyRecord>(path.join(dir, locale, "journey.json")) }))
      .filter((entry): entry is { locale: string; record: JourneyRecord } => entry.record !== null);
    const panels = records.map(({ locale, record }) => {
      const video = existsSync(path.join(dir, locale, "video.webm"))
        ? `<video class="parity-video" controls preload="metadata" src="../data/reference/journeys/${encodeURIComponent(journey.id)}/${locale}/video.webm"></video>`
        : "";
      const outcome = record.ok
        ? `<div class="govuk-panel parity-outcome parity-outcome--ok"><p class="govuk-panel__body">The reference completed it · ${record.steps.length} steps</p></div>`
        : `<div class="govuk-error-summary" data-module="govuk-error-summary"><div role="alert"><h2 class="govuk-error-summary__title">The reference stopped after ${record.steps.length} steps</h2><div class="govuk-error-summary__body"><pre class="parity-error">${esc(record.error)}</pre></div></div></div>`;
      const compared = journeyResult(site, journey.id, locale);
      const steps = record.steps.map((step, index) => stepItem(site, journey.id, locale, step, index)).join("");
      return {
        locale,
        html: `${outcome}${journeyVerdict(compared)}${video}<ol class="parity-steps">${steps}</ol>${targetOnlySteps(site, journey.id, locale, compared)}`
      };
    });
    const viewAs = records[0]?.record.viewAs ?? null;
    layout(site, {
      file: `journeys/${fileName(journey.id)}.html`,
      depth: 1,
      active: "journeys.html",
      title: journey.id,
      body: `<a href="../journeys.html" class="govuk-back-link">All journeys</a>
    <span class="govuk-caption-l">Journey · ${viewAs ? `signed in as ${esc(viewAs)}` : "signed out"}</span><h1 class="govuk-heading-l">${esc(journey.id)}</h1>
    <p class="govuk-body-l">${esc(journey.description)}</p>
    ${tabs(panels)}`
    });
    return { journey, records, viewAs };
  });
  const columns = [...new Set(rows.flatMap(({ records }) => records.map((r) => r.locale)))].sort(byLocale);
  const cell = (id: string, records: { locale: string; record: JourneyRecord }[], locale: string) => {
    const record = records.find((r) => r.locale === locale)?.record;
    const compared = checking ? journeyResult(site, id, locale) : null;
    let ran = tag("not run", "grey");
    if (record) {
      ran = record.ok ? tag(`${record.steps.length} steps`, "green") : tag("stopped", "red");
    }
    const verdict = compared ? `<br>${tag(`Target ${JOURNEY_VERDICT[compared.verdict][0]}`, JOURNEY_VERDICT[compared.verdict][1])}` : "";
    return `<td class="govuk-table__cell">${ran}${verdict}</td>`;
  };
  const body = rows
    .map(
      ({ journey, records, viewAs }) => `<tr class="govuk-table__row">
    <td class="govuk-table__cell"><a class="govuk-link" href="journeys/${fileName(journey.id)}.html">${esc(journey.id)}</a></td>
    <td class="govuk-table__cell">${esc(journey.description)}</td>
    <td class="govuk-table__cell">${tag(viewAs ?? "signed out", "grey")}</td>${columns.map((locale) => cell(journey.id, records, locale)).join("")}</tr>`
    )
    .join("");
  layout(site, {
    file: "journeys.html",
    active: "journeys.html",
    title: "Journeys",
    body: `<h1 class="govuk-heading-l">Journeys</h1>
  <p class="govuk-body">The user flows the run played, each step captured like a page, with a video of the whole journey.${checking ? " The target's run is compared step by step: the steps reached, their order, the page each lands on, and each step's page." : ""}</p>
  ${filterBox("journeys-table", "journey or description")}
  <table class="govuk-table" id="journeys-table"><thead class="govuk-table__head"><tr class="govuk-table__row">
    <th class="govuk-table__header">Journey</th><th class="govuk-table__header">What it does</th><th class="govuk-table__header">Signed in as</th>
    ${columns.map((locale) => `<th class="govuk-table__header">${esc(LOCALE_NAMES[locale] ?? locale)}</th>`).join("")}
  </tr></thead><tbody class="govuk-table__body">${body}</tbody></table>`
  });
}

// ---------- files ----------

const FILE_GROUPS = [
  {
    file: "pdfs.html",
    dir: "pdfs",
    title: "PDF files",
    back: "All PDF files",
    kinds: ["pdf", "pdf-welsh"],
    intro:
      "Each service's PDF. PDFs are styled differently by design, so only their text is compared, in reading order: line breaks, page breaks and words a table only reads out in another order are ignored. Each file's page shows the two services' pages side by side, to look at; what they show is not compared."
  },
  {
    file: "excel.html",
    dir: "excel",
    title: "Excel files",
    back: "All Excel files",
    kinds: ["excel"],
    intro:
      "Each service's Excel file. Every sheet, cell and merged range is compared, but not fonts or column widths. Each file's page shows the two services' sheets side by side, with the cells that differ marked."
  }
] as const;

const KIND: Readonly<Record<string, string>> = { pdf: "PDF", "pdf-welsh": "Welsh PDF", excel: "Excel" };

const FILE_VERDICT: Readonly<Record<FileCompareResult["verdict"], [string, string]>> = {
  match: ["Matches", "green"],
  differs: ["Differs", "red"],
  missing: ["The target has none", "orange"],
  extra: ["Only the target has one", "yellow"]
};

function fileDescription(site: Site, id: string): string {
  return site.input.files.find((file) => file.id === id)?.description ?? id;
}

function pageCount(result: FileCompareResult): string {
  if (result.source?.pages === undefined) {
    return "";
  }
  return `reference ${result.source.pages} ${plural(result.source.pages, "page", "pages")}, target ${result.target?.pages ?? 0}`;
}

function textLinks(result: FileCompareResult): string {
  if (result.kind === "excel" || result.verdict === "missing" || result.verdict === "extra") {
    return "";
  }
  const base = `../data/compare/files/${encodeURIComponent(result.id)}/${result.kind}`;
  return `<p class="govuk-body-s"><a class="govuk-link" href="${base}-source.txt">Reference text</a> · <a class="govuk-link" href="${base}-target.txt">Target text</a></p>`;
}

function writeComparedFiles(site: Site, summary: FileCompareSummary): void {
  const filesDir = path.join(site.data, "compare", "files");
  for (const group of FILE_GROUPS) {
    const results = summary.results.filter((r) => (group.kinds as readonly string[]).includes(r.kind));
    if (!results.length) {
      continue;
    }
    const pageOf = (r: FileCompareResult) => `${group.dir}/${fileName(r.kind === "pdf-welsh" ? `${r.id}-welsh` : r.id)}.html`;
    const count = (verdict: FileCompareResult["verdict"]) => results.filter((r) => r.verdict === verdict).length;
    for (const r of results) {
      const [label, colour] = FILE_VERDICT[r.verdict];
      let onlyOne = "";
      if (r.verdict === "missing") {
        onlyOne = '<p class="govuk-body">The reference made this file and the target did not, so there is nothing to compare it with.</p>';
      } else if (r.verdict === "extra") {
        onlyOne = '<p class="govuk-body">The target made this file and the reference did not, so there is nothing to compare it with.</p>';
      }
      let sideBySide = "";
      const sheets =
        r.kind === "excel"
          ? readJson<{ source: SheetContent | null; target: SheetContent | null; differing: string[] }[]>(path.join(filesDir, r.id, "excel-sheets.json"))
          : null;
      if (sheets) {
        sideBySide = `<h2 class="govuk-heading-m">Sheets side by side</h2>${sheets.map(sheetPair).join("")}`;
      } else if (r.kind !== "excel") {
        const pages = pdfPagePairs(filesDir, r, "../");
        sideBySide = pages ? `<h2 class="govuk-heading-m">Pages side by side</h2>${pages}` : "";
      }
      let differences = "";
      if (r.findings.length) {
        differences = `<h2 class="govuk-heading-m">${r.findings.length} ${plural(r.findings.length, "difference", "differences")}</h2>${findingList(r.findings)}`;
      } else if (r.verdict === "match") {
        differences = '<p class="govuk-body">No differences.</p>';
      }
      layout(site, {
        file: pageOf(r),
        depth: 1,
        active: group.file,
        title: `${fileDescription(site, r.id)} (${KIND[r.kind] ?? r.kind})`,
        body: `<a href="../${group.file}" class="govuk-back-link">${group.back}</a>
  <h1 class="govuk-heading-l">${esc(fileDescription(site, r.id))} <span class="govuk-caption-m">${esc(KIND[r.kind] ?? r.kind)}</span></h1>
  <p class="govuk-body">${tag(label, colour)} <span class="govuk-hint parity-inline-hint">${esc(pageCount(r))}</span></p>
  ${onlyOne}${textLinks(r)}${differences}${sideBySide}`
      });
    }
    const rows = results
      .map((r) => {
        const [label, colour] = FILE_VERDICT[r.verdict];
        const detail = r.findings.length ? `${r.findings.length} ${plural(r.findings.length, "difference", "differences")}` : "";
        return `<tr class="govuk-table__row"><td class="govuk-table__cell"><a class="govuk-link parity-break" href="${pageOf(r)}">${esc(fileDescription(site, r.id))}</a></td><td class="govuk-table__cell">${esc(KIND[r.kind] ?? r.kind)}</td><td class="govuk-table__cell">${tag(label, colour)} <span class="govuk-hint parity-inline-hint">${esc(pageCount(r))}</span></td><td class="govuk-table__cell">${detail}</td></tr>`;
      })
      .join("");
    const tableId = `${group.dir}-files-table`;
    layout(site, {
      file: group.file,
      active: group.file,
      title: group.title,
      body: `<h1 class="govuk-heading-l">${group.title}</h1>
  <p class="govuk-body">${group.intro}</p>
  <div class="parity-stats">${statCard(results.length, "files compared")}${statCard(count("match"), "match")}${statCard(count("differs"), "differ")}${statCard(count("missing"), "the target did not make")}${statCard(count("extra"), "only the target made")}</div>
  ${filterBox(tableId, "file or result")}
  <table class="govuk-table" id="${tableId}"><thead class="govuk-table__head"><tr class="govuk-table__row"><th class="govuk-table__header">File</th><th class="govuk-table__header">Kind</th><th class="govuk-table__header">Result</th><th class="govuk-table__header">Differences</th></tr></thead>
  <tbody class="govuk-table__body">${rows}</tbody></table>`
    });
  }
}

/** A baseline's files: what the reference made, to download, with no comparison. */
function writeRecordedFiles(site: Site): void {
  const entries = readLines<FileEntry>(path.join(site.data, "reference", "files", "index.jsonl"));
  for (const group of FILE_GROUPS) {
    const wanted = site.input.files.filter((file) => (group.kinds as readonly string[]).includes(file.kind));
    if (!wanted.length) {
      continue;
    }
    const rows = wanted
      .map((file) => {
        const entry = entries.find((e) => e.id === file.id && e.kind === file.kind);
        const link = entry
          ? `<a class="govuk-link" href="data/reference/files/${entry.file.split("/").map(encodeURIComponent).join("/")}">Download</a> <span class="govuk-hint parity-inline-hint">${entry.bytes} bytes</span>`
          : tag("not recorded", "grey");
        return `<tr class="govuk-table__row"><td class="govuk-table__cell">${esc(file.description ?? file.id)}</td><td class="govuk-table__cell">${esc(KIND[file.kind] ?? file.kind)}</td><td class="govuk-table__cell">${link}</td></tr>`;
      })
      .join("");
    layout(site, {
      file: group.file,
      active: group.file,
      title: group.title,
      body: `<h1 class="govuk-heading-l">${group.title}</h1>
  <p class="govuk-body">The files the reference made, which later checks compare the target's with.</p>
  <table class="govuk-table"><thead class="govuk-table__head"><tr class="govuk-table__row"><th class="govuk-table__header">File</th><th class="govuk-table__header">Kind</th><th class="govuk-table__header">Recorded</th></tr></thead>
  <tbody class="govuk-table__body">${rows}</tbody></table>`
    });
  }
}

// ---------- comparison ----------

/** Where a finding's "<id> <locale>" leads: a list page, another page or a journey. */
function findingLink(site: Site, page: string, journeys: boolean): string {
  const [id = "", locale = ""] = page.split(" ");
  let file = `pages/${fileName(id)}.html#tab-${locale}`;
  if (journeys) {
    file = `journeys/${fileName(id)}.html#tab-${locale}`;
  } else if (site.listIds.has(id)) {
    file = `lists/${fileName(id)}.html#tab-${locale}`;
  }
  return `<a class="govuk-link" href="${esc(file)}">${esc(page)}</a>`;
}

function patternRows(site: Site, patterns: readonly Pattern[], journeys: boolean): { wide: string; narrow: string; narrowCount: number } {
  const finding = (p: Pattern) => `<span class="parity-change">${change(p)}</span> ${esc(p.detail)}`;
  const wide = patterns
    .filter((p) => p.pages.length >= WIDE)
    .map(
      (p) => `<tr class="govuk-table__row">
      <td class="govuk-table__cell parity-count">${p.pages.length}</td>
      <td class="govuk-table__cell">${categoryTag(p.category)}</td>
      <td class="govuk-table__cell">${finding(p)}
        <details class="govuk-details parity-pages"><summary class="govuk-details__summary"><span class="govuk-details__summary-text">Pages</span></summary><div class="govuk-details__text">${p.pages.map((page) => findingLink(site, page, journeys)).join(", ")}</div></details></td></tr>`
    )
    .join("");
  const narrowPatterns = patterns.filter((p) => p.pages.length < WIDE);
  const narrow = narrowPatterns
    .map(
      (p) =>
        `<tr class="govuk-table__row"><td class="govuk-table__cell">${p.pages.length}</td><td class="govuk-table__cell">${categoryTag(p.category)}</td><td class="govuk-table__cell">${finding(p)} <span class="govuk-hint parity-inline-hint">(${p.pages.map((page) => findingLink(site, page, journeys)).join(", ")})</span></td></tr>`
    )
    .join("");
  return { wide, narrow, narrowCount: narrowPatterns.length };
}

function comparisonSection(site: Site, title: string, summary: CompareSummary, journeys: boolean, id: string): string {
  const compared = summary.results.filter((r) => r.verdict !== "not-captured");
  // Counted as pages: a page matches only if every language and state of it matches
  const comparedIds = new Set(compared.map((r) => r.id));
  const matching = [...comparedIds].filter((page) => compared.filter((r) => r.id === page).every((r) => r.verdict === "match")).length;
  const notCompared = new Set(summary.results.filter((r) => r.verdict === "not-captured" && !comparedIds.has(r.id)).map((r) => r.id));
  const byCategory = groupBy(
    compared.flatMap((r) => r.findings.filter((f) => !NOT_DECIDING.has(f.category))),
    (f) => f.category
  ).sort((a, b) => b[1].length - a[1].length || byCodePoint(a[0], b[0]));
  const { wide, narrow, narrowCount } = patternRows(site, summary.patterns, journeys);
  const unit = journeys ? ["journey", "journeys"] : ["page", "pages"];
  const smaller = narrowCount
    ? `<details class="govuk-details"><summary class="govuk-details__summary"><span class="govuk-details__summary-text">${narrowCount} smaller ${plural(narrowCount, "pattern", "patterns")} (fewer than ${WIDE} pages)</span></summary><div class="govuk-details__text"><table class="govuk-table"><tbody class="govuk-table__body">${narrow}</tbody></table></div></details>`
    : "";
  return `<h2 class="govuk-heading-l">${esc(title)}</h2>
    <div class="parity-stats">
      ${statCard(comparedIds.size, `${plural(comparedIds.size, unit[0] as string, unit[1] as string)} compared`, `${compared.length} ${plural(compared.length, "pair", "pairs")}`)}
      ${statCard(matching, "match the reference", "in every language, after normalisation")}
      ${statCard(comparedIds.size - matching, "differ", `${compared.reduce((sum, r) => sum + differenceCount(r), 0)} findings`)}
      ${statCard(notCompared.size, "not compared", "one of the services did not capture it")}
    </div>
    <h3 class="govuk-heading-m">Findings by category</h3>
    <p class="govuk-body">${byCategory.length ? byCategory.map(([category, items]) => `${categoryTag(category)} ${items.length}`).join(" &nbsp; ") : "None."}</p>
    <h3 class="govuk-heading-m">Patterns across ${WIDE} or more pages</h3>
    <p class="govuk-body">The same finding on several pages usually has one cause, such as a shared template or locale setting, so these are the places to start.</p>
    ${filterBox(`patterns-${id}`, "category, change or detail")}
    <table class="govuk-table" id="patterns-${id}"><thead class="govuk-table__head"><tr class="govuk-table__row"><th class="govuk-table__header">Pages</th><th class="govuk-table__header">Category</th><th class="govuk-table__header">Finding</th></tr></thead>
    <tbody class="govuk-table__body">${wide}</tbody></table>
    ${smaller}`;
}

function writeComparison(site: Site): void {
  const compared = site.input.compare;
  if (!site.has.comparison || !compared) {
    return;
  }
  const sections = [
    compared.pages ? comparisonSection(site, "Pages", compared.pages, false, "pages") : "",
    compared.journeys ? comparisonSection(site, "Journey steps", compared.journeys.pages, true, "journeys") : ""
  ].join("");
  layout(site, {
    file: "comparison.html",
    active: "comparison.html",
    title: "Comparison",
    body: `<h1 class="govuk-heading-xl">The target against the reference</h1>
    <p class="govuk-body">Each finding is a structural difference left after removing known noise: IDs and dates from seeding, quote styles, live-region announcements and link hosts.</p>
    ${sections}`
  });
}

// ---------- accessibility ----------

function accessibilityArea(site: Site, label: string, patterns: readonly AccessibilityPattern[], journeys: boolean, id: string): string {
  if (!patterns.length) {
    return `<h2 class="govuk-heading-m">${esc(label)}</h2><p class="govuk-body">No accessibility issues found.</p>`;
  }
  const pagesOf = (list: readonly AccessibilityPattern[]) => new Set(list.flatMap((p) => p.pages)).size;
  const byCheck = groupBy(patterns, (p) => p.change).sort((a, b) => pagesOf(b[1]) - pagesOf(a[1]) || byCodePoint(a[0], b[0]));
  const rows = byCheck
    .map(([check, list]) => {
      const details = list
        .map(
          (p) =>
            `<li>${esc(p.detail)}<details class="govuk-details parity-pages"><summary class="govuk-details__summary"><span class="govuk-details__summary-text">${p.pages.length} ${plural(p.pages.length, "page", "pages")}</span></summary><div class="govuk-details__text">${p.pages.map((page) => findingLink(site, page, journeys)).join(", ")}</div></details></li>`
        )
        .join("");
      return `<tr class="govuk-table__row"><td class="govuk-table__cell parity-count">${pagesOf(list)}</td><td class="govuk-table__cell"><span class="parity-change">${esc(check.replaceAll("-", " "))}</span><br><span class="govuk-hint parity-inline-hint">${esc(list[0]?.wcag ?? "")}</span></td><td class="govuk-table__cell"><ul class="govuk-list parity-findings">${details}</ul></td></tr>`;
    })
    .join("");
  return `<h2 class="govuk-heading-m">${esc(label)}</h2>
      ${filterBox(`accessibility-${id}`, "check or finding")}
      <table class="govuk-table" id="accessibility-${id}"><thead class="govuk-table__head"><tr class="govuk-table__row"><th class="govuk-table__header">Pages</th><th class="govuk-table__header">Check</th><th class="govuk-table__header">Findings</th></tr></thead>
      <tbody class="govuk-table__body">${rows}</tbody></table>`;
}

/** The patterns whose pages are in one area, keeping only those pages. */
function patternsIn(patterns: readonly AccessibilityPattern[], keep: (id: string) => boolean): AccessibilityPattern[] {
  return patterns.map((p) => ({ ...p, pages: p.pages.filter((page) => keep(page.split(" ")[0] ?? "")) })).filter((p) => p.pages.length > 0);
}

function writeAccessibility(site: Site): void {
  const compared = site.input.compare;
  if (!site.has.accessibility || !compared) {
    return;
  }
  const pagePatterns = compared.pages?.accessibilityPatterns;
  const areas = [
    pagePatterns && site.has.lists
      ? accessibilityArea(
          site,
          "List pages",
          patternsIn(pagePatterns, (id) => site.listIds.has(id)),
          false,
          "lists"
        )
      : "",
    pagePatterns && site.has.pages
      ? accessibilityArea(
          site,
          "Other pages",
          patternsIn(pagePatterns, (id) => !site.listIds.has(id)),
          false,
          "pages"
        )
      : "",
    compared.journeys?.pages.accessibilityPatterns
      ? accessibilityArea(site, "Journey steps", compared.journeys.pages.accessibilityPatterns, true, "journeys")
      : ""
  ].join("");
  layout(site, {
    file: "accessibility.html",
    active: "accessibility.html",
    title: "Accessibility",
    body: `<h1 class="govuk-heading-l">Accessibility in the target</h1>
    <p class="govuk-body">Each of the target's pages checked on its own against WCAG 2.2: every axe result, including what axe could not decide, and checks axe does not make, such as visible text missing from a link's name, radios with no fieldset, links that go nowhere, error summaries that do not move focus and pages that do not reflow. Unlike the comparison, these include issues the reference has too. They do not replace testing with assistive technology.</p>
    ${areas}`
  });
}

// ---------- overview ----------

function aboutList(site: Site): string {
  const { input } = site;
  const rows: [string, string][] = [["Reference", `<code>${esc(input.reference.url)}</code>`]];
  if (input.target) {
    rows.push(["Target", `<code>${esc(input.target.url)}</code>`]);
  }
  rows.push(["Scope", esc(input.about.scope)], ["Written", esc(input.about.generatedAt)]);
  if (input.about.baselineRecordedAt) {
    rows.push(["Baseline recorded", esc(input.about.baselineRecordedAt)]);
  }
  return summaryList(rows);
}

function referenceAxeCount(site: Site): number {
  return site.input.pages.reduce(
    (sum, page) => sum + axeSummary(path.join(site.data, "reference", "pages", page.id, "en", DEFAULT_STATE, "axe.json")).count,
    0
  );
}

function writeOverview(site: Site): void {
  const { input } = site;
  const reference = hostOf(input.reference.url);
  if (input.kind === "baseline" || !input.target) {
    layout(site, {
      file: "index.html",
      active: "index.html",
      title: "Overview",
      body: `<span class="govuk-caption-xl">Baseline</span><h1 class="govuk-heading-xl">${esc(input.title)}</h1>
  <p class="govuk-body-l">What ${esc(reference)} shows, recorded as the baseline later checks compare the target with.</p>
  <div class="parity-stats">
    ${statCard(input.pages.length, plural(input.pages.length, "page", "pages"))}
    ${statCard(input.journeys.length, plural(input.journeys.length, "journey", "journeys"))}
    ${statCard(input.files.length, plural(input.files.length, "file", "files"))}
    ${statCard(referenceAxeCount(site), "axe violations", "on the reference's pages, in English")}
  </div>
  ${aboutList(site)}`
    });
    return;
  }
  const compared = input.compare;
  const differingPages = new Set(compared?.pages?.results.filter((r) => r.verdict === "differs" && differenceCount(r) > 0).map((r) => r.id) ?? []).size;
  const differingJourneys = compared?.journeys?.results.filter((r) => r.verdict !== "match").length ?? 0;
  const differingFiles = compared?.files?.results.filter((r) => r.verdict !== "match").length ?? 0;
  const differs = differingPages + differingJourneys + differingFiles > 0;
  const verdict = differs
    ? `<div class="govuk-inset-text"><h2 class="govuk-heading-m">${tag("The target differs", "red")}</h2><p class="govuk-body">${differingPages} ${plural(differingPages, "page", "pages")}, ${differingJourneys} ${plural(differingJourneys, "journey", "journeys")} and ${differingFiles} ${plural(differingFiles, "file", "files")} differ from the reference.</p></div>`
    : `<div class="govuk-panel parity-outcome parity-outcome--ok"><p class="govuk-panel__body">The target matches the reference after normalisation</p></div>`;
  const pageTotals = compared?.pages?.totals;
  const journeyTotals = compared?.journeys?.totals;
  const fileTotals = compared?.files?.totals;
  layout(site, {
    file: "index.html",
    active: "index.html",
    title: "Overview",
    body: `<span class="govuk-caption-xl">Check</span><h1 class="govuk-heading-xl">${esc(input.title)}</h1>
  <p class="govuk-body-l">${esc(hostOf(input.target.url))} compared with the baseline recorded from ${esc(reference)}, page by page, journey by journey and file by file.</p>
  ${verdict}
  <div class="parity-stats">
    ${pageTotals ? statCard(pageTotals.pairs, "page pairs compared", `${pageTotals.match} match, ${pageTotals.differs} differ, ${pageTotals.notCaptured} not captured`) : ""}
    ${journeyTotals ? statCard(journeyTotals.runs, "journey runs compared", `${journeyTotals.match} match, ${journeyTotals.differs} differ, ${journeyTotals.notRun} not run`) : ""}
    ${fileTotals ? statCard(fileTotals.files, "files compared", `${fileTotals.match} match, ${fileTotals.differs} differ, ${fileTotals.missing} missing, ${fileTotals.extra} extra`) : ""}
    ${pageTotals?.accessibility === undefined ? "" : statCard(pageTotals.accessibility, "accessibility issues", "on the target's own pages")}
  </div>
  ${aboutList(site)}
  <h2 class="govuk-heading-m">How to read this</h2>
  <ul class="govuk-list govuk-list--bullet">
    <li><a class="govuk-link" href="comparison.html">Comparison</a> summarises the findings and the patterns that repeat across pages, which are the places to start.</li>
    <li>Each page, journey and file has a page of its own with the two services side by side and what differs between them.</li>
    <li>Differences are what is left after removing known noise. Whether each is intended is for the team to decide.</li>
  </ul>`
  });
}

/** Writes the report into `input.out`, replacing what is there, and says how many HTML pages it wrote. */
export async function writeReport(input: ReportInput): Promise<{ pages: number }> {
  const data = scaffold(input);
  const views = new nunjucks.Environment(new nunjucks.FileSystemLoader([VIEWS, path.dirname(GOVUK)]), { autoescape: true });
  const site: Site = {
    input,
    data,
    has: sectionsOf(input),
    views,
    footer: footerMeta(input.about.baselineRecordedAt ? esc(input.about.baselineRecordedAt) : null),
    written: 0,
    listIds: new Set(input.pages.filter((page) => page.listType !== undefined).map((page) => page.id))
  };
  writePageArea(site, "lists");
  writePageArea(site, "pages");
  writeJourneys(site);
  if (input.compare?.files) {
    writeComparedFiles(site, input.compare.files);
  } else if (!input.target) {
    writeRecordedFiles(site);
  }
  writeComparison(site);
  writeAccessibility(site);
  writeOverview(site);
  return { pages: site.written };
}
