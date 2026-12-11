import type { BatchEntry } from "@hmcts-cft/ui-baseline/src/index.ts";
import { type Cookie, type Fixtures, type ParityUser, required, type SeedResult } from "../fixtures/fixtures.ts";
import { NOT_FOUND_ID, NOT_FOUND_PATH, SIGNED_IN_VIEWER, variantId, variantUsers, withMobile } from "../fixtures/variants.ts";
import type { PipSignIns } from "./sign-in.ts";

/**
 * What a baseline captures of pip: one list page per seeded publication, and every page of pip's route inventory that
 * is public or behind sign-in, each in English and Welsh, again as every other role its guard lets in, public pages
 * and lists as a signed-in verified user too, and the main capture at mobile width. Query parameters are filled from
 * what was seeded; a page whose data is not seeded is reported as pending with the reason, never captured with an
 * invented value. A page as a user with no session is reported, and not captured.
 */

const LOCALES = ["en", "cy"];
/** The publication whose court, artefact and list type stand in wherever a page needs one. */
const REFERENCE_PUBLICATION = "civil-and-family-daily-cause-list";
/** Filter, paging and error-banner state: read by controllers but not needed for the page's normal state. */
const OPTIONAL_PARAMS = new Set(["error", "verified", "currentPath", "clear", "showerror", "filterValues", "page"]);
/** Search filters on list-of-records pages: empty shows the unfiltered list. */
const ROUTE_OPTIONAL_PARAMS: Record<string, string[]> = {
  "/user-management": ["email", "userId", "userProvenanceId", "roles", "provenances"],
  "/audit-log-viewer": ["email", "userId", "actions"]
};
/** Not user-facing HTML pages: pip internals, and routes that answer with a file. */
const NOT_PAGES = new Set([
  "/robots.txt",
  "/info",
  "/list-download-files",
  "/blob-view-publication-download",
  "/manual-reference-data-download",
  "/file-publication",
  "/media-account-review/image"
]);

export function pipListTargets(fixtures: Fixtures, seed: SeedResult, sessions: PipSessions, commit: string): TargetSet {
  const users = new Map(fixtures.users.map((user) => [user.id, user]));
  const skipped: string[] = [];
  const asUser = (target: PipTarget, user: ParityUser, id: string) => {
    const signedIn = signedInTargets(sessions, target, user);
    if (signedIn.unavailable) {
      skipped.push(`${id} (${signedIn.unavailable})`);
    }
    return signedIn.targets;
  };
  const main = fixtures.manifest.publications.flatMap((publication) => {
    const seeded = seed.publications[publication.id];
    if (!seeded) {
      return [];
    }
    const user = publication.viewAs ? required(users.get(publication.viewAs), `user ${publication.viewAs} of ${publication.id}`) : undefined;
    const target: PipTarget = {
      id: publication.id,
      // pip serves a flat file as the document itself, so what users see is its link on the court's summary page
      url:
        publication.format === "flat-file"
          ? `${sessions.baseUrl}/summary-of-publications?locationId=${seeded.locationId}`
          : `${sessions.baseUrl}${publication.paths.pip}?artefactId=${seeded.artefactId}`,
      locales: LOCALES,
      cookies: sessions.cookies,
      source: {
        app: "pip",
        commit,
        ingestion: seed.ingestion,
        fixture: publication.id,
        origin: publication.origin,
        seededAt: seed.seededAt,
        runToken: seed.runToken,
        environment: seed.environment,
        viewAs: user?.id ?? null,
        ...seeded
      }
    };
    return user ? asUser(target, user, publication.id) : [target];
  });
  const viewer = required(users.get(SIGNED_IN_VIEWER), SIGNED_IN_VIEWER);
  const viewed = main
    .filter((target) => !target.source.viewAs)
    .flatMap((target) => {
      const id = variantId(target.id, viewer.id);
      return asUser({ ...target, id, source: { ...target.source, viewAs: viewer.id } }, viewer, id);
    });
  return { targets: withMobile([...main, ...viewed]), skipped };
}

export function pipPageTargets(fixtures: Fixtures, seed: SeedResult, sessions: PipSessions): TargetSet {
  const users = new Map(fixtures.users.map((user) => [user.id, user]));
  const values = paramValues(seed);
  const skipped: string[] = [];
  const targets: PipTarget[] = [];
  const run = { seededAt: seed.seededAt, runToken: seed.runToken, environment: seed.environment };
  for (const route of fixtures.pipRoutes.filter((entry) => (entry.category === "public" || entry.category === "signed-in") && !NOT_PAGES.has(entry.path))) {
    const params = new URLSearchParams();
    let reason: string | null = null;
    for (const name of route.queryParams.filter((param) => !OPTIONAL_PARAMS.has(param) && !ROUTE_OPTIONAL_PARAMS[route.path]?.includes(param))) {
      const value = values.forRoute(route.path, name);
      if (value === undefined) {
        reason = `no value rule for query parameter "${name}"`;
      } else if (typeof value === "object") {
        reason = value.pending;
      } else {
        params.set(name, value);
      }
      if (reason) {
        break;
      }
    }
    if (reason) {
      skipped.push(`pending ${route.path}: ${reason}`);
      continue;
    }
    const query = params.toString();
    const id = `page${route.path.replace(/\//g, "--")}`;
    const target = (as: ParityUser | undefined, targetId: string): PipTarget[] => {
      const signedOut: PipTarget = {
        id: targetId,
        url: `${sessions.baseUrl}${route.path}${query ? `?${query}` : ""}`,
        locales: LOCALES,
        cookies: sessions.cookies,
        source: { app: "pip", kind: "page", route: route.path, guard: route.guard, viewAs: as?.id ?? null, controller: route.controller, ...run }
      };
      if (!as) {
        return [signedOut];
      }
      const signedIn = signedInTargets(sessions, signedOut, as);
      if (signedIn.unavailable) {
        skipped.push(`not captured ${targetId}: ${signedIn.unavailable}`);
      }
      return signedIn.targets;
    };
    targets.push(...target(route.captureAs ? required(users.get(route.captureAs), route.captureAs) : undefined, id));
    // The same page as every other role its guard lets in; a public page signed in as a verified user
    const others =
      route.category === "public" ? [required(users.get(SIGNED_IN_VIEWER), SIGNED_IN_VIEWER)] : variantUsers(route.guard, route.captureAs, fixtures.users);
    for (const other of others) {
      targets.push(...target(other, variantId(id, other.id)));
    }
  }
  targets.push({
    id: NOT_FOUND_ID,
    url: `${sessions.baseUrl}${NOT_FOUND_PATH}`,
    locales: LOCALES,
    cookies: sessions.cookies,
    source: { app: "pip", kind: "page", route: NOT_FOUND_PATH, expectedStatus: 404, viewAs: null, ...run }
  });
  return { targets: withMobile(targets), skipped };
}

