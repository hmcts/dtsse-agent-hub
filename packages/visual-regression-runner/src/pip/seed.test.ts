import { beforeAll, describe, expect, it } from "vitest";
import { type Fixtures, loadFixtures } from "../fixtures/fixtures.ts";
import { API, json, on } from "../service.test-helper.ts";
import { type FakePip, fakePip } from "./pip.test-helper.ts";
import { locationsCsv, seedPip } from "./seed.ts";
import type { PipSignIns } from "./sign-in.ts";

const RUN = { token: "uib0a1b2c", startedAt: "2026-12-11T10:00:00.000Z", locationIdBase: 10_300_000 };
const SEEDED_AT = new Date("2026-12-11T10:00:00Z");
const SIGN_INS: PipSignIns = {
  users: { "verified-cft": { account: "VERIFIED/CFT_IDAM", email: "Test@Example.com", role: "VERIFIED", cookies: { en: [], cy: [] } } },
  unavailable: {}
};
const TEST_ACCOUNT = { userId: "pip-cft", email: "test@example.com", roles: "VERIFIED", userProvenance: "CFT_IDAM" };

let fixtures: Fixtures;

beforeAll(async () => {
  fixtures = await loadFixtures();
});

function withAccount(pip: FakePip): FakePip {
  pip.state.accounts.push(TEST_ACCOUNT);
  return pip;
}

async function seed(pip: FakePip, signIns: PipSignIns = SIGN_INS, lines: string[] = []) {
  return seedPip({ api: pip.api, fixtures, run: RUN, signIns, log: (line) => lines.push(line), seededAt: SEEDED_AT });
}

