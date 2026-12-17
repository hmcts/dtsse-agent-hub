import type { StorageSpec } from "@hmcts-cft/ui-baseline/src/index.ts";
import { describe, expect, it } from "vitest";
import { cathApi } from "./cath/api.ts";
import { newRunToken } from "./cath/run.ts";
import type { Fixtures } from "./fixtures/fixtures.ts";
import type { Engine } from "./flow.ts";
import { fakeHub } from "./hub.test-helper.ts";
import { cathCleanUp, removeLeftovers } from "./leftovers.ts";
import { pipApi } from "./pip/api.ts";
import { seedLedger } from "./seeds.ts";
import { API, accepted, fakeApis, fakeContainer, json, on, type Route, specFor } from "./service.test-helper.ts";
import type { RunSpec } from "./spec.ts";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const RECORDS = { subscriptions: [], mediaApplications: [], legacyThirdPartyUsers: [], thirdPartySubscribers: [], auditEntries: [] };
const CLEAN_UP = { files: { artefacts: fakeContainer("artefact"), publications: fakeContainer("publications") }, records: RECORDS };

/** pip's data-management `/locations`, with a court named for each token, and every delete accepted unless refused. */
function pipRoutes(names: string[], refuse: string[] = []): Route[] {
  return [
    on("GET", API.pipData, "/locations", () => json(names.map((name, index) => ({ locationId: index, name })))),
    (request) => (refuse.some((token) => request.url.pathname.endsWith(`/${token}`)) ? new Response("nope", { status: 500 }) : undefined),
    on("DELETE", API.pipData, /^\/testing-support\//, () => new Response(null, { status: 204 })),
    on("DELETE", API.pipAccount, /^\/testing-support\//, () => new Response(null, { status: 204 }))
  ];
}

/** CaTH's test-support, with a court named for each token; a run with `refuse` in its token cannot be removed. */
function cathRoutes(names: string[], refuse?: string): Route[] {
  return [
    on("GET", API.cath, "/test-support/locations", () => json(names.map((name, index) => ({ locationId: 100 + index, name })))),
    on("GET", API.cath, /third-party-users$/, () => json([])),
    on("GET", API.cath, "/test-support/artefacts", () => json([])),
    (request) =>
      refuse &&
      request.method === "DELETE" &&
      request.url.pathname === "/test-support/locations" &&
      String(request.body).includes(String(100 + names.findIndex((n) => n.includes(refuse))))
        ? new Response("busy", { status: 500 })
        : undefined,
    accepted
  ];
}

function setUp(spec: RunSpec, routes: Route[]) {
  const apis = fakeApis(...routes);
  const hub = fakeHub(spec);
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  return {
    apis,
    hub,
    lines,
    options: {
      spec,
      ledger: seedLedger(hub.hub, log),
      log,
      pip: async () => pipApi({ data: API.pipData, account: API.pipAccount }, { data: "d", account: "a" }, apis.fetch),
      cath: cathApi(API.cath, apis.fetch),
      cathCleanUp: () => CLEAN_UP,
      now: () => NOW
    }
  };
}

const deletedPipTokens = (apis: ReturnType<typeof fakeApis>) => [
  ...new Set(apis.sent.filter((r) => r.method === "DELETE").map((r) => r.url.pathname.split("/").at(-1)))
];

describe("removeLeftovers on pip", () => {
  it("should remove pip's leftovers and the courts' runs no running run holds, never its own or an active one", async () => {
    // Arrange
    const spec = specFor({
      seeds: {
        leftover: [
          { service: "pip", token: "uibaaaaaa" },
          { service: "pip", token: "uib111111" },
          { service: "pip", token: "not-a-token" }
        ],
        active: [{ service: "pip", token: "uibbbbbbb" }]
      }
    });
    const { apis, hub, options } = setUp(spec, pipRoutes(["uibcccccc Oxford", "uibbbbbbb Oxford", "uib111111 Leeds", "Real Court", "uibcccccc Leeds"]));

    // Act
    await removeLeftovers({ ...options, own: { service: "pip", token: "uib111111" } });

    // Assert
    expect(deletedPipTokens(apis)).toEqual(["uibaaaaaa", "uibcccccc"]);
    expect(apis.sent.some((r) => r.url.origin === API.cath)).toBe(false);
    expect(hub.seeds).toEqual([
      {
        removed: [
          { service: "pip", token: "uibaaaaaa" },
          { service: "pip", token: "uibcccccc" }
        ]
      }
    ]);
  });

  it("should leave a run that cannot be removed for a later run, and still remove the rest", async () => {
    // Arrange
    const spec = specFor({ seeds: { leftover: [{ service: "pip", token: "uibaaaaaa" }], active: [] } });
    const { hub, lines, options } = setUp(spec, pipRoutes(["uibcccccc Oxford"], ["uibaaaaaa"]));

    // Act
    await removeLeftovers({ ...options, own: { service: "pip", token: "uib111111" } });

    // Assert
    expect(lines).toContainEqual(expect.stringMatching(/^left for a later run: pip run uibaaaaaa: deleting run uibaaaaaa's subscriptions failed: 500/));
    expect(hub.seeds).toEqual([{ removed: [{ service: "pip", token: "uibcccccc" }] }]);
  });

  it("should not stop the run when pip cannot be reached at all", async () => {
    // Arrange
    const spec = specFor({ seeds: { leftover: [{ service: "pip", token: "uibaaaaaa" }], active: [] } });
    const { hub, lines, options } = setUp(spec, []);

    // Act
    await removeLeftovers({
      ...options,
      own: { service: "pip", token: "uib111111" },
      pip: async () => {
        throw new Error("Entra ID refused a token for pip data-management: 401\nmore");
      }
    });

    // Assert
    expect(lines).toEqual(["left for a later run: pip's leftovers: Entra ID refused a token for pip data-management: 401"]);
    expect(hub.seeds).toEqual([]);
  });

  it("should remove pip's leftovers without listing pip when the run seeds CaTH", async () => {
    // Arrange
    const spec = specFor({ seeds: { leftover: [{ service: "pip", token: "uibaaaaaa" }], active: [] } });
    const { apis, options } = setUp(spec, [...pipRoutes(["uibcccccc Oxford"]), ...cathRoutes([])]);

    // Act
    await removeLeftovers({ ...options, own: { service: "cath", token: newRunToken(NOW) } });

    // Assert
    expect(deletedPipTokens(apis)).toEqual(["uibaaaaaa"]);
    expect(apis.sent.some((r) => r.url.origin === API.pipData && r.url.pathname === "/locations")).toBe(false);
  });
});

describe("removeLeftovers on CaTH", () => {
  it("should remove CaTH's leftovers by token and runs over three hours old, never its own or an active one", async () => {
    // Arrange
    const own = newRunToken(NOW - 4 * HOUR);
    const leftover = newRunToken(NOW - HOUR);
    const stale = newRunToken(NOW - 5 * HOUR);
    const staleButActive = newRunToken(NOW - 6 * HOUR);
    const fresh = newRunToken(NOW - 2 * HOUR);
    const spec = specFor({
      seeds: { leftover: [{ service: "cath", token: leftover }], active: [{ service: "cath", token: staleButActive }] }
    });
    const names = [`${leftover} Oxford`, `${stale} Oxford`, `${staleButActive} Oxford`, `${fresh} Oxford`, `${own} Oxford`, "Real Court"];
    const { apis, hub, options } = setUp(spec, cathRoutes(names));

    // Act
    await removeLeftovers({ ...options, own: { service: "cath", token: own } });

    // Assert
    const removedCourts = apis.sent.filter((r) => r.method === "DELETE" && r.url.pathname === "/test-support/locations").map((r) => JSON.parse(String(r.body)));
    expect(removedCourts).toEqual([{ locationIds: [100] }, { locationIds: [101] }]);
    expect(hub.seeds).toEqual([
      {
        removed: [
          { service: "cath", token: leftover },
          { service: "cath", token: stale }
        ]
      }
    ]);
    expect(apis.sent.some((r) => r.url.origin === API.pipData)).toBe(false);
  });

  it("should leave a CaTH run that cannot be removed for a later run, and still report the rest", async () => {
    // Arrange
    const leftover = newRunToken(NOW - HOUR);
    const stale = newRunToken(NOW - 5 * HOUR);
    const spec = specFor({ seeds: { leftover: [{ service: "cath", token: leftover }], active: [] } });
    const { hub, lines, options } = setUp(spec, cathRoutes([`${leftover} Oxford`, `${stale} Oxford`], stale));

    // Act
    await removeLeftovers({ ...options, own: { service: "cath", token: newRunToken(NOW) } });

    // Assert
    expect(lines).toContainEqual(`left for a later run: ${stale} (DELETE /test-support/locations failed: 500 busy)`);
    expect(hub.seeds).toEqual([{ removed: [{ service: "cath", token: leftover }] }]);
  });

  it("should remove CaTH's leftovers by token alone when the run seeds pip", async () => {
    // Arrange
    const leftover = newRunToken(NOW - HOUR);
    const stale = newRunToken(NOW - 5 * HOUR);
    const spec = specFor({ seeds: { leftover: [{ service: "cath", token: leftover }], active: [] } });
    const { apis, hub, options } = setUp(spec, [...pipRoutes([]), ...cathRoutes([`${stale} Oxford`])]);

    // Act
    await removeLeftovers({ ...options, own: { service: "pip", token: "uib111111" } });

    // Assert
    expect(hub.seeds).toEqual([{ removed: [{ service: "cath", token: leftover }] }]);
    expect(apis.sent.some((r) => r.method === "DELETE" && r.url.origin === API.cath)).toBe(false);
  });

  it("should not stop the run when CaTH cannot be reached", async () => {
    // Arrange
    const spec = specFor();
    const { lines, options } = setUp(spec, [on("GET", API.cath, "/test-support/locations", () => new Response("down", { status: 503 }))]);

    // Act
    await removeLeftovers({ ...options, own: { service: "cath", token: newRunToken(NOW) } });

    // Assert
    expect(lines).toEqual(["left for a later run: CaTH's leftovers: GET /test-support/locations failed: 503 down"]);
  });
});

describe("cathCleanUp", () => {
  it("should open CaTH's artefact and publications containers with CaTH's storage, and hand on the fixture records", () => {
    // Arrange
    const opened: StorageSpec[] = [];
    const openBlobContainer = (storage: StorageSpec) => {
      opened.push(storage);
      return fakeContainer(storage.container);
    };
    const engine = { openBlobContainer } as unknown as Engine;
    const fixtures = { records: RECORDS } as unknown as Fixtures;

    // Act
    const cleanUp = cathCleanUp({ engine, spec: specFor(), fixtures });

    // Assert
    expect(opened).toEqual([
      { connectionString: "secret-cath_storage_connection_string", container: "artefact" },
      { connectionString: "secret-cath_storage_connection_string", container: "publications" }
    ]);
    expect([cleanUp.files.artefacts.name, cleanUp.files.publications.name]).toEqual(["artefact", "publications"]);
    expect(cleanUp.records).toBe(RECORDS);
  });
});
