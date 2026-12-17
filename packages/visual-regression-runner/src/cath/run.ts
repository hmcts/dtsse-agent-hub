import { randomBytes } from "node:crypto";
import type { BlobContainer } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Court, RecordsFile } from "../fixtures/fixtures.ts";
import type { CathApi } from "./api.ts";

/**
 * A check seeds courts of its own in CaTH AAT rather than publishing to the real ones: each fixture court is copied
 * under a name marked with the run's token ("uicsm9x2kab Oxford Combined Court Centre"), which the comparison drops.
 * Nobody else subscribes to these courts, so publishing to them notifies no one, and no one else's lists show on their
 * pages. Everything a run seeded is found again through its token, so it is removed when the check ends, or by a
 * later run if the pod died first. The token carries when the run started, so a later run only sweeps up runs old
 * enough to be over, and never one the hub says is still going.
 */

const TOKEN_PREFIX = "uic";
export const CATH_RUN_TOKEN = /^uic[0-9a-z]{8,}$/;
const TOKEN_IN_NAME = /^(uic[0-9a-z]{8,}) /;
/** Longer than any check takes, so a run still going (a developer's, say) is left alone. */
const STALE_AFTER_MS = 3 * 60 * 60 * 1000;
const SUBSCRIPTION_BY_LOCATION = "LOCATION_ID";

export function newRunToken(now = Date.now()): string {
  return `${TOKEN_PREFIX}${Math.floor(now / 1000).toString(36)}${randomBytes(2).toString("hex")}`;
}

/** A record the run seeds is named with its token, as its courts are, so a later run can find it. */
export function runName(token: string, name: string): string {
  return `${token} ${name}`;
}

export function runEmail(token: string, email: string): string {
  return `${token}.${email}`;
}

/** Copies of the fixture courts for the run: each fixture location id -> the id CaTH gave the copy. */
export async function createRunLocations(api: CathApi, token: string, courts: Court[], fixtureLocationIds: number[]): Promise<Record<string, number>> {
  const locations: Record<string, number> = {};
  for (const fixtureId of [...new Set(fixtureLocationIds)]) {
    const court = courts.find((location) => location.locationId === fixtureId);
    if (!court) {
      throw new Error(`no fixture court ${fixtureId} to copy for the run`);
    }
    const created = (await api("POST", "/test-support/locations", {
      name: `${token} ${court.name}`,
      welshName: `${token} ${court.welshName}`,
      regionIds: court.regionIds,
      subJurisdictionIds: court.subJurisdictionIds
    })) as { locationId: number };
    locations[String(fixtureId)] = created.locationId;
  }
  return locations;
}

/**
 * Removes what runs seeded, then their courts: the run with this token, or every run started more than three hours
 * ago that is not one of `keep`. A run with no courts left has nothing left, as its courts go last, so it counts as
 * removed. One that cannot be removed does not stop the others; it is named in `failed`.
 */
export async function removeRuns(
  api: CathApi,
  which: { token: string } | { staleAt: number; keep: ReadonlySet<string> },
  cleanUp: RunCleanUp
): Promise<RemovedRuns> {
  const locations = (await api("GET", "/test-support/locations")) as { locationId: number; name: string }[];
  const byRun = new Map<string, number[]>("token" in which ? [[which.token, []]] : []);
  for (const location of locations) {
    const token = TOKEN_IN_NAME.exec(location.name)?.[1];
    if (!token) {
      continue;
    }
    const removable = "token" in which ? token === which.token : !which.keep.has(token) && runStartedAt(token) < which.staleAt - STALE_AFTER_MS;
    if (removable) {
      byRun.set(token, [...(byRun.get(token) ?? []), location.locationId]);
    }
  }
  const result: RemovedRuns = { removed: [], failed: [] };
  const withCourts = [...byRun].filter(([, ids]) => ids.length > 0);
  // Fetched once for every run removed, not once per run
  const records = withCourts.length ? await runRecordLists(api, cleanUp.records) : null;
  for (const [token, locationIds] of byRun) {
    try {
      if (records && locationIds.length) {
        await removeRunRecords(api, token, records);
        // The courts go last: while any are left, a later run can find the run and finish removing it
        for (const locationId of locationIds) {
          await removePublicationFiles(api, cleanUp.files, locationId);
          await api("DELETE", "/test-support/artefacts", { locationId: String(locationId) });
        }
        await api("DELETE", "/test-support/subscriptions", { searchType: SUBSCRIPTION_BY_LOCATION, searchValues: locationIds.map(String) });
        await api("DELETE", "/test-support/locations", { locationIds });
      }
      result.removed.push(token);
    } catch (error) {
      result.failed.push(`${token} (${(error as Error).message.split("\n")[0]})`);
    }
  }
  return result;
}

