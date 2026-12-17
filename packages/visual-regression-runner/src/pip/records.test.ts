import { beforeAll, describe, expect, it } from "vitest";
import { type Fixtures, loadFixtures, type SeedResult } from "../fixtures/fixtures.ts";
import { API, json, on } from "../service.test-helper.ts";
import { fakePip } from "./pip.test-helper.ts";
import { type PipUser, seedRecords } from "./records.ts";

const RUN = { token: "uib0a1b2c", startedAt: "2026-12-11T10:00:00.000Z", locationIdBase: 10_300_000 };
const PUBLICATIONS: SeedResult["publications"] = {
  "civil-and-family-daily-cause-list": {
    artefactId: "artefact-a",
    locationId: 10_300_001,
    metadata: { contentDate: "", displayFrom: "", displayTo: "", type: "LIST", language: "ENGLISH", sensitivity: "PUBLIC", provenance: "MANUAL_UPLOAD" }
  }
};
const OWNERS: Record<string, PipUser> = {
  "verified-media": { userId: "pip-media", email: "test@example.com", roles: "VERIFIED", userProvenance: "PI_AAD" },
  "system-admin": { userId: "pip-admin", email: "test@example.com", roles: "SYSTEM_ADMIN", userProvenance: "PI_AAD" }
};

let fixtures: Fixtures;

beforeAll(async () => {
  fixtures = await loadFixtures();
});

describe("seedRecords", () => {
  it("should create each record under the run's token, owned by the signed-in pip user", async () => {
    // Arrange
    const pip = fakePip();

    // Act
    const records = await seedRecords(pip.api, fixtures, PUBLICATIONS, RUN, OWNERS);

    // Assert
    expect(records).toEqual({
      "location-subscription": { subscriptionId: "subscription-1", locationId: "10300001" },
      "pending-application": { applicantId: "applicant-2", imageId: "image-3" },
      "legacy-third-party": { userId: "user-4" },
      "third-party-subscriber": { userId: "subscriber-5" },
      "manage-user-audit": { id: "audit-6", timestamp: "2026-12-11T10:15:30.123Z" }
    });
    expect(pip.state.subscriptions).toEqual([{ subscriptionId: "subscription-1", userId: "pip-media", locationId: "10300001" }]);
    expect(pip.state.applications[0]?.email).toBe("uib0a1b2c.parity.applicant@example.com");
    expect(pip.state.accounts[0]).toMatchObject({ provenanceUserId: "uib0a1b2c-parity-legacy-third-party", email: "uib0a1b2c.legacy-third-party@example.com" });
    expect(pip.state.thirdParties[0]?.name).toBe("uib0a1b2c Parity Third Party Subscriber");
    expect(pip.state.audits[0]?.userEmail).toMatch(/^uib0a1b2c\./);
    const subscription = pip.apis.sent.find((request) => request.method === "POST" && request.url.pathname === "/subscription");
    expect(JSON.parse(subscription?.body as string)).toMatchObject({ locationName: "court 10300001", searchType: "LOCATION_ID", userId: "pip-media" });
  });

  it("should find what an earlier seeding of the run made rather than make it again", async () => {
    // Arrange
    const pip = fakePip();
    const first = await seedRecords(pip.api, fixtures, PUBLICATIONS, RUN, OWNERS);

    // Act
    const second = await seedRecords(pip.api, fixtures, PUBLICATIONS, RUN, OWNERS);

    // Assert
    expect(second).toEqual(first);
    expect([pip.state.subscriptions, pip.state.applications, pip.state.accounts, pip.state.thirdParties, pip.state.audits].map((list) => list.length)).toEqual([
      1, 1, 1, 1, 1
    ]);
  });

  it("should make no subscription or audit entry for a fixture user with no test account", async () => {
    // Arrange
    const pip = fakePip();

    // Act
    const records = await seedRecords(pip.api, fixtures, PUBLICATIONS, RUN, {});

    // Assert
    expect(Object.keys(records).toSorted((a, b) => (a < b ? -1 : Number(a > b)))).toEqual([
      "legacy-third-party",
      "pending-application",
      "third-party-subscriber"
    ]);
    expect(pip.state.subscriptions).toEqual([]);
    expect(pip.state.audits).toEqual([]);
  });

  it("should fail when a record's publication was not seeded", async () => {
    // Arrange
    const pip = fakePip();

    // Act
    const work = seedRecords(pip.api, fixtures, {}, RUN, OWNERS);

    // Assert
    await expect(work).rejects.toThrow("missing publication civil-and-family-daily-cause-list");
  });

  it("should fail when pip does not list a subscription or subscriber it said it created", async () => {
    // Arrange
    const lostSubscription = fakePip(on("POST", API.pipAccount, "/subscription", () => json({}, 201)));
    const lostSubscriber = fakePip(on("POST", API.pipAccount, "/third-party", () => json({}, 201)));

    // Act
    const works = [
      seedRecords(lostSubscription.api, fixtures, PUBLICATIONS, RUN, OWNERS),
      seedRecords(lostSubscriber.api, fixtures, PUBLICATIONS, RUN, OWNERS)
    ];

    // Assert
    await expect(works[0]).rejects.toThrow("missing location-subscription after creating it");
    await expect(works[1]).rejects.toThrow("missing third-party-subscriber after creating it");
  });

  it("should read a user's subscriptions as none when pip lists no location subscriptions", async () => {
    // Arrange
    let created = false;
    const pip = fakePip(
      on("GET", API.pipAccount, /^\/subscription\/user\//, () =>
        json(created ? { locationSubscriptions: [{ subscriptionId: "s9", locationId: 10_300_001 }] } : {})
      ),
      on("POST", API.pipAccount, "/subscription", () => {
        created = true;
        return json({}, 201);
      })
    );

    // Act
    const records = await seedRecords(pip.api, fixtures, PUBLICATIONS, RUN, OWNERS);

    // Assert
    expect(records["location-subscription"]).toEqual({ subscriptionId: "s9", locationId: "10300001" });
  });
});

describe("seedRecords with fixtures that do not hold together", () => {
  it("should fail when a record names a user the fixtures do not have", async () => {
    // Arrange
    const pip = fakePip();

    // Act
    const work = seedRecords(pip.api, { ...fixtures, users: [] }, PUBLICATIONS, RUN, OWNERS);

    // Assert
    await expect(work).rejects.toThrow("missing fixture user verified-media");
  });
});
