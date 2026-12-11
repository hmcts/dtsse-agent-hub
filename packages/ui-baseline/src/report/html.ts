import type { AccessibilityFinding } from "../compare/accessibility.ts";
import { type Finding, NOT_DECIDING, type PairResult } from "../compare/compare.ts";
import { diffSequences } from "../compare/sequence-diff.ts";
import { MARKS_KEY, type MarkSide, markedFindings, markNumber, type Numbering, notLocated } from "./marks.ts";

// The HTML the report's pages are built from. Everything a captured service said is escaped: it is
// other services' content, shown on a page of ours.

export function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

export const tag = (text: string, colour: string): string => `<strong class="govuk-tag govuk-tag--${colour}">${esc(text)}</strong>`;

export const change = (finding: { change: string }): string => esc(finding.change.replaceAll("-", " "));

const CATEGORY: Readonly<Record<string, [string, string]>> = {
  heading: ["Headings", "blue"],
  table: ["Tables", "purple"],
  form: ["Form controls", "pink"],
  button: ["Buttons", "turquoise"],
  link: ["Links", "turquoise"],
  text: ["Text", "grey"],
  page: ["Page", "light-blue"],
  "axe-new": ["Accessibility: new in the target", "red"],
  "axe-fixed": ["Accessibility: fixed in the target", "green"],
  "axe-inherited": ["Accessibility: inherited from the reference", "yellow"],
  "axe-not-compared": ["Accessibility: not compared", "grey"],
  frame: ["Header, banners and footer", "light-blue"]
};

export function categoryTag(category: string): string {
  const [label, colour] = CATEGORY[category] ?? [category, "grey"];
  return tag(label, colour);
}

/** As compare.ts: the findings that make a page differ, leaving out those that do not by themselves. */
export const differenceCount = (result: { findings: Finding[] }): number => result.findings.filter((f) => !NOT_DECIDING.has(f.category)).length;

/** A page or journey step's verdict, as a tag: matched, how many findings, or not compared. */
export function verdictTag(result: PairResult | null | undefined): string {
  if (!result || result.verdict === "not-captured") {
    return tag("not compared", "grey");
  }
  const count = differenceCount(result);
  if (count === 0) {
    return tag("match", "green");
  }
  return tag(`${count} ${plural(count, "finding", "findings")}`, count > 10 ? "red" : "orange");
}

export function statCard(value: number | string, label: string, detail = ""): string {
  return `<div class="parity-stat"><p class="parity-stat__number">${esc(value)}</p><p class="parity-stat__label">${esc(label)}</p>${detail ? `<p class="parity-stat__detail">${esc(detail)}</p>` : ""}</div>`;
}

export function filterBox(tableId: string, placeholder: string): string {
  return `<div class="govuk-form-group parity-filter"><label class="govuk-label" for="filter-${tableId}">Filter</label><input class="govuk-input govuk-!-width-one-half" id="filter-${tableId}" type="search" data-filter-for="${tableId}" placeholder="${esc(placeholder)}"></div>`;
}

/** Filters any table an input marked data-filter-for points at, as its text is typed. */
export const FILTER_SCRIPT = `document.querySelectorAll('[data-filter-for]').forEach(function (input) {
  var table = document.getElementById(input.getAttribute('data-filter-for'));
  input.addEventListener('input', function () {
    var q = input.value.toLowerCase();
    table.querySelectorAll('tbody tr').forEach(function (row) { row.hidden = q && row.textContent.toLowerCase().indexOf(q) === -1; });
  });
});`;

const CONTEXT_LINES = 2;

/**
 * The lines of `a` and `b` that differ, with a little of what is the same around them, as diff -u
 * marks them: "-" for the reference's, "+" for the target's and "@@" where lines are skipped. Empty
 * when they are the same; null when they are too different to diff.
 */
export function lineDiff(a: string, b: string): string[] | null {
  const runs = diffSequences(a.split("\n"), b.split("\n"));
  if (runs === null) {
    return null;
  }
  if (runs.every((run) => run.kind === "equal")) {
    return [];
  }
  const lines: string[] = [];
  for (const [index, run] of runs.entries()) {
    if (run.kind !== "equal") {
      lines.push(...run.items.map((item) => `${run.kind === "delete" ? "-" : "+"}${item}`));
      continue;
    }
    const before = index > 0 ? run.items.slice(0, CONTEXT_LINES) : [];
    const after = index < runs.length - 1 ? run.items.slice(-CONTEXT_LINES) : [];
    if (run.items.length > before.length + after.length) {
      lines.push(...before.map((item) => ` ${item}`), "@@", ...after.map((item) => ` ${item}`));
    } else {
      lines.push(...run.items.map((item) => ` ${item}`));
    }
  }
  return lines;
}

export function diffBlock(lines: readonly string[]): string {
  const kind = (line: string) => {
    if (line === "@@") {
      return "hunk";
    }
    if (line.startsWith("+")) {
      return "add";
    }
    return line.startsWith("-") ? "del" : "";
  };
  return `<pre class="parity-diff">${lines.map((line) => `<span class="${kind(line)}">${esc(line)}</span>`).join("\n")}</pre>`;
}

/** The changed lines of a diff, not counting its context. */
export const changedLineCount = (lines: readonly string[]): number => lines.filter((line) => line.startsWith("+") || line.startsWith("-")).length;