/**
 * The files CaTH stored for what was published to a court: each payload (in `artefact`) and the PDF and Excel files
 * made from it (in `publications`), all named by artefact id. The test-support delete removes only the database rows,
 * so these go first, while the ids can still be found.
 */
async function removePublicationFiles(api: CathApi, files: RunFiles, locationId: number): Promise<void> {
  const artefacts = (await api("GET", `/test-support/artefacts?locationId=${encodeURIComponent(String(locationId))}`)) as { artefactId: string }[];
  for (const { artefactId } of artefacts) {
    for (const container of [files.artefacts, files.publications]) {
      // Listing is by prefix, so a name is only this artefact's when the id is all of it or is followed by a separator
      for (const name of (await container.list(artefactId)).filter((blob) => blob === artefactId || /^[._/-]/.test(blob.slice(artefactId.length)))) {
        await container.delete(name);
      }
    }
  }
}

/** When the run with this token started, from the seconds it carries. */
function runStartedAt(token: string): number {
  return Number.parseInt(token.slice(TOKEN_PREFIX.length, -4), 36) * 1000;
}

async function runRecordLists(api: CathApi, records: RecordsFile): Promise<RunRecordLists> {
  return {
    mediaApplications: records.mediaApplications,
    legacyThirdPartyUsers: (await api("GET", "/test-support/legacy-third-party-users")) as { id: string; name: string }[],
    thirdPartyUsers: (await api("GET", "/test-support/third-party-users")) as { id: string; name: string }[]
  };
}

/**
 * The account-side records the run seeded, found by its token. Audit entries are not named with a token:
 * test-support cannot delete them, so each run reuses the one entry.
 */
async function removeRunRecords(api: CathApi, token: string, records: RunRecordLists): Promise<void> {
  for (const { email } of records.mediaApplications) {
    const application = (await api("GET", `/test-support/media-applications?${new URLSearchParams({ email: runEmail(token, email.toLowerCase()) })}`).catch(
      (error: Error) => {
        if (error.message.includes("failed: 404")) {
          return null;
        }
        throw error;
      }
    )) as { id: string } | null;
    if (application) {
      await api("DELETE", `/test-support/media-applications/${encodeURIComponent(application.id)}`);
    }
  }
  const ownedByRun = (users: { id: string; name: string }[]) => users.filter((user) => user.name.startsWith(runName(token, ""))).map((user) => user.id);
  const legacy = ownedByRun(records.legacyThirdPartyUsers);
  if (legacy.length) {
    await api("DELETE", "/test-support/legacy-third-party-users", { ids: legacy });
  }
  const subscribers = ownedByRun(records.thirdPartyUsers);
  if (subscribers.length) {
    await api("DELETE", "/test-support/third-party-users", { ids: subscribers });
  }
}

/** Where CaTH keeps the files of what is published. */
export interface RunFiles {
  artefacts: BlobContainer;
  publications: BlobContainer;
}

export interface RunCleanUp {
  files: RunFiles;
  records: RecordsFile;
}

export interface RemovedRuns {
  removed: string[];
  failed: string[];
}

interface RunRecordLists {
  mediaApplications: { email: string }[];
  legacyThirdPartyUsers: { id: string; name: string }[];
  thirdPartyUsers: { id: string; name: string }[];
}
