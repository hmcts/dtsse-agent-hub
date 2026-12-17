import { existsSync } from "node:fs";
import path from "node:path";
import type { RunSpec } from "../spec.ts";
import type { Fixtures, PublicationFixture, RouteEntry } from "./fixtures.ts";

/**
 * What a check covers: every list type in the fixtures and every mapped page (`all`), one list type by its pip or CaTH
 * name (`list-type`), or one page by its pip or CaTH route (`route`), picked as ui-baseline's check picks them. A
 * baseline records everything, so it never asks.
 */

export function selectScope(fixtures: Fixtures, spec: Pick<RunSpec, "scope" | "scope_value">, baselineDir: string): CheckScope {
  const everything = spec.scope === "all";
  const value = spec.scope_value ?? "";
  const mentions: Mentions = {
    listTypes: new Set(spec.scope === "list-type" ? [value] : []),
    routes: new Set(spec.scope === "route" ? [value] : [])
  };
  const skipped: string[] = [];
  const publications = fixtures.manifest.publications.filter((publication) => everything || mentionsPublication(mentions, publication));
  for (const publication of publications.filter((entry) => !inCath(entry))) {
    skipped.push(`${publication.listType}: CaTH has no page for it`);
  }

  const routes: ScopeRoute[] = [];
  for (const entry of fixtures.routeMap) {
    if (!everything && !mentionsRoute(mentions, entry)) {
      continue;
    }
    const id = pageId(entry.pip);
    if (!entry.cath) {
      skipped.push(`${entry.pip}: no CaTH page mapped`);
    } else if (!isConfident(entry)) {
      skipped.push(`${entry.pip}: route-map suggestion (${entry.cath}) not reviewed yet`);
    } else if (!existsSync(path.join(baselineDir, "pages", id, "en/default/provenance.json"))) {
      skipped.push(`${entry.pip}: not in the pip baseline`);
    } else {
      routes.push({ id, pip: entry.pip, cath: entry.cath, viewAs: entry.pipRole, cathParams: entry.cathParams });
    }
  }
  return { everything, publications: publications.filter(inCath), routes, mentionedRoutes: mentions.routes, skipped };
}

export function mentionsPublication(mentions: Mentions, publication: PublicationFixture): boolean {
  return mentions.listTypes.has(publication.listType) || (publication.cathListType !== null && mentions.listTypes.has(publication.cathListType));
}

export function mentionsRoute(mentions: Mentions, entry: RouteEntry): boolean {
  return mentions.routes.has(entry.pip) || (!!entry.cath && mentions.routes.has(entry.cath));
}

/** The baseline's id for a pip page. */
export function pageId(pipPath: string): string {
  return `page${pipPath.replace(/\//g, "--")}`;
}

/** A route-map entry the check relies on: same path, a close match, or checked by someone. */
export function isConfident(entry: RouteEntry): boolean {
  return entry.reviewed || entry.match === "same-path" || entry.confidence === "high";
}

/** A list CaTH has: its own page, or for a flat file, its entry on the court's summary of publications. */
export function inCath(publication: PublicationFixture): boolean {
  return !!publication.paths.cath || (publication.format === "flat-file" && !!publication.cathListType);
}

export interface Mentions {
  listTypes: Set<string>;
  routes: Set<string>;
}

export interface ScopeRoute {
  id: string;
  pip: string;
  cath: string;
  /** The fixture user the page is captured as, the same one pip's baseline used. */
  viewAs: string | null;
  cathParams?: Record<string, string>;
}

export interface CheckScope {
  everything: boolean;
  publications: PublicationFixture[];
  routes: ScopeRoute[];
  /** Every route the scope names, page or not (a download, the not-found address). */
  mentionedRoutes: Set<string>;
  skipped: string[];
}
