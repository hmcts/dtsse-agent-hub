import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * The fixed data both flows seed and capture from: ui-baseline's fixtures, route inventory, route map, downloads and
 * consent cookies, copied unchanged from cath-service (`data/`, whose source commit the README names), and what was
 * generated once from CaTH's own code (`data/generated/`): the JSON CaTH's Excel converter makes of each Excel
 * fixture, and the fixture courts with their regions and jurisdictions.
 */

export const DATA_DIR = path.join(import.meta.dirname, "../../data");
const TIMEZONE = "Europe/London";
const DAY_MS = 24 * 60 * 60 * 1000;

export async function loadFixtures(dir: string = DATA_DIR): Promise<Fixtures> {
  const json = async <T>(file: string): Promise<T> => JSON.parse(await readFile(path.join(dir, file), "utf-8")) as T;
  return {
    dir,
    manifest: await json<Manifest>("fixtures/publications.json"),
    users: (await json<{ users: ParityUser[] }>("fixtures/users.json")).users,
    records: await json<RecordsFile>("fixtures/records.json"),
    searchConfig: (await json<{ jsonListTypes: Record<string, string> }>("fixtures/list-search-config.json")).jsonListTypes,
    pipRoutes: (await json<{ routes: InventoryRoute[] }>("routes/pip-routes.json")).routes,
    routeMap: (await json<{ routes: RouteEntry[] }>("routes/route-map.json")).routes,
    downloads: (await json<{ downloads: DownloadSpec[] }>("routes/downloads.json")).downloads,
    cookies: await json<{ pip: { cookies: Cookie[] }; cath: { cookies: Cookie[] } }>("apps.json").then((apps) => ({
      pip: apps.pip.cookies,
      cath: apps.cath.cookies
    })),
    courts: (await json<{ courts: Court[] }>("generated/courts.json")).courts
  };
}

export function readPayload(fixtures: Fixtures, publication: PublicationFixture): Promise<Buffer> {
  return readFile(path.join(fixtures.dir, "fixtures", publication.payload));
}

export function readFixtureFile(fixtures: Fixtures, file: string): Promise<Buffer> {
  return readFile(path.join(fixtures.dir, "fixtures", file));
}

/** The JSON CaTH's Excel converter made of an Excel fixture, or null when there is none. */
export async function readConversion(fixtures: Fixtures, publication: PublicationFixture): Promise<unknown[] | null> {
  return readFile(path.join(fixtures.dir, "generated/converted", `${publication.id}.json`), "utf-8").then(
    (text) => JSON.parse(text) as unknown[],
    () => null
  );
}

/**
 * Both apps receive identical metadata. Times are London wall-clock with no offset, which is how pip's x-* headers
 * are interpreted, so the apps' own server timezones cannot shift them.
 */
export function publicationMetadata(publication: PublicationFixture, manifest: Manifest, seededAt: Date): PublicationMetadata {
  return {
    contentDate: `${publication.contentDate}T00:00:00`,
    displayFrom: londonDateTime(new Date(seededAt.getTime() - manifest.displayWindowDays.before * DAY_MS)),
    displayTo: londonDateTime(new Date(seededAt.getTime() + manifest.displayWindowDays.after * DAY_MS)),
    type: publication.type,
    language: publication.language,
    sensitivity: publication.sensitivity,
    provenance: publication.provenance
  };
}

function londonDateTime(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`missing ${what}`);
  }
  return value;
}

export interface Fixtures {
  dir: string;
  manifest: Manifest;
  users: ParityUser[];
  records: RecordsFile;
  /** The case search fields every JSON list type is given in pip. */
  searchConfig: Record<string, string>;
  pipRoutes: InventoryRoute[];
  routeMap: RouteEntry[];
  downloads: DownloadSpec[];
  /** The consent cookies every capture sends, so banners stay out of the page frame. */
  cookies: { pip: Cookie[]; cath: Cookie[] };
  courts: Court[];
}

