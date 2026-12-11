import { describe, expect, it } from "vitest";
import type { Court, RecordsFile } from "../fixtures/fixtures.ts";
import { fakeContainer } from "../service.test-helper.ts";
import type { CathApi } from "./api.ts";
import { CATH_RUN_TOKEN, createRunLocations, newRunToken, removeRuns, runEmail, runName } from "./run.ts";

const HOUR = 60 * 60 * 1000;
const STARTED_AT = Date.UTC(2026, 10, 10, 15, 30, 12);
const RUN = newRunToken(STARTED_AT);
const OTHER = newRunToken(STARTED_AT + 60 * 1000);

const RECORDS: RecordsFile = {
  subscriptions: [],
  mediaApplications: [{ id: "pending-application", fullName: "Parity Applicant", email: "Parity.Applicant@example.com", employer: "News", image: "x.png" }],
  legacyThirdPartyUsers: [],
  thirdPartySubscribers: [],
  auditEntries: []
};

interface Call {
  method: string;
  endpoint: string;
  body?: unknown;
}

/** CaTH's test-support holding two runs' courts and records, beside a real court and real records. */
function fakeApi(fail?: (method: string, endpoint: string) => boolean): { api: CathApi; calls: Call[] } {
  const calls: Call[] = [];
  const api: CathApi = async (method, endpoint, body) => {
    calls.push(body === undefined ? { method, endpoint } : { method, endpoint, body });
    if (fail?.(method, endpoint)) {
      throw new Error(`${method} ${endpoint} failed: 500\nmore`);
    }
    if (endpoint === "/test-support/locations" && method === "GET") {
      return [
        { locationId: 91, name: `${RUN} Oxford Combined Court Centre` },
        { locationId: 92, name: `${OTHER} Oxford Combined Court Centre` },
        { locationId: 9, name: "Single Justice Procedure" }
      ];
    }
    if (endpoint === "/test-support/artefacts?locationId=91" && method === "GET") {
      return [{ artefactId: "a1" }];
    }
    if (endpoint.startsWith("/test-support/artefacts?") && method === "GET") {
      return [];
    }
    if (endpoint.startsWith("/test-support/media-applications?")) {
      if (endpoint.includes(encodeURIComponent(`${RUN}.parity.applicant`))) {
        return { id: "m1" };
      }
      throw new Error("GET failed: 404 none");
    }
    if (endpoint === "/test-support/legacy-third-party-users" && method === "GET") {
      return [
        { id: "l1", name: `${RUN} parity-legacy-third-party` },
        { id: "l2", name: "a real legacy user" }
      ];
    }
    if (endpoint === "/test-support/third-party-users" && method === "GET") {
      return [
        { id: "t1", name: `${RUN} Parity Third Party Subscriber` },
        { id: "t2", name: "Courtel" }
      ];
    }
    return null;
  };
  return { api, calls };
}

function cleanUp(fail = false) {
  const artefacts = fakeContainer("artefact", { a1: "payload", a10: "another run's", b9: "payload" });
  const publications = fakeContainer("publications", { "a1.pdf": "pdf", "a1_cy.pdf": "pdf", "a1.xlsx": "xlsx", "b9.pdf": "pdf" });
  if (fail) {
    publications.delete = async () => {
      throw new Error("storage is down");
    };
  }
  return { artefacts, publications, cleanUp: { files: { artefacts, publications }, records: RECORDS } };
}

const deletes = (calls: Call[]) => calls.filter((call) => call.method === "DELETE").map((call) => `${call.endpoint} ${JSON.stringify(call.body ?? null)}`);

describe("newRunToken", () => {
  it("should make a token the run's courts can be found by", () => {
    expect(newRunToken()).toMatch(CATH_RUN_TOKEN);
  });

  it("should make a different token for each run started in the same second", () => {
    // Act
    const tokens = new Set(Array.from({ length: 20 }, () => newRunToken(STARTED_AT)));

    // Assert
    expect(tokens.size).toBeGreaterThan(1);
  });

  it("should name and address what a run seeds with its token", () => {
    expect(runName(RUN, "Courtel")).toBe(`${RUN} Courtel`);
    expect(runEmail(RUN, "a@example.com")).toBe(`${RUN}.a@example.com`);
  });
});

describe("createRunLocations", () => {
  const court: Court = {
    locationId: 9,
    name: "Single Justice Procedure",
    welshName: "Gweithdrefn Un Ynad",
    regionIds: [1],
    subJurisdictionIds: [2],
    regions: [],
    jurisdictions: [],
    subJurisdictions: []
  };

  it("should copy each fixture court once under the run's token, mapping it to CaTH's id for the copy", async () => {
    // Arrange
    const calls: Call[] = [];
    const api: CathApi = async (method, endpoint, body) => {
      calls.push({ method, endpoint, body });
      return { locationId: 90009 };
    };

    // Act
    const locations = await createRunLocations(api, RUN, [court], [9, 9]);

    // Assert
    expect(locations).toEqual({ "9": 90009 });
    expect(calls).toEqual([
      {
        method: "POST",
        endpoint: "/test-support/locations",
        body: { name: `${RUN} Single Justice Procedure`, welshName: `${RUN} Gweithdrefn Un Ynad`, regionIds: [1], subJurisdictionIds: [2] }
      }
    ]);
  });

  it("should fail for a court the fixtures do not have", async () => {
    await expect(createRunLocations(async () => null, RUN, [court], [4])).rejects.toThrow("no fixture court 4 to copy for the run");
  });
});