/** The target page's own accessibility issues, checked against WCAG on their own rather than against the reference. */
export function accessibilityBlock(findings: AccessibilityFinding[] | undefined): string {
  if (!findings) {
    return "";
  }
  if (!findings.length) {
    return `<p class="govuk-body-s">No accessibility issues found by the checks on the target's own page.</p>`;
  }
  const items = findings
    .map((f) => `<li><span class="parity-change">${change(f)}</span> ${esc(f.detail)} <span class="govuk-hint parity-inline-hint">(${esc(f.wcag)})</span></li>`)
    .join("");
  return `<h3 class="govuk-heading-s">${findings.length} accessibility ${plural(findings.length, "issue", "issues")} in the target</h3>
    <p class="govuk-body-s">Checked on the target's page alone, so these include issues the reference has too.</p>
    <ul class="govuk-list govuk-list--bullet parity-findings">${items}</ul>`;
}

function axeNotComparedBlock(result: PairResult): string {
  const missing = result.findings.find((f) => f.category === "axe-not-compared");
  return missing
    ? `<p class="govuk-body-s">${categoryTag("axe-not-compared")} ${esc(`${missing.detail} in the ${missing.change === "target" ? "target" : "reference"}`)}</p>`
    : "";
}

/** The header, banners and footer: the same on every page, so listed but not counted as the page differing. */
function frameBlock(result: PairResult, numbered: Numbering | null): string {
  const frame = result.findings.filter((f) => f.category === "frame");
  if (!frame.length) {
    return "";
  }
  return `<p class="govuk-body-s">${categoryTag("frame")} ${frame.map((f) => findingItem(f, numbered)).join("; ")}</p>`;
}

export function groupBy<T>(items: readonly T[], key: (item: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item)) ?? [];
    group.push(item);
    groups.set(key(item), group);
  }
  return [...groups];
}

/**
 * A finding as listed, with the number it is marked with on the screenshots, or a note that it could
 * not be found on them.
 */
function findingItem(finding: Finding, numbered: Numbering | null): string {
  const number = numbered ? markNumber(numbered.marked, finding) : null;
  const frameClass = finding.category === "frame" ? " parity-mark-number--frame" : "";
  const mark =
    numbered && number
      ? `<a class="parity-mark-number${frameClass}" id="finding-${esc(numbered.ids)}-${number}" href="#mark-${esc(numbered.ids)}-${number}"><span class="govuk-visually-hidden">Mark </span>${number}</a> `
      : "";
  const unplaced = numbered && notLocated(finding, numbered.sides) ? ` <span class="govuk-hint parity-inline-hint">(not located on the page)</span>` : "";
  return `${mark}<span class="parity-change">${change(finding)}</span> ${esc(finding.detail)}${unplaced}`;
}

export function differencesBlock(result: PairResult, numbered: Numbering | null = null): string {
  const differences = result.findings.filter((f) => !NOT_DECIDING.has(f.category));
  const inherited = result.findings.filter((f) => f.category === "axe-inherited");
  const after = `${axeNotComparedBlock(result)}${frameBlock(result, numbered)}`;
  if (!differences.length) {
    const note = inherited.length ? ` · ${inherited.length} accessibility ${plural(inherited.length, "issue", "issues")} inherited from the reference` : "";
    return `<div class="govuk-panel parity-outcome parity-outcome--ok"><p class="govuk-panel__body">Matches the reference after normalisation${note}</p></div>${after}`;
  }
  const rows = groupBy(differences, (f) => f.category)
    .map(([category, items]) => {
      const list = items.map((f) => `<li>${findingItem(f, numbered)}</li>`).join("");
      return `<tr class="govuk-table__row"><td class="govuk-table__cell parity-category">${categoryTag(category)}</td><td class="govuk-table__cell"><ul class="govuk-list parity-findings">${list}</ul></td></tr>`;
    })
    .join("");
  const inheritedLine = inherited.length
    ? `<p class="govuk-body-s">${categoryTag("axe-inherited")} ${inherited.map((f) => esc(f.detail.split(":")[0])).join(", ")}</p>`
    : "";
  return `<h3 class="govuk-heading-s">${differences.length} ${plural(differences.length, "finding", "findings")} after normalisation</h3>
    <table class="govuk-table parity-findings-table"><tbody class="govuk-table__body">${rows}</tbody></table>
    ${inheritedLine}${after}`;
}

/**
 * How a page pair compares: its differences and the target's own accessibility issues. `marking`,
 * when the pair's screenshots are drawn above with their marks (`ids` and `sides` as the cards have
 * them), numbers the findings to match.
 */
export function findingsBlock(result: PairResult | null | undefined, marking?: { ids: string; sides?: MarkSide[] }): string {
  if (!result) {
    return "";
  }
  if (result.verdict === "not-captured") {
    return `<div class="govuk-inset-text">Not compared: one of the services did not capture this page.</div>`;
  }
  const numbered = marking ? { ...marking, marked: markedFindings(result, marking.sides) } : null;
  const key = numbered?.marked.length ? `<p class="govuk-body-s parity-marks-key">${esc(MARKS_KEY)}</p>` : "";
  return `${key}${differencesBlock(result, numbered)}${accessibilityBlock(result.accessibility)}`;
}

export function findingList(findings: readonly Finding[]): string {
  return findings.length
    ? `<ul class="govuk-list govuk-list--bullet">${findings.map((f) => `<li><span class="parity-change">${change(f)}</span> ${esc(f.detail)}</li>`).join("")}</ul>`
    : "";
}