export interface Cookie {
  name: string;
  value: string;
}

export interface Manifest {
  displayWindowDays: { before: number; after: number };
  publications: PublicationFixture[];
}

export interface PublicationFixture {
  id: string;
  listType: string;
  /** CaTH's name for the list type where it differs from pip's; null when CaTH has no equivalent. */
  cathListType: string | null;
  /** null when that app has no page for this list type. */
  paths: { pip: string; cath: string | null };
  payload: string;
  /** json: posted as the body. excel: a non-strategic list, uploaded as a spreadsheet. flat-file: a document. */
  format: "json" | "excel" | "flat-file";
  origin: string;
  locationId: number;
  contentDate: string;
  type: string;
  language: string;
  sensitivity: string;
  provenance: string;
  /** The fixture user (users.json) the page must be captured as; absent for public publications. */
  viewAs?: string;
}

export interface ParityUser {
  id: string;
  provenance: "PI_AAD" | "CFT_IDAM" | "CRIME_IDAM" | "SSO";
  role: string;
  provenanceUserId: string;
  email: string;
  forenames: string;
  surname: string;
  /** Only for journeys that change this user's data; pages are never captured as them. */
  journeysOnly?: boolean;
}

export interface PublicationMetadata {
  contentDate: string;
  displayFrom: string;
  displayTo: string;
  type: string;
  language: string;
  sensitivity: string;
  provenance: string;
}

export interface SeedResult {
  app: string;
  seededAt: string;
  ingestion: string;
  /** The environment, the token on what was seeded, and each fixture location id -> the id the app gave it. */
  environment?: string;
  runToken?: string;
  locations?: Record<string, number>;
  /** excelUploaded: false when the app was given the list as JSON, so made no Excel from the spreadsheet. */
  publications: Record<string, { artefactId: string; locationId: number; metadata: PublicationMetadata; excelUploaded?: boolean }>;
  /** Publications the app refused, with its reason. */
  rejected: Record<string, string>;
  /** Account-side records from records.json, keyed by record id. */
  records?: Record<string, Record<string, string>>;
  /** Each fixture user's id in the app, keyed by fixture user id. */
  users?: Record<string, string>;
}

export interface RecordsFile {
  subscriptions: { id: string; user: string; searchType: string; publication: string }[];
  mediaApplications: { id: string; fullName: string; email: string; employer: string; image: string }[];
  legacyThirdPartyUsers: { id: string; provenanceUserId: string; role: string }[];
  thirdPartySubscribers: { id: string; name: string }[];
  auditEntries: { id: string; user: string; action: string; details: string }[];
}

/** A pip route as the route inventory lists it. */
export interface InventoryRoute {
  path: string;
  category: string;
  guard: string | null;
  captureAs: string | null;
  controller: string | null;
  queryParams: string[];
}

export interface RouteEntry {
  /**
   * CaTH parameter (path segment or query) -> the pip query parameter it takes its value from, or
   * publication:<fixture> for a page CaTH only offers for one list.
   */
  cathParams?: Record<string, string>;
  pip: string;
  cath: string | null;
  match: string;
  confidence?: string;
  reviewed: boolean;
  pipRole: string | null;
}

export interface DownloadSpec {
  id: string;
  kind: "pdf" | "pdf-welsh" | "excel" | "csv" | "binary";
  pip: DownloadSide;
  cath: DownloadSide;
}

export interface DownloadSide {
  path: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  /** The fixture user it is fetched as; absent for a public file. */
  as?: string;
}

/** A fixture court, with what pip's location upload and CaTH's test-support location both need. */
export interface Court {
  locationId: number;
  name: string;
  welshName: string;
  regionIds: number[];
  subJurisdictionIds: number[];
  regions: { name: string; welshName: string }[];
  jurisdictions: { name: string; welshName: string }[];
  subJurisdictions: { name: string; welshName: string }[];
}
