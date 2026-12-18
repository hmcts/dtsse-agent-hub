import { createHash } from "node:crypto";
import type { AccessibilityFinding, CompareSummary, Finding } from "@hmcts-cft/ui-baseline/src/index.ts";
import { patternDetail } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Fixtures } from "../fixtures/fixtures.ts";
import { pageId } from "../fixtures/scope.ts";
import { parseVariant } from "../fixtures/variants.ts";

/**
 * What a check found, sorted into what one fix pull request covers: one list type, one other page, or the findings seen
 * on more than one of those, which have one cause (a shared template, layout or locale) and so are fixed once, in a pull
 * request of their own. Findings are keyed as the comparison groups them into patterns, so the same change on two pages
 * is one finding with both pages. The ids and slugs are the ones cath-service's ui-baseline-fix workflow reads back, so
 * they must not change shape: a finding's id is a hash of what it is, the same in every run.
 */

export const SHARED_TARGET = "shared";

export const AREAS = ["lists", "pages"] as const;
export type Area = (typeof AREAS)[number];

export interface FixFinding {
  id: string;
  area: Area;
  category: string;
  change: string;
  detail: string;
  wcag?: string;
  /** `<capture id> <locale>[ (<state>)]`, as the report names them. */
  pages: string[];
}

export interface FixTarget {
  /** A list type's name in CaTH, a page's CaTH route (pip's where CaTH has none), or `shared`. */
  id: string;
  kind: "list-type" | "page" | "shared";
  label: string;
  /** The name of its bundle, and the segment of its pull request's branch. */
  slug: string;
  paths: { pip: string | null; cath: string | null } | null;
  locales: string[];
  findings: FixFinding[];
}

export interface Compared {
  lists: CompareSummary | null;
  pages: CompareSummary | null;
}

type Catalogue = Pick<Fixtures, "manifest" | "routeMap">;
type Placed = Omit<FixFinding, "id" | "pages">;

export function fixTargets(compared: Compared, catalogue: Catalogue): FixTarget[] {
  const locate = locator(catalogue);
  const byKey = new Map<string, { finding: Placed; pages: Set<string>; targets: Set<string> }>();
  const targets = new Map<string, FixTarget>();

  for (const area of AREAS) {
    const summary = compared[area];
    if (!summary) {
      continue;
    }
    for (const result of [...summary.results, ...(summary.targetOnly ?? [])]) {
      const found = [
        ...("findings" in result && result.verdict === "differs" ? result.findings : [])
          .filter((finding) => finding.category !== "axe-inherited")
          .map((finding) => differenceOf(area, finding)),
        ...(result.accessibility ?? []).map((finding) => accessibilityOf(area, finding))
      ];
      if (!found.length) {
        continue;
      }
      const target = locate(result.id);
      const entry = targets.get(target.id) ?? { ...target, locales: [], findings: [] };
      if (!entry.locales.includes(result.locale)) {
        entry.locales.push(result.locale);
      }
      targets.set(target.id, entry);
      const page = pageLabel(result);
      for (const finding of found) {
        const key = findingKey(finding);
        const grouped = byKey.get(key) ?? { finding, pages: new Set<string>(), targets: new Set<string>() };
        grouped.pages.add(page);
        grouped.targets.add(target.id);
        byKey.set(key, grouped);
      }
    }
  }

  const shared: FixTarget = {
    id: SHARED_TARGET,
    kind: "shared",
    label: "Shared by several list types or pages",
    slug: SHARED_TARGET,
    paths: null,
    locales: [],
    findings: []
  };
  for (const [key, { finding, pages, targets: on }] of byKey) {
    const placed: FixFinding = { ...finding, id: findingId(key), pages: [...pages].sort(byCodePoint) };
    const owner = on.size > 1 ? shared : (targets.get([...on][0] as string) as FixTarget);
    owner.findings.push(placed);
    if (owner === shared) {
      for (const id of on) {
        for (const locale of targets.get(id)?.locales ?? []) {
          if (!shared.locales.includes(locale)) {
            shared.locales.push(locale);
          }
        }
      }
    }
  }

  return [shared, ...[...targets.values()].sort(byKindThenLabel)]
    .filter((target) => target.findings.length)
    .map((target) => ({
      ...target,
      locales: [...target.locales].sort(byCodePoint),
      findings: [...target.findings].sort((a, b) => byCodePoint(a.id, b.id))
    }));
}

/** A target's id as a file name and branch segment: lower case, with a run of anything else as one hyphen. */
export function slug(id: string): string {
  if (id === "/") {
    return "home";
  }
  return (
    id
      .replace(/^\//, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/-+$/, "")
      .toLowerCase() || "page"
  );
}

export function pageLabel(result: { id: string; locale: string; state: string }): string {
  return `${result.id} ${result.locale}${result.state === "default" ? "" : ` (${result.state})`}`;
}

function locator(catalogue: Catalogue): (captureId: string) => Omit<FixTarget, "locales" | "findings"> {
  const publications = new Map(catalogue.manifest.publications.map((publication) => [publication.id, publication]));
  const routes = new Map(catalogue.routeMap.map((route) => [pageId(route.pip), route]));
  return (captureId) => {
    const { base } = parseVariant(captureId);
    const publication = publications.get(base);
    if (publication) {
      const listType = publication.cathListType ?? publication.listType;
      return { id: listType, kind: "list-type", label: listType, slug: slug(listType), paths: publication.paths };
    }
    const route = routes.get(base);
    if (route) {
      const id = route.cath ?? route.pip;
      return { id, kind: "page", label: id, slug: slug(id), paths: { pip: route.pip, cath: route.cath } };
    }
    return { id: base, kind: "page", label: base, slug: slug(base), paths: null };
  };
}

function differenceOf(area: Area, finding: Finding): Placed {
  return { area, category: finding.category, change: finding.change, detail: patternDetail(finding) };
}

function accessibilityOf(area: Area, finding: AccessibilityFinding): Placed {
  return { area, category: "accessibility", change: finding.change, detail: finding.detail.replace(/ \(×\d+\)$/, ""), wcag: finding.wcag };
}

function findingKey(finding: Placed): string {
  return `${finding.area}|${finding.category}|${finding.change}|${finding.detail}`;
}

function findingId(key: string): string {
  return `f-${createHash("sha256").update(key).digest("hex").slice(0, 10)}`;
}

function byKindThenLabel(a: FixTarget, b: FixTarget): number {
  if (a.kind !== b.kind) {
    return a.kind === "list-type" ? -1 : 1;
  }
  return byCodePoint(a.label, b.label);
}

function byCodePoint(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}