describe("seedPip", () => {
  it("should seed courts, search config, every publication and the records, as the run's own system admin", async () => {
    // Arrange
    const pip = withAccount(fakePip());
    const lines: string[] = [];

    // Act
    const result = await seed(pip, SIGN_INS, lines);

    // Assert
    const [admin, upload] = pip.apis.sent;
    expect(admin?.url.pathname).toBe("/account/system-admin");
    expect(admin?.headers.get("x-requester-id")).toBeNull();
    expect(JSON.parse(admin?.body as string)).toMatchObject({ email: "uib0a1b2c.system-admin@example.com" });
    expect(upload?.url.pathname).toBe("/locations/upload");
    expect(upload?.headers.get("x-requester-id")).toBe("admin-1");
    expect(result).toMatchObject({ app: "pip", runToken: "uib0a1b2c", environment: "staging", seededAt: "2026-12-11T10:00:00.000Z", rejected: {} });
    expect(Object.keys(result.publications)).toHaveLength(fixtures.manifest.publications.length);
    expect(result.locations?.["1"]).toBe(10_300_001);
    expect(result.users).toEqual({ "verified-cft": "pip-cft" });
    expect(Object.keys(result.records ?? {})).toContain("third-party-subscriber");
    expect(pip.state.searchConfigs.size).toBe(new Set(fixtures.manifest.publications.filter((p) => p.format === "json").map((p) => p.listType)).size);
    expect(lines.at(-1)).toMatch(/^ensured \d+ account records$/);
  });

  it("should upload each format as pip ingests it, with the publication's metadata in headers", async () => {
    // Arrange
    const pip = withAccount(fakePip());

    // Act
    const result = await seed(pip);

    // Assert
    const sentFor = (id: string) => {
      const index = fixtures.manifest.publications.findIndex((p) => p.id === id);
      return pip.state.published[index];
    };
    const excel = fixtures.manifest.publications.find((p) => p.format === "excel");
    const flat = fixtures.manifest.publications.find((p) => p.format === "flat-file");
    const strategic = fixtures.manifest.publications.find((p) => p.format === "json");
    expect(sentFor(excel?.id as string)?.url.pathname).toBe("/publication/non-strategic");
    expect(sentFor(excel?.id as string)?.body).toBeInstanceOf(FormData);
    expect(sentFor(flat?.id as string)?.headers.get("x-source-artefact-id")).toBe(String(flat?.payload).split("/").at(-1));
    const json = sentFor(strategic?.id as string);
    expect(json?.url.pathname).toBe("/publication");
    expect(json?.headers.get("content-type")).toBe("application/json");
    expect(json?.headers.get("x-court-id")).toBe(String(10_300_000 + (strategic?.locationId as number)));
    expect(json?.headers.get("x-list-type")).toBe(strategic?.listType);
    expect(json?.headers.get("x-display-from")).toBe(result.publications[strategic?.id as string]?.metadata.displayFrom);
  });

  it("should leave search config that is there alone, and take a conflict as another run having made it", async () => {
    // Arrange
    let posted = 0;
    const pip = withAccount(
      fakePip(
        on("GET", API.pipData, "/publication/search/config/SJP_PUBLIC_LIST", () => json({ listType: "SJP_PUBLIC_LIST" })),
        on("POST", API.pipData, "/publication/search/config", () => {
          posted += 1;
          return json({}, 409);
        })
      )
    );
    const lines: string[] = [];

    // Act
    await seed(pip, SIGN_INS, lines);

    // Assert
    const jsonTypes = new Set(fixtures.manifest.publications.filter((p) => p.format === "json").map((p) => p.listType));
    expect(posted).toBe(jsonTypes.size - (jsonTypes.has("SJP_PUBLIC_LIST") ? 1 : 0));
    expect(lines).toContain("ensured list search config (0 new)");
  });

  it("should stop when pip will not say whether search config is there, or refuses to make it", async () => {
    // Arrange
    const unknown = withAccount(fakePip(on("GET", API.pipData, /^\/publication\/search\/config\//, () => json({}, 500))));
    const refused = withAccount(fakePip(on("POST", API.pipData, "/publication/search/config", () => new Response("bad config", { status: 400 }))));

    // Act
    const works = [seed(unknown), seed(refused)];

    // Assert
    await expect(works[0]).rejects.toThrow(/^pip would not say whether .+ has search config: 500$/);
    await expect(works[1]).rejects.toThrow(/^pip refused search config for .+: 400 bad config$/);
    expect(unknown.state.published).toEqual([]);
  });

  it("should record a publication pip rejects, with its answer, and go on with the rest", async () => {
    // Arrange
    const rejected = fixtures.manifest.publications.find((p) => p.format === "json");
    const pip = withAccount(
      fakePip((request) =>
        request.method === "POST" && request.url.pathname === "/publication" && request.headers.get("x-list-type") === rejected?.listType
          ? new Response("invalid payload", { status: 400 })
          : undefined
      )
    );
    const lines: string[] = [];

    // Act
    const result = await seed(pip, SIGN_INS, lines);

    // Assert
    expect(result.rejected).toEqual({ [rejected?.id as string]: "400 invalid payload" });
    expect(result.publications[rejected?.id as string]).toBeUndefined();
    expect(lines).toContain(`REJECTED ${rejected?.id}: 400`);
  });

  it("should stop when pip makes no system admin id, rejects the courts, or has no account for the test account", async () => {
    // Arrange
    const noAdmin = fakePip(on("POST", API.pipAccount, "/account/system-admin", () => json({})));
    const noCourts = fakePip(on("POST", API.pipData, "/locations/upload", () => new Response("bad csv", { status: 400 })));
    const noAccount = fakePip();

    // Act
    const works = [seed(noAdmin), seed(noCourts), seed(noAccount)];

    // Assert
    await expect(works[0]).rejects.toThrow("pip created the run's system admin but did not say its id");
    await expect(works[1]).rejects.toThrow("pip rejected the run's courts: 400 bad csv");
    await expect(works[2]).rejects.toThrow("pip has no CFT_IDAM account for the VERIFIED/CFT_IDAM test account after it signed in");
  });

  it("should fail when a signed-in user is not a fixture user", async () => {
    // Arrange
    const pip = withAccount(fakePip());
    const signIns: PipSignIns = { users: { stranger: { ...(SIGN_INS.users["verified-cft"] as PipSignIns["users"][string]) } }, unavailable: {} };

    // Act
    const work = seed(pip, signIns);

    // Assert
    await expect(work).rejects.toThrow("missing fixture user stranger");
  });

  it("should default the seeding time to now", async () => {
    // Arrange
    const pip = withAccount(fakePip());
    const before = Date.now();

    // Act
    const result = await seedPip({ api: pip.api, fixtures, run: RUN, signIns: SIGN_INS, log: () => undefined });

    // Assert
    expect(Date.parse(result.seededAt)).toBeGreaterThanOrEqual(before);
  });
});

describe("locationsCsv", () => {
  it("should write each court under the run's name and id, quoting cells that need it", () => {
    // Arrange
    const court = {
      locationId: 9,
      name: 'Court "A", Leeds',
      welshName: "Llys A",
      regionIds: [],
      subJurisdictionIds: [],
      regions: [
        { name: "North", welshName: "Gogledd" },
        { name: "East", welshName: "Dwyrain" }
      ],
      jurisdictions: [{ name: "Civil", welshName: "Sifil" }],
      subJurisdictions: [{ name: "Civil Court", welshName: "Llys Sifil" }]
    };

    // Act
    const csv = locationsCsv(RUN, [court]);

    // Assert
    const [header, row] = csv.split("\n");
    expect(header?.startsWith("P&I ID,Court Desc,Welsh Court Desc,Region")).toBe(true);
    expect(row).toBe(
      '10300009,"uib0a1b2c Court ""A"", Leeds",uib0a1b2c Llys A,North; East,Gogledd; Dwyrain,Civil,Sifil,Civil Court,Llys Sifil,MANUAL_UPLOAD,10300009,Venue,,'
    );
  });
});
