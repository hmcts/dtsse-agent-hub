import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CompareSummary, ReportFile, ReportPage } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Fixtures } from "./fixtures/fixtures.ts";
import { pageId } from "./fixtures/scope.ts";
import { NOT_FOUND_ID, NOT_FOUND_PATH, parseVariant } from "./fixtures/variants.ts";
import { type FlowResult, readIndex } from "./flow.ts";

/**
 * What the report is given, from what a flow captured. The report shows a side's `pages/` and `files/`, and tells list
 * pages from other pages by whether they have a list type, so each side's lists and other pages are put together in
 * one `pages/`, and its generated files and downloads in one `files/`, each with one index. They are copied, not
 * linked, as the report copies the folders without following links.
 */

export async function reportSides(result: FlowResult, dir: string): Promise<{ reference: string; target: string | null }> {
  await rm(dir, { recursive: true, force: true });
  const reference = await stageSide(result.reference, path.join(dir, "reference"));
  const target = result.target === null ? null : await stageSide(result.target, path.join(dir, "target"));
  return { reference, target };
}

async function stageSide(from: string, to: string): Promise<string> {
  await merge([path.join(from, "lists"), path.join(from, "pages")], path.join(to, "pages"));
  await merge([path.join(from, "files"), path.join(from, "downloads")], path.join(to, "files"));
  return to;
}

async function merge(sources: string[], to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  const lines: string[] = [];
  for (const source of sources) {
    await cp(source, to, { recursive: true, filter: (file) => path.basename(file) !== "index.jsonl" }).catch(() => undefined);
    lines.push(...(await readIndex<unknown>(path.join(source, "index.jsonl"))).map((entry) => JSON.stringify(entry)));
  }
  await writeFile(path.join(to, "index.jsonl"), lines.map((line) => `${line}\n`).join(""));
}

/** The report's list of what was captured: list pages with their list type, other pages by their pip and CaTH paths. */
export function reportPages(fixtures: Fixtures, ids: FlowResult["ids"]): ReportPage[] {
  const lists = ids.lists.flatMap((id): ReportPage[] => {
    const { base, viewAs } = parseVariant(id);
    const publication = fixtures.manifest.publications.find((p) => p.id === base);
    if (!publication) {
      return [];
    }
    return [
      {
        id,
        description: `${publication.listType} (${publication.format})${viewAs ? ` as ${viewAs}` : ""}`,
        listType: publication.cathListType ?? publication.listType,
        referencePath: publication.paths.pip,
        targetPath: publication.paths.cath ?? "/summary-of-publications"
      }
    ];
  });
  const pages = ids.pages.map((id): ReportPage => {
    const { base, viewAs } = parseVariant(id);
    const as = viewAs ? ` as ${viewAs}` : "";
    if (base === NOT_FOUND_ID) {
      return { id, description: `An address neither service has${as}`, referencePath: NOT_FOUND_PATH, targetPath: NOT_FOUND_PATH };
    }
    const entry = fixtures.routeMap.find((route) => pageId(route.pip) === base);
    return {
      id,
      description: `${entry?.pip ?? base}${as}`,
      referencePath: entry?.pip ?? base,
      targetPath: entry?.cath ?? "not in CaTH"
    };
  });
  return [...lists, ...pages];
}

/**
 * The PDF and Excel files the reference made or answered with, for a baseline's report. Welsh PDFs, CSV files and
 * other downloads are recorded and compared, but the report lists only PDF and Excel files for a baseline.
 */
export async function reportFiles(reference: string): Promise<ReportFile[]> {
  const entries = await readIndex<{ id: string; kind: string }>(path.join(reference, "files/index.jsonl"));
  const seen = new Set<string>();
  return entries.flatMap((entry): ReportFile[] => {
    const key = `${entry.id}|${entry.kind}`;
    if ((entry.kind !== "pdf" && entry.kind !== "excel") || seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [{ id: entry.id, kind: entry.kind }];
  });
}

/** The check's list pages and other pages compared, as the one comparison of pages the report shows. */
export function mergeCompare(lists: CompareSummary | null, pages: CompareSummary | null): CompareSummary | null {
  if (!lists || !pages) {
    return lists ?? pages;
  }
  const accessibility =
    lists.accessibilityPatterns || pages.accessibilityPatterns ? [...(lists.accessibilityPatterns ?? []), ...(pages.accessibilityPatterns ?? [])] : undefined;
  const sum = (key: "pairs" | "match" | "differs" | "notCaptured") => lists.totals[key] + pages.totals[key];
  const a11y =
    lists.totals.accessibility === undefined && pages.totals.accessibility === undefined
      ? undefined
      : (lists.totals.accessibility ?? 0) + (pages.totals.accessibility ?? 0);
  return {
    source: path.dirname(lists.source),
    target: path.dirname(lists.target),
    comparedAt: pages.comparedAt,
    patterns: [...lists.patterns, ...pages.patterns],
    ...(accessibility ? { accessibilityPatterns: accessibility } : {}),
    totals: {
      pairs: sum("pairs"),
      match: sum("match"),
      differs: sum("differs"),
      notCaptured: sum("notCaptured"),
      ...(a11y === undefined ? {} : { accessibility: a11y })
    },
    results: [...lists.results, ...pages.results],
    ...(lists.targetOnly || pages.targetOnly ? { targetOnly: [...(lists.targetOnly ?? []), ...(pages.targetOnly ?? [])] } : {})
  };
}
