import { beforeAll, describe, expect, it, vi } from "vitest";
import { type Fixtures, loadFixtures } from "../fixtures/fixtures.ts";
import { API, fakeApis, fakeContainer, json, on } from "../service.test-helper.ts";
import { type CathUser, type RecordStore, seedRecords, testSupportRecordStore } from "./records.ts";

const ADMIN: CathUser = { userId: "admin-id", email: "admin@example.com", role: "SYSTEM_ADMIN", provenance: "SSO" };
const MEDIA: CathUser = { userId: "media-id", email: "media@example.com", role: "VERIFIED", provenance: "PI_AAD" };
const RUN = "uicsm9x2kababcd";

let fixtures: Fixtures;
let court: string;

beforeAll(async () => {
  fixtures = await loadFixtures();
  court = String(fixtures.manifest.publications.find((p) => p.id === "civil-and-family-daily-cause-list")?.locationId);
});

describe("seedRecords", () => {
  function fakeStore() {
    return {
      ensureSubscription: vi.fn<RecordStore["ensureSubscription"]>().mockResolvedValue("sub-1"),
      ensureMediaApplication: vi.fn<RecordStore["ensureMediaApplication"]>().mockResolvedValue("app-1"),
      ensureLegacyThirdPartyUser: vi.fn<RecordStore["ensureLegacyThirdPartyUser"]>().mockResolvedValue("legacy-1"),
      ensureThirdPartySubscriber: vi.fn<RecordStore["ensureThirdPartySubscriber"]>().mockResolvedValue("tp-1"),
      ensureAuditEntry: vi.fn<RecordStore["ensureAuditEntry"]>().mockResolvedValue({ id: "audit-1", timestamp: "2026-01-01T00:00:00.000Z" })
    } satisfies RecordStore;
  }

  it("should ensure every record in records.json for the signed-in users, named with the run's token", async () => {
    // Arrange
    const store = fakeStore();

    // Act
    const result = await seedRecords(
      store,
      fixtures,
      { "verified-media": MEDIA, "system-admin": ADMIN },
      { token: RUN, locations: { [court]: 90001 } },
      () => undefined
    );

    // Assert
    expect(store.ensureSubscription).toHaveBeenCalledWith("media-id", "LOCATION_ID", "90001");
    expect(store.ensureMediaApplication).toHaveBeenCalledWith(
      { name: `${RUN} Parity Applicant`, email: `${RUN}.parity.applicant@example.com`, employer: "Parity News" },
      { data: expect.any(Buffer), blobName: "ui-baseline-pending-application.png" }
    );
    expect(store.ensureLegacyThirdPartyUser).toHaveBeenCalledWith(`${RUN} parity-legacy-third-party`);
    expect(store.ensureThirdPartySubscriber).toHaveBeenCalledWith(`${RUN} Parity Third Party Subscriber`);
    // test-support cannot delete an audit entry, so each run reuses the one
    expect(store.ensureAuditEntry).toHaveBeenCalledWith(ADMIN, "MANAGE_USER", "Parity audit entry");
    expect(result).toEqual({
      "location-subscription": { subscriptionId: "sub-1", locationId: "90001" },
      "pending-application": { applicantId: "app-1" },
      "legacy-third-party": { userId: "legacy-1" },
      "third-party-subscriber": { userId: "tp-1" },
      "manage-user-audit": { id: "audit-1", timestamp: "2026-01-01T00:00:00.000Z" }
    });
  });

  it("should subscribe to no court when the run seeded none for the subscription's list, rather than to the real court", async () => {
    // Arrange
    const store = fakeStore();
    const log: string[] = [];

    // Act
    const result = await seedRecords(store, fixtures, { "verified-media": MEDIA }, { token: RUN, locations: {} }, (line) => log.push(line));

    // Assert
    expect(store.ensureSubscription).not.toHaveBeenCalled();
    expect(result["location-subscription"]).toBeUndefined();
    expect(log).toEqual(["not subscribed: location-subscription: the run seeded no court for civil-and-family-daily-cause-list"]);
  });

  it("should skip the records of users who could not be signed in", async () => {
    // Arrange
    const store = fakeStore();

    // Act
    const result = await seedRecords(store, fixtures, {}, { token: RUN, locations: { [court]: 90001 } }, () => undefined);

    // Assert
    expect(store.ensureSubscription).not.toHaveBeenCalled();
    expect(store.ensureAuditEntry).not.toHaveBeenCalled();
    expect(Object.keys(result).toSorted()).toEqual(["legacy-third-party", "pending-application", "third-party-subscriber"]);
  });
});

