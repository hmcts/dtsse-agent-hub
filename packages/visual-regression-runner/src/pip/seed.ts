import path from "node:path";
import { type Court, type Fixtures, type PublicationFixture, publicationMetadata, readPayload, required, type SeedResult } from "../fixtures/fixtures.ts";
import type { PipApi } from "./api.ts";
import { type PipUser, seedRecords } from "./records.ts";
import { type PipRun, runEmail, runLocationId, runName } from "./run.ts";
import type { PipSignIns } from "./sign-in.ts";

/**
 * Seeds pip staging through pip's own ingestion, as a run of its own: the fixture courts through the reference-data
 * CSV upload, under the run's names and at its ids; publications through data-management's publication endpoints;
 * then the account-side records, owned by the test account the sign-in signed in. Everything is made as a system
 * admin the run creates for itself, since pip takes most writes, and account lookups, only from one.
 */

const EXCEL_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const CSV_HEADER = [
  "P&I ID",
  "Court Desc",
  "Welsh Court Desc",
  "Region",
  "Welsh Region",
  "Jurisdiction",
  "Welsh Jurisdiction",
  "Jurisdiction Type",
  "Welsh Jurisdiction Type",
  "Provenance",
  "Provenance Location ID",
  "Provenance Location Type",
  "Email",
  "Contact No"
];

export async function seedPip(options: SeedPipOptions): Promise<SeedResult> {
  const { fixtures, run, log } = options;
  const seededAt = options.seededAt ?? new Date();
  const api = options.api.asRequester(await createRunAdmin(options.api, run, log));
  const manifest = fixtures.manifest;
  const locations = new Map(manifest.publications.map((publication) => [publication.locationId, runLocationId(run, publication.locationId)]));

  await uploadLocations(
    api,
    run,
    fixtures.courts.filter((court) => locations.has(court.locationId)),
    log
  );
  await ensureListSearchConfigs(api, fixtures, log);
  const result: SeedResult = {
    app: "pip",
    seededAt: seededAt.toISOString(),
    ingestion: "pip data-management POST /publication",
    runToken: run.token,
    environment: "staging",
    locations: Object.fromEntries(locations),
    publications: {},
    rejected: {}
  };
  for (const publication of manifest.publications) {
    const metadata = publicationMetadata(publication, manifest, seededAt);
    const locationId = required(locations.get(publication.locationId), `the location of ${publication.id}`);
    const headers = {
      "x-type": metadata.type,
      "x-provenance": metadata.provenance,
      "x-sensitivity": metadata.sensitivity,
      "x-language": metadata.language,
      "x-display-from": metadata.displayFrom,
      "x-display-to": metadata.displayTo,
      "x-list-type": publication.listType,
      "x-court-id": String(locationId),
      "x-content-date": metadata.contentDate
    };
    const response = await upload(api, publication, await readPayload(fixtures, publication), headers);
    if (!response.ok) {
      result.rejected[publication.id] = `${response.status} ${(await response.text()).slice(0, 500)}`;
      log(`REJECTED ${publication.id}: ${response.status}`);
      continue;
    }
    const { artefactId } = (await response.json()) as { artefactId: string };
    result.publications[publication.id] = { artefactId, locationId, metadata };
  }
  log(`published ${Object.keys(result.publications).length} of ${manifest.publications.length} publications`);

  // Records reference seeded publications, such as a subscription to a list's court, so they come last
  const owners = await signedInOwners(api, fixtures, options.signIns);
  result.records = await seedRecords(api, fixtures, result.publications, run, owners);
  // pip's own user ids appear in page URLs (/manage-user?id=), so a check can map them to CaTH's
  result.users = Object.fromEntries(Object.entries(owners).map(([id, owner]) => [id, owner.userId]));
  log(`ensured ${Object.keys(result.records).length} account records`);
  return result;
}

function upload(api: PipApi, publication: PublicationFixture, payload: Buffer, headers: Record<string, string>): Promise<Response> {
  const form = new FormData();
  if (publication.format === "excel") {
    // Non-strategic lists go through pip's spreadsheet upload, which converts them to JSON itself
    form.append("file", new Blob([new Uint8Array(payload)], { type: EXCEL_TYPE }), "publication.xlsx");
    return api.request("data", "/publication/non-strategic", { method: "POST", headers, body: form });
  }
  if (publication.format === "flat-file") {
    // The multipart upload pip's E2E suite uses, named by x-source-artefact-id
    const fileName = path.basename(publication.payload);
    form.append("file", new Blob([new Uint8Array(payload)], { type: "application/pdf" }), fileName);
    return api.request("data", "/publication", { method: "POST", headers: { ...headers, "x-source-artefact-id": fileName }, body: form });
  }
  return api.request("data", "/publication", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: new Uint8Array(payload) });
}

