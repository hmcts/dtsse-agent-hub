import { type Fixtures, readFixtureFile, required, type SeedResult } from "../fixtures/fixtures.ts";
import type { PipApi } from "./api.ts";
import { type PipRun, runEmail, runName } from "./run.ts";

/**
 * Creates the account-side records in records.json through pip account-management's own API, matching each on its
 * natural key first so re-seeding never duplicates what pages list. Records a user owns (a subscription, an audit
 * entry) belong to the pip user the pages are captured as, the signed-in test account (owners); a fixture user with
 * no test account owns nothing. Everything made here carries the run's token, so the clean-up finds it.
 */
export async function seedRecords(
  api: PipApi,
  fixtures: Fixtures,
  publications: SeedResult["publications"],
  run: PipRun,
  owners: Record<string, PipUser>
): Promise<SeedRecords> {
  const { records } = fixtures;
  const byId = new Map(fixtures.users.map((user) => [user.id, user]));
  const ownerOf = (fixtureUserId: string): PipUser | null => owners[required(byId.get(fixtureUserId), `fixture user ${fixtureUserId}`).id] ?? null;
  const result: SeedRecords = {};

  for (const subscription of records.subscriptions) {
    const user = ownerOf(subscription.user);
    const publication = required(publications[subscription.publication], `publication ${subscription.publication}`);
    if (!user) {
      continue;
    }
    const locationId = String(publication.locationId);
    if (!(await findLocationSubscription(api, user.userId, locationId))) {
      const location = (await api.json("data", `/locations/${locationId}`)) as { name: string };
      await api.json("account", "/subscription", {
        method: "POST",
        body: {
          channel: "EMAIL",
          searchType: subscription.searchType,
          searchValue: locationId,
          locationName: location.name,
          listType: null,
          userId: user.userId
        }
      });
    }
    result[subscription.id] = {
      subscriptionId: required((await findLocationSubscription(api, user.userId, locationId)) ?? undefined, `${subscription.id} after creating it`),
      locationId
    };
  }

  for (const application of records.mediaApplications) {
    const email = runEmail(run, application.email);
    let found = ((await api.json("account", "/application")) as MediaApplication[]).find((candidate) => candidate.email === email);
    if (!found) {
      const form = new FormData();
      form.append("fullName", application.fullName);
      form.append("email", email);
      form.append("employer", application.employer);
      form.append("status", "PENDING");
      form.append("file", new Blob([new Uint8Array(await readFixtureFile(fixtures, application.image))], { type: "image/png" }), "id.png");
      found = (await api.json("account", "/application", { method: "POST", body: form })) as MediaApplication;
    }
    result[application.id] = { applicantId: found.id, imageId: found.image };
  }

  for (const legacy of records.legacyThirdPartyUsers) {
    // The run's own, so it neither finds another run's nor survives the clean-up
    const provenanceUserId = `${run.token}-${legacy.provenanceUserId}`;
    const lookup = await api.request("account", `/account/provenance/THIRD_PARTY/${provenanceUserId}`);
    if (!lookup.ok) {
      await api.json("account", "/account/add/pi", {
        method: "POST",
        body: [
          {
            email: runEmail(run, `${legacy.id}@example.com`),
            forenames: "Parity",
            surname: "ThirdParty",
            userProvenance: "THIRD_PARTY",
            provenanceUserId,
            roles: legacy.role
          }
        ]
      });
    }
    const { userId } = (await api.json("account", `/account/provenance/THIRD_PARTY/${provenanceUserId}`)) as { userId: string };
    result[legacy.id] = { userId };
  }

  for (const subscriber of records.thirdPartySubscribers) {
    const name = runName(run, subscriber.name);
    const findSubscriber = async () =>
      ((await api.json("account", "/third-party")) as { userId: string; name: string }[]).find((candidate) => candidate.name === name);
    // pip's create response does not include the new subscriber's id, so it is read back from the list
    if (!(await findSubscriber())) {
      await api.json("account", "/third-party", { method: "POST", body: { name } });
    }
    result[subscriber.id] = { userId: required(await findSubscriber(), `${subscriber.id} after creating it`).userId };
  }

  for (const entry of records.auditEntries) {
    const user = ownerOf(entry.user);
    if (!user) {
      continue;
    }
    // The clean-up deletes audit entries by email, so a run's are under its own
    const email = runEmail(run, required(byId.get(entry.user), entry.user).email);
    const audits = (await api.json("account", "/audit?pageSize=500")) as { content: AuditLog[] };
    let found = audits.content.find((audit) => audit.details === entry.details && audit.userEmail === email);
    if (!found) {
      found = (await api.json("account", "/audit", {
        method: "POST",
        body: { userId: user.userId, userEmail: email, roles: user.roles, userProvenance: user.userProvenance, action: entry.action, details: entry.details }
      })) as AuditLog;
    }
    result[entry.id] = { id: found.id, timestamp: found.timestamp };
  }

  return result;
}

async function findLocationSubscription(api: PipApi, userId: string, locationId: string): Promise<string | null> {
  const subscriptions = (await api.json("account", `/subscription/user/${userId}`)) as {
    locationSubscriptions?: { subscriptionId: string; locationId: string }[];
  };
  return subscriptions.locationSubscriptions?.find((subscription) => String(subscription.locationId) === locationId)?.subscriptionId ?? null;
}

export type SeedRecords = Record<string, Record<string, string>>;

export interface PipUser {
  userId: string;
  email: string;
  roles: string;
  userProvenance: string;
}

interface MediaApplication {
  id: string;
  email: string;
  image: string;
}

interface AuditLog {
  id: string;
  details: string;
  timestamp: string;
  userEmail?: string;
}
