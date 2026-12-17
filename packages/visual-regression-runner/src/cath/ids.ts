import type { Fixtures, SeedResult } from "../fixtures/fixtures.ts";
import { isConfident, pageId, type ScopeRoute } from "../fixtures/scope.ts";
import type { SignInResult } from "./sign-in.ts";

/**
 * pip id -> CaTH id for everything both apps were seeded with: publications, account records and users, each paired
 * through the fixture it came from, and the courts, which each run placed at ids of its own. List type names map to
 * CaTH's numeric ids, which only CaTH routes that take one in the path use.
 */
export function cathIdsFor(pip: SeedResult | null, cath: SeedResult | null, signedIn: SignInResult | null): CathIds {
  const fixtureLocations = new Set([...Object.keys(pip?.locations ?? {}), ...Object.keys(cath?.locations ?? {})]);
  const ids = new Map<string, string>(
    [...fixtureLocations].map((fixture) => [String(pip?.locations?.[fixture] ?? fixture), String(cath?.locations?.[fixture] ?? fixture)])
  );
  for (const [fixture, publication] of Object.entries(pip?.publications ?? {})) {
    const cathArtefact = cath?.publications[fixture]?.artefactId;
    if (cathArtefact) {
      ids.set(publication.artefactId, cathArtefact);
    }
  }
  for (const [record, fields] of Object.entries(pip?.records ?? {})) {
    for (const [field, value] of Object.entries(fields)) {
      const cathValue = signedIn?.records[record]?.[field];
      if (cathValue) {
        ids.set(value, cathValue);
      }
    }
  }
  for (const [user, value] of Object.entries(pip?.users ?? {})) {
    const cathUser = signedIn?.users[user]?.userId;
    if (cathUser) {
      ids.set(value, cathUser);
    }
  }
  const publications = new Map(Object.entries(cath?.publications ?? {}).map(([fixture, p]) => [fixture, p.artefactId]));
  return { ids, publications, listTypes: new Map(Object.entries(signedIn?.listTypes ?? {})) };
}

/**
 * The CaTH URL for a pip page: pip's query with each id swapped for CaTH's, and the route's cathParams (CaTH name ->
 * pip query parameter, or publication:<fixture>) filling path segments and renamed parameters.
 */
export function cathUrlFor(route: ScopeRoute, pipUrl: URL, cathIds: CathIds): { path: string } | { unmapped: string } {
  const query = new URLSearchParams();
  const consumed = new Set(Object.values(route.cathParams ?? {}));
  for (const [name, value] of pipUrl.searchParams) {
    if (!consumed.has(name)) {
      query.set(name, cathIds.ids.get(value) ?? value);
    }
  }
  let cathPath = route.cath;
  for (const [name, source] of Object.entries(route.cathParams ?? {})) {
    const isPublication = source.startsWith("publication:");
    const pipValue = isPublication ? null : pipUrl.searchParams.get(source);
    let value: string | undefined;
    if (isPublication) {
      value = cathIds.publications.get(source.slice("publication:".length));
    } else if (pipValue !== null) {
      value = cathIds.ids.get(pipValue) ?? cathIds.listTypes.get(pipValue);
    }
    if (value === undefined) {
      return { unmapped: `no CaTH value for ${name} (from ${source}${pipValue ? ` = ${pipValue}` : ""})` };
    }
    if (cathPath.includes(`[${name}]`)) {
      cathPath = cathPath.replace(`[${name}]`, encodeURIComponent(value));
    } else {
      query.set(name, value);
    }
  }
  const unfilled = cathPath.match(/\[[^\]]+\]/);
  if (unfilled) {
    return { unmapped: `CaTH route ${route.cath} needs ${unfilled[0]}: add it to the route's cathParams in routes/route-map.json` };
  }
  return { path: `${cathPath}${query.size ? `?${query}` : ""}` };
}

/**
 * Where a link or form on a pip page should lead in CaTH: another site as it is; the page itself (a form posting
 * back, a language switch) as the CaTH page compared with it; a list's page as CaTH's page for the list; another pip
 * page as its reviewed CaTH route. Undefined where it cannot be told.
 */
export function expectedCathTarget(fixtures: Fixtures, cathIds: CathIds): (url: URL, pages: { source: URL; target: URL }) => string | undefined {
  return (url, pages) => {
    if (url.origin !== pages.source.origin) {
      return `${url.origin}${url.pathname}`;
    }
    if (url.pathname === pages.source.pathname) {
      return pages.target.pathname;
    }
    const publication = fixtures.manifest.publications.find((p) => p.paths.pip === url.pathname);
    if (publication) {
      return publication.paths.cath ?? undefined;
    }
    const entry = fixtures.routeMap.find((route) => route.pip === url.pathname);
    if (!entry?.cath || !isConfident(entry)) {
      return undefined;
    }
    if (!entry.cath.includes("[")) {
      return entry.cath;
    }
    const mapped = cathUrlFor({ id: pageId(entry.pip), pip: entry.pip, cath: entry.cath, viewAs: null, cathParams: entry.cathParams }, url, cathIds);
    return "path" in mapped ? new URL(mapped.path, pages.target).pathname : undefined;
  };
}

export interface CathIds {
  ids: Map<string, string>;
  publications: Map<string, string>;
  listTypes: Map<string, string>;
}