describe("testSupportRecordStore", () => {
  const base = "/test-support";

  it("should return an existing subscription without creating one", async () => {
    // Arrange
    const apis = fakeApis(on("GET", API.cath, `${base}/subscriptions`, () => json([{ subscriptionId: "s1" }])));
    const store = testSupportRecordStore(API.cath, fakeContainer("files"), apis.fetch);

    // Act
    const id = await store.ensureSubscription("u1", "LOCATION_ID", "91");

    // Assert
    expect(id).toBe("s1");
    expect(apis.calls()).toEqual([`GET ${API.cath}${base}/subscriptions?userId=u1&searchType=LOCATION_ID&searchValue=91`]);
  });

  it("should create a subscription when none matches", async () => {
    // Arrange
    const apis = fakeApis(
      on("GET", API.cath, `${base}/subscriptions`, () => json([])),
      on("POST", API.cath, `${base}/subscriptions`, () => json({ subscriptionId: "s2" }, 201))
    );
    const store = testSupportRecordStore(`${API.cath}/`, fakeContainer("files"), apis.fetch);

    // Act
    const id = await store.ensureSubscription("u1", "LOCATION_ID", "91");

    // Assert
    expect(id).toBe("s2");
    expect(JSON.parse(apis.sent[1]?.body as string)).toEqual({ userId: "u1", searchType: "LOCATION_ID", searchValue: "91" });
  });

  it("should report the method, endpoint, status and body when test-support refuses", async () => {
    // Arrange
    const apis = fakeApis(on("GET", API.cath, `${base}/third-party-users`, () => new Response("down", { status: 503 })));
    const store = testSupportRecordStore(API.cath, fakeContainer("files"), apis.fetch);

    // Act
    const work = store.ensureThirdPartySubscriber("x");

    // Assert
    await expect(work).rejects.toThrow("GET /test-support/third-party-users failed: 503 down");
  });

  describe("ensureMediaApplication", () => {
    const application = { name: "n", email: "e@example.com", employer: "m" };
    const image = { data: Buffer.from("png"), blobName: "ui-baseline-pending-application.png" };

    it("should upload the proof of ID then create the application when test-support has none", async () => {
      // Arrange
      const files = fakeContainer("files");
      const apis = fakeApis(on("POST", API.cath, `${base}/media-applications`, () => json({ id: "m1" }, 201)));
      const store = testSupportRecordStore(API.cath, files, apis.fetch);

      // Act
      const id = await store.ensureMediaApplication(application, image);

      // Assert
      expect(id).toBe("m1");
      expect(files.blobs.get(image.blobName)?.toString()).toBe("png");
      expect(JSON.parse(apis.sent[1]?.body as string)).toEqual({ ...application, status: "PENDING", proofOfIdPath: image.blobName });
    });

    it("should reuse an application that already has its proof of ID", async () => {
      // Arrange
      const files = fakeContainer("files");
      const apis = fakeApis(on("GET", API.cath, `${base}/media-applications`, () => json({ id: "m0", proofOfIdPath: "x.png" })));
      const store = testSupportRecordStore(API.cath, files, apis.fetch);

      // Act
      const id = await store.ensureMediaApplication(application, image);

      // Assert
      expect(id).toBe("m0");
      expect(files.blobs.size).toBe(0);
    });

    it("should make an existing application without its proof of ID again with it, as test-support only takes one at creation", async () => {
      // Arrange
      const apis = fakeApis(
        on("GET", API.cath, `${base}/media-applications`, () => json({ id: "m0", proofOfIdPath: null })),
        on("DELETE", API.cath, `${base}/media-applications/m0`, () => new Response(null, { status: 204 })),
        on("POST", API.cath, `${base}/media-applications`, () => json({ id: "m1" }, 201))
      );
      const store = testSupportRecordStore(API.cath, fakeContainer("files"), apis.fetch);

      // Act
      const id = await store.ensureMediaApplication(application, image);

      // Assert
      expect(id).toBe("m1");
      expect(apis.calls().map((call) => call.split(" ")[0])).toEqual(["GET", "DELETE", "POST"]);
    });

    it("should rethrow a failure other than 404", async () => {
      // Arrange
      const apis = fakeApis(on("GET", API.cath, `${base}/media-applications`, () => new Response("boom", { status: 500 })));
      const store = testSupportRecordStore(API.cath, fakeContainer("files"), apis.fetch);

      // Act
      const work = store.ensureMediaApplication(application, image);

      // Assert
      await expect(work).rejects.toThrow("failed: 500 boom");
    });
  });

  it("should match a legacy third-party user by name before creating one", async () => {
    // Arrange
    let existing: { id: string }[] = [{ id: "l0" }];
    const apis = fakeApis(
      on("GET", API.cath, `${base}/legacy-third-party-users`, () => json(existing)),
      on("POST", API.cath, `${base}/legacy-third-party-users`, () => json({ id: "l1" }, 201))
    );
    const store = testSupportRecordStore(API.cath, fakeContainer("files"), apis.fetch);

    // Act
    const found = await store.ensureLegacyThirdPartyUser("legacy");
    existing = [];
    const created = await store.ensureLegacyThirdPartyUser("legacy");

    // Assert
    expect([found, created]).toEqual(["l0", "l1"]);
    expect(apis.calls()[0]).toBe(`GET ${API.cath}${base}/legacy-third-party-users?name=legacy`);
  });

  it("should match a third-party subscriber by name before creating one", async () => {
    // Arrange
    const apis = fakeApis(
      on("GET", API.cath, `${base}/third-party-users`, () => json([{ id: "t0", name: "Courtel" }])),
      on("POST", API.cath, `${base}/third-party-users`, () => json({ id: "t1" }, 201))
    );
    const store = testSupportRecordStore(API.cath, fakeContainer("files"), apis.fetch);

    // Act
    const found = await store.ensureThirdPartySubscriber("Courtel");
    const created = await store.ensureThirdPartySubscriber(`${RUN} Parity`);

    // Assert
    expect([found, created]).toEqual(["t0", "t1"]);
  });

  it("should return the user's own audit entry or create one as the user, with an ISO timestamp", async () => {
    // Arrange
    let existing: { id: string; timestamp: string }[] = [{ id: "a0", timestamp: "2026-01-01T10:00:00Z" }];
    const apis = fakeApis(
      on("GET", API.cath, `${base}/audit-logs`, () => json(existing)),
      on("POST", API.cath, `${base}/audit-logs`, () => json({ id: "a1", timestamp: "2026-01-02T10:00:00+01:00" }, 201))
    );
    const store = testSupportRecordStore(API.cath, fakeContainer("files"), apis.fetch);

    // Act
    const found = await store.ensureAuditEntry(ADMIN, "MANAGE_USER", "details");
    existing = [];
    const created = await store.ensureAuditEntry(ADMIN, "MANAGE_USER", "details");

    // Assert
    expect(found).toEqual({ id: "a0", timestamp: "2026-01-01T10:00:00.000Z" });
    expect(created).toEqual({ id: "a1", timestamp: "2026-01-02T09:00:00.000Z" });
    expect(apis.calls()[0]).toBe(`GET ${API.cath}${base}/audit-logs?action=MANAGE_USER&details=details&userId=admin-id`);
    expect(JSON.parse(apis.sent[2]?.body as string)).toEqual({ userId: "admin-id", action: "MANAGE_USER", details: "details" });
  });
});