/** pip's sessions as captures use them: the consent cookies, and each signed-in fixture user's session per language. */
export function pipSessions(baseUrl: string, cookies: Cookie[], signIns: PipSignIns): PipSessions {
  return {
    baseUrl,
    cookies,
    signIn: (user, locale) => {
      const session = signIns.users[user.id]?.cookies[locale];
      return session ? { cookies: session } : { unavailable: signIns.unavailable[user.id] ?? `${user.id} was not signed in to pip` };
    }
  };
}

/** A capture target as a fixture user: one per language, with that language's session, or none, with why. */
export function signedInTargets<T extends { locales: string[]; cookies?: Cookie[] }>(
  sessions: PipSessions,
  target: T,
  user: ParityUser
): { targets: T[]; unavailable?: string } {
  const first = sessions.signIn(user, target.locales[0] as string);
  if ("unavailable" in first) {
    return { targets: [], unavailable: first.unavailable };
  }
  const targets = target.locales.flatMap((locale) => {
    const session = sessions.signIn(user, locale);
    return "cookies" in session ? [{ ...target, locales: [locale], cookies: [...(target.cookies ?? []), ...session.cookies] }] : [];
  });
  return { targets };
}

type ParamValue = string | { pending: string } | undefined;

function paramValues(seed: SeedResult): { forRoute: (route: string, name: string) => ParamValue } {
  const reference = seed.publications[REFERENCE_PUBLICATION];
  const records = seed.records ?? {};
  const record = (id: string, field: string): string | { pending: string } => records[id]?.[field] ?? { pending: `records.json "${id}" was not seeded` };
  const thirdPartySubscriber = (name: string) => (name === "userId" ? record("third-party-subscriber", "userId") : undefined);
  const legacyThirdParty = (name: string) => (name === "userId" ? record("legacy-third-party", "userId") : undefined);
  const notSeeded = { pending: `${REFERENCE_PUBLICATION} was not seeded` };
  const values: Record<string, string | { pending: string }> = {
    locationId: reference ? String(reference.locationId) : notSeeded,
    artefactId: reference ? reference.artefactId : notSeeded,
    listType: REFERENCE_PUBLICATION.toUpperCase().replace(/-/g, "_"),
    // The pip id of the user pages that name one are about (/manage-user?id=)
    id: seed.users?.[SIGNED_IN_VIEWER] ?? { pending: `the seed has no pip id for ${SIGNED_IN_VIEWER}` },
    type: "pdf",
    // One of pip's reSignInUrls keys; only changes which sign-in link the page offers
    reSignInUrl: "AAD",
    subscription: record("location-subscription", "subscriptionId"),
    applicantId: record("pending-application", "applicantId"),
    imageId: record("pending-application", "imageId")
  };
  // Where a parameter means different things on different pages, the route decides
  const byRoute: Record<string, (name: string) => ParamValue> = {
    "/manage-third-party-users/view": legacyThirdParty,
    "/manage-third-party-users/subscriptions": legacyThirdParty,
    "/manage-third-party-subscribers/view": thirdPartySubscriber,
    "/manage-third-party-subscriber-status": thirdPartySubscriber,
    "/manage-third-party-subscriptions": thirdPartySubscriber,
    "/manage-third-party-subscriber-oauth-config": thirdPartySubscriber,
    "/audit-log-details": (name) => {
      if (name === "id") {
        return record("manage-user-audit", "id");
      }
      return name === "timestamp" ? auditTimestamp(records["manage-user-audit"]?.timestamp) : undefined;
    }
  };
  return { forRoute: (route, name) => byRoute[route]?.(name) ?? values[name] };
}

/** The audit log viewer links to details with the row's London time as dd/MM/yyyy HH:mm:ss. */
function auditTimestamp(iso: string | undefined): string | { pending: string } {
  const match = iso?.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]} ${match[4]}` : { pending: 'records.json "manage-user-audit" was not seeded' };
}

export interface PipTarget extends BatchEntry {
  locales: string[];
  cookies: Cookie[];
  source: Record<string, unknown>;
}

export interface TargetSet {
  targets: (PipTarget & { viewport?: "mobile" })[];
  /** What was left out, with why. */
  skipped: string[];
}

export interface PipSessions {
  baseUrl: string;
  cookies: Cookie[];
  signIn: (user: ParityUser, locale: string) => { cookies: Cookie[] } | { unavailable: string };
}