describe("removeRuns", () => {
  it("should remove a run's records, then what was published to its courts, then its courts, leaving everything else", async () => {
    // Arrange
    const { api, calls } = fakeApi();

    // Act
    const result = await removeRuns(api, { token: RUN }, cleanUp().cleanUp);

    // Assert
    expect(result).toEqual({ removed: [RUN], failed: [] });
    expect(deletes(calls)).toEqual([
      "/test-support/media-applications/m1 null",
      '/test-support/legacy-third-party-users {"ids":["l1"]}',
      '/test-support/third-party-users {"ids":["t1"]}',
      '/test-support/artefacts {"locationId":"91"}',
      '/test-support/subscriptions {"searchType":"LOCATION_ID","searchValues":["91"]}',
      '/test-support/locations {"locationIds":[91]}'
    ]);
  });

  it("should look a run's media application up by its token and the lower-cased fixture email", async () => {
    // Arrange
    const { api, calls } = fakeApi();

    // Act
    await removeRuns(api, { token: RUN }, cleanUp().cleanUp);

    // Assert
    expect(calls).toContainEqual({
      method: "GET",
      endpoint: `/test-support/media-applications?${new URLSearchParams({ email: `${RUN}.parity.applicant@example.com` })}`
    });
  });

  it("should remove what was published to a run's courts from storage, by the full artefact id, before its database rows", async () => {
    // Arrange
    const { api } = fakeApi();
    const files = cleanUp();

    // Act
    await removeRuns(api, { token: RUN }, files.cleanUp);

    // Assert
    expect([...files.artefacts.blobs.keys()]).toEqual(["a10", "b9"]);
    expect([...files.publications.blobs.keys()]).toEqual(["b9.pdf"]);
  });

  it("should leave a run's rows for a later run, and name it, when its files cannot be removed", async () => {
    // Arrange
    const { api, calls } = fakeApi();

    // Act
    const result = await removeRuns(api, { token: RUN }, cleanUp(true).cleanUp);

    // Assert
    expect(result).toEqual({ removed: [], failed: [`${RUN} (storage is down)`] });
    expect(calls.some((call) => call.method === "DELETE" && call.endpoint === "/test-support/artefacts")).toBe(false);
  });

  it("should try every stale run, then name the ones it could not remove", async () => {
    // Arrange
    const { api, calls } = fakeApi((method, endpoint) => method === "DELETE" && endpoint === "/test-support/legacy-third-party-users");

    // Act
    const result = await removeRuns(api, { staleAt: STARTED_AT + 4 * HOUR, keep: new Set() }, cleanUp().cleanUp);

    // Assert
    expect(result).toEqual({ removed: [OTHER], failed: [`${RUN} (DELETE /test-support/legacy-third-party-users failed: 500)`] });
    expect(calls).toContainEqual({ method: "DELETE", endpoint: "/test-support/locations", body: { locationIds: [92] } });
    expect(calls).not.toContainEqual({ method: "DELETE", endpoint: "/test-support/locations", body: { locationIds: [91] } });
  });

  it("should fetch the user lists once for every run it removes, not once per run", async () => {
    // Arrange
    const { api, calls } = fakeApi();

    // Act
    await removeRuns(api, { staleAt: STARTED_AT + 4 * HOUR, keep: new Set() }, cleanUp().cleanUp);

    // Assert
    const listFetches = calls.filter((call) => call.method === "GET" && call.endpoint.endsWith("third-party-users"));
    expect(listFetches.map((call) => call.endpoint)).toEqual(["/test-support/legacy-third-party-users", "/test-support/third-party-users"]);
  });

  it("should leave runs that started less than three hours before, as they may still be going", async () => {
    // Arrange
    const { api, calls } = fakeApi();

    // Act
    const result = await removeRuns(api, { staleAt: STARTED_AT + 2 * HOUR, keep: new Set() }, cleanUp().cleanUp);

    // Assert
    expect(result).toEqual({ removed: [], failed: [] });
    expect(deletes(calls)).toEqual([]);
  });

  it("should never touch a stale run the hub says is still going", async () => {
    // Arrange
    const { api, calls } = fakeApi();

    // Act
    const result = await removeRuns(api, { staleAt: STARTED_AT + 4 * HOUR, keep: new Set([RUN]) }, cleanUp().cleanUp);

    // Assert
    expect(result).toEqual({ removed: [OTHER], failed: [] });
    expect(deletes(calls)).not.toContain('/test-support/locations {"locationIds":[91]}');
  });

  it("should count a run with no courts left as removed, fetching nothing more", async () => {
    // Arrange
    const { api, calls } = fakeApi();

    // Act
    const result = await removeRuns(api, { token: "uicnotarun0000" }, cleanUp().cleanUp);

    // Assert
    expect(result).toEqual({ removed: ["uicnotarun0000"], failed: [] });
    expect(calls.map((call) => call.endpoint)).toEqual(["/test-support/locations"]);
  });

  it("should name a run as not removed when looking up its media application fails other than with 404", async () => {
    // Arrange
    const { api } = fakeApi((_method, endpoint) => endpoint.startsWith("/test-support/media-applications?"));

    // Act
    const result = await removeRuns(api, { token: RUN }, cleanUp().cleanUp);

    // Assert
    expect(result.failed).toEqual([
      `${RUN} (GET ${`/test-support/media-applications?${new URLSearchParams({ email: `${RUN}.parity.applicant@example.com` })}`} failed: 500)`
    ]);
  });
});