/** A system admin of the run's own: pip only takes most writes, and account lookups, from one. */
async function createRunAdmin(api: PipApi, run: PipRun, log: (line: string) => void): Promise<string> {
  const email = runEmail(run, "system-admin@example.com");
  const admin = (await api.json("account", "/account/system-admin", {
    method: "POST",
    requester: false,
    body: { email, firstName: "Parity", surname: "Recorder", provenanceUserId: crypto.randomUUID() }
  })) as { userId?: string };
  if (!admin.userId) {
    throw new Error("pip created the run's system admin but did not say its id");
  }
  log(`making requests as the run's system admin, ${email}`);
  return admin.userId;
}

/** The pip user behind each signed-in fixture user: the test account, looked up by email among its provenance's. */
async function signedInOwners(api: PipApi, fixtures: Fixtures, signIns: PipSignIns): Promise<Record<string, PipUser>> {
  const owners: Record<string, PipUser> = {};
  for (const [fixtureId, signedIn] of Object.entries(signIns.users)) {
    const user = required(
      fixtures.users.find((candidate) => candidate.id === fixtureId),
      `fixture user ${fixtureId}`
    );
    const page = (await api.json("account", `/account/all?${new URLSearchParams({ email: signedIn.email, pageSize: "25" })}`)) as { content: PipUser[] };
    const match = page.content.find((account) => account.email.toLowerCase() === signedIn.email.toLowerCase() && account.userProvenance === user.provenance);
    if (!match) {
      throw new Error(`pip has no ${user.provenance} account for the ${signedIn.account} test account after it signed in`);
    }
    owners[fixtureId] = match;
  }
  return owners;
}

/**
 * Search config has to exist before publications are uploaded, as pip indexes cases at upload time. It is unique per
 * list type and shared with everyone using pip staging, so it is only ever created where there is none: a run never
 * changes or replaces one that is there.
 */
async function ensureListSearchConfigs(api: PipApi, fixtures: Fixtures, log: (line: string) => void): Promise<void> {
  let created = 0;
  const listTypes = [...new Set(fixtures.manifest.publications.filter((entry) => entry.format === "json").map((entry) => entry.listType))];
  for (const listType of listTypes) {
    const existing = await api.request("data", `/publication/search/config/${encodeURIComponent(listType)}`);
    if (existing.ok) {
      continue;
    }
    if (existing.status !== 404) {
      throw new Error(`pip would not say whether ${listType} has search config: ${existing.status}`);
    }
    const response = await api.request("data", "/publication/search/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ listType, ...fixtures.searchConfig })
    });
    if (response.ok) {
      created += 1;
    } else if (response.status !== 409) {
      // A conflict is another run creating it since the lookup
      throw new Error(`pip refused search config for ${listType}: ${response.status} ${(await response.text()).slice(0, 300)}`);
    }
  }
  log(`ensured list search config (${created} new)`);
}

async function uploadLocations(api: PipApi, run: PipRun, courts: Court[], log: (line: string) => void): Promise<void> {
  const form = new FormData();
  form.append("locationList", new Blob([locationsCsv(run, courts)], { type: "text/csv" }), "locations.csv");
  const response = await api.request("data", "/locations/upload", { method: "POST", body: form });
  if (!response.ok) {
    throw new Error(`pip rejected the run's courts: ${response.status} ${(await response.text()).slice(0, 300)}`);
  }
  log(`uploaded ${courts.length} courts at ids from ${run.locationIdBase}, named "${run.token} …"`);
}

/** CaTH's jurisdiction maps to pip's Jurisdiction and CaTH's sub-jurisdiction to pip's Jurisdiction Type. */
export function locationsCsv(run: PipRun, courts: Court[]): string {
  const join = (values: { name: string; welshName: string }[], welsh: boolean) => values.map((value) => (welsh ? value.welshName : value.name)).join("; ");
  const rows = courts.map((court) => {
    const id = String(runLocationId(run, court.locationId));
    return [
      id,
      runName(run, court.name),
      runName(run, court.welshName),
      join(court.regions, false),
      join(court.regions, true),
      join(court.jurisdictions, false),
      join(court.jurisdictions, true),
      join(court.subJurisdictions, false),
      join(court.subJurisdictions, true),
      "MANUAL_UPLOAD",
      id,
      "Venue",
      "",
      ""
    ];
  });
  return [CSV_HEADER, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export interface SeedPipOptions {
  api: PipApi;
  fixtures: Fixtures;
  run: PipRun;
  signIns: PipSignIns;
  log: (line: string) => void;
  seededAt?: Date;
}
