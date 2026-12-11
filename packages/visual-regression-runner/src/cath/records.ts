import path from "node:path";
import type { BlobContainer } from "@hmcts-cft/ui-baseline/src/index.ts";
import { type Fixtures, readFixtureFile, required } from "../fixtures/fixtures.ts";
import { withoutTrailingSlashes } from "../spec.ts";
import { runEmail, runName } from "./run.ts";

/**
 * Creates the account-side records in records.json in CaTH AAT through test-support, the counterpart of pip's, so
 * pages that show them have the same data as the baseline. Each is matched on its natural key first, so running again
 * never duplicates what pages list. What is seeded is named with the run's token, so the run removes it, and
 * subscriptions go to the run's courts, never to a real court, where they would be sent every list anyone publishes
 * there; one whose court the run did not seed is left out. The proof of ID goes to CaTH's files container, as the
 * create-media-account form stores it.
 */
export async function seedRecords(
  store: RecordStore,
  fixtures: Fixtures,
  cathUsers: Record<string, CathUser>,
  run: SeedRun,
  log: (line: string) => void
): Promise<SeedRecords> {
  const { records } = fixtures;
  const result: SeedRecords = {};

  for (const subscription of records.subscriptions) {
    const user = cathUsers[subscription.user];
    // The owner could not be signed in, so neither can their pages
    if (!user) {
      continue;
    }
    const publication = required(
      fixtures.manifest.publications.find((p) => p.id === subscription.publication),
      `publication ${subscription.publication}`
    );
    const runLocation = run.locations[String(publication.locationId)];
    if (runLocation === undefined) {
      log(`not subscribed: ${subscription.id}: the run seeded no court for ${publication.id}`);
      continue;
    }
    const searchValue = String(runLocation);
    const subscriptionId = await store.ensureSubscription(user.userId, subscription.searchType, searchValue);
    result[subscription.id] = { subscriptionId, locationId: searchValue };
  }

  for (const application of records.mediaApplications) {
    const extension = path.extname(application.image);
    // Named for the fixture, not the run, so each run overwrites the one blob rather than leaving one behind
    const applicantId = await store.ensureMediaApplication(
      { name: runName(run.token, application.fullName), email: runEmail(run.token, application.email.toLowerCase()), employer: application.employer },
      { data: await readFixtureFile(fixtures, application.image), blobName: `ui-baseline-${application.id}${extension}` }
    );
    result[application.id] = { applicantId };
  }

  // pip's legacy third-party users are named by their provenance id, which is what its pages show
  for (const legacy of records.legacyThirdPartyUsers) {
    result[legacy.id] = { userId: await store.ensureLegacyThirdPartyUser(runName(run.token, legacy.provenanceUserId)) };
  }

  for (const subscriber of records.thirdPartySubscribers) {
    result[subscriber.id] = { userId: await store.ensureThirdPartySubscriber(runName(run.token, subscriber.name)) };
  }

  for (const entry of records.auditEntries) {
    const user = cathUsers[entry.user];
    if (!user) {
      continue;
    }
    // Not named with the run's token: test-support cannot delete an audit entry, so the user's one entry for it is
    // reused by every run rather than a new one written each time
    const { id, timestamp } = await store.ensureAuditEntry(user, entry.action, entry.details);
    result[entry.id] = { id, timestamp };
  }

  return result;
}

/** The records through CaTH's test-support. The proof of ID is uploaded to `files`, CaTH's files container. */
export function testSupportRecordStore(apiUrl: string, files: BlobContainer, send: typeof fetch): RecordStore {
  const base = `${withoutTrailingSlashes(apiUrl)}/test-support`;
  const api = async <T>(method: string, endpoint: string, body?: unknown): Promise<T> => {
    const response = await send(`${base}${endpoint}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!response.ok) {
      throw new Error(`${method} /test-support${endpoint} failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
    }
    return (response.status === 204 ? null : await response.json()) as T;
  };
  const query = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;
  return {
    async ensureSubscription(userId, searchType, searchValue) {
      const [found] = await api<{ subscriptionId: string }[]>("GET", `/subscriptions${query({ userId, searchType, searchValue })}`);
      return (found ?? (await api<{ subscriptionId: string }>("POST", "/subscriptions", { userId, searchType, searchValue }))).subscriptionId;
    },
    async ensureMediaApplication(application, image) {
      // test-support answers 404 for an email with no application
      const existing = await api<{ id: string; proofOfIdPath: string | null }>("GET", `/media-applications${query({ email: application.email })}`).catch(
        (error: Error) => {
          if (error.message.includes("failed: 404")) {
            return null;
          }
          throw error;
        }
      );
      if (existing?.proofOfIdPath) {
        return existing.id;
      }
      // test-support takes the proof of ID's path at creation only, so an application without one is made again with
      // it, uploaded first under its fixed name
      if (existing) {
        await api("DELETE", `/media-applications/${encodeURIComponent(existing.id)}`);
      }
      await files.upload(image.blobName, image.data, "image/png");
      return (await api<{ id: string }>("POST", "/media-applications", { ...application, status: "PENDING", proofOfIdPath: image.blobName })).id;
    },
    async ensureLegacyThirdPartyUser(name) {
      const [found] = await api<{ id: string }[]>("GET", `/legacy-third-party-users${query({ name })}`);
      return (found ?? (await api<{ id: string }>("POST", "/legacy-third-party-users", { name }))).id;
    },
    async ensureThirdPartySubscriber(name) {
      const found = (await api<{ id: string; name: string }[]>("GET", "/third-party-users")).find((user) => user.name === name);
      return (found ?? (await api<{ id: string }>("POST", "/third-party-users", { name }))).id;
    },
    async ensureAuditEntry(user, action, details) {
      // The user's own entry, never someone else's with the same action and details
      const [found] = await api<{ id: string; timestamp: string }[]>("GET", `/audit-logs${query({ action, details, userId: user.userId })}`);
      const entry = found ?? (await api<{ id: string; timestamp: string }>("POST", "/audit-logs", { userId: user.userId, action, details }));
      return { id: entry.id, timestamp: new Date(entry.timestamp).toISOString() };
    }
  };
}

export type SeedRecords = Record<string, Record<string, string>>;

export interface CathUser {
  userId: string;
  email: string;
  role: string;
  provenance: string;
}

export interface SeedRun {
  token: string;
  /** Each fixture location id -> the run's copy of it. */
  locations: Record<string, number>;
}

export interface RecordStore {
  ensureSubscription(userId: string, searchType: string, searchValue: string): Promise<string>;
  ensureMediaApplication(application: { name: string; email: string; employer: string }, image: { data: Buffer; blobName: string }): Promise<string>;
  ensureLegacyThirdPartyUser(name: string): Promise<string>;
  ensureThirdPartySubscriber(name: string): Promise<string>;
  ensureAuditEntry(user: CathUser, action: string, details: string): Promise<{ id: string; timestamp: string }>;
}
