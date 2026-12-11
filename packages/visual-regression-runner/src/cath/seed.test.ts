import { beforeAll, describe, expect, it } from "vitest";
import { type Fixtures, loadFixtures, type PublicationFixture } from "../fixtures/fixtures.ts";
import type { CathApi } from "./api.ts";
import { type SeedCathOptions, seedCath } from "./seed.ts";

const RUN = "uicsm9x2kababcd";
const SEEDED_AT = new Date("2026-03-02T10:00:00Z");

let fixtures: Fixtures;
const byFormat = (format: PublicationFixture["format"]) =>
  fixtures.manifest.publications.find((p) => p.format === format && p.cathListType) as PublicationFixture;

beforeAll(async () => {
  fixtures = await loadFixtures();
});

interface Call {
  method: string;
  endpoint: string;
  body?: unknown;
}

/** CaTH's test-support, knowing every list type the fixtures name but `missing`, and giving each court copy an id. */
function fakeCath(missing: string[] = []): { api: CathApi; calls: Call[] } {
  const calls: Call[] = [];
  let next = 90_000;
  const api: CathApi = async (method, endpoint, body) => {
    calls.push({ method, endpoint, body });
    if (endpoint === "/test-support/list-types") {
      const names = [...new Set(fixtures.manifest.publications.flatMap((p) => (p.cathListType && !missing.includes(p.cathListType) ? [p.cathListType] : [])))];
      return names.map((name, index) => ({ id: index + 1, name }));
    }
    if (endpoint === "/test-support/locations") {
      next += 1;
      return { locationId: next };
    }
    if (endpoint === "/test-support/artefacts") {
      return { artefactId: "flat-1" };
    }
    return null;
  };
  return { api, calls };
}

function options(overrides: Partial<SeedCathOptions> & Pick<SeedCathOptions, "api" | "only">): SeedCathOptions & { published: unknown[]; lines: string[] } {
  const published: unknown[] = [];
  const lines: string[] = [];
  return {
    fixtures,
    token: RUN,
    publish: async (publication) => {
      published.push(publication);
      return { artefactId: `art-${published.length}` };
    },
    log: (line) => lines.push(line),
    seededAt: SEEDED_AT,
    published,
    lines,
    ...overrides
  } as SeedCathOptions & { published: unknown[]; lines: string[] };
}

describe("seedCath", () => {
  it("should publish a JSON list through the publication API to the run's copy of its court", async () => {
    // Arrange
    const json = byFormat("json");
    const { api, calls } = fakeCath();
    const seeding = options({ api, only: new Set([json.id]) });

    // Act
    const result = await seedCath(seeding);

    // Assert
    expect(calls[1]).toMatchObject({ method: "POST", endpoint: "/test-support/locations", body: { name: expect.stringMatching(new RegExp(`^${RUN} `)) } });
    expect(result).toMatchObject({
      app: "cath",
      environment: "aat",
      runToken: RUN,
      seededAt: SEEDED_AT.toISOString(),
      locations: { [String(json.locationId)]: 90001 },
      publications: { [json.id]: { artefactId: "art-1", locationId: 90001 } },
      rejected: {}
    });
    expect(result.publications[json.id]).not.toHaveProperty("excelUploaded");
    expect(seeding.published[0]).toMatchObject({
      locationId: 90001,
      listTypeName: json.cathListType,
      metadata: { contentDate: `${json.contentDate}T00:00:00` }
    });
  });

  it("should publish an Excel list as the JSON CaTH's converter made of it, recording that no spreadsheet was uploaded", async () => {
    // Arrange
    const excel = byFormat("excel");
    const { api } = fakeCath();
    const seeding = options({ api, only: new Set([excel.id]) });

    // Act
    const result = await seedCath(seeding);

    // Assert
    expect(result.publications[excel.id]?.excelUploaded).toBe(false);
    const payload = (seeding.published[0] as { payload: Buffer }).payload;
    expect(Array.isArray(JSON.parse(payload.toString("utf-8")))).toBe(true);
  });

  it("should seed a flat file through test-support, marked as one, with its document", async () => {
    // Arrange
    const flat = byFormat("flat-file");
    const { api, calls } = fakeCath();
    const seeding = options({ api, only: new Set([flat.id]) });

    // Act
    const result = await seedCath(seeding);

    // Assert
    expect(seeding.published).toEqual([]);
    expect(result.publications[flat.id]?.artefactId).toBe("flat-1");
    expect(calls.find((call) => call.endpoint === "/test-support/artefacts")?.body).toMatchObject({ locationId: "90001", isFlatFile: true });
    expect(calls.find((call) => call.endpoint === "/test-support/flat-files")?.body).toMatchObject({
      artefactId: "flat-1",
      sourceArtefactId: expect.any(String)
    });
  });

  it("should seed only what was asked for that CaTH has a page or summary entry for", async () => {
    // Arrange
    const noPage = fixtures.manifest.publications.find((p) => !p.paths.cath && p.format !== "flat-file") as PublicationFixture;
    const noListType = fixtures.manifest.publications.find((p) => p.format === "flat-file" && !p.cathListType) as PublicationFixture;
    const { api, calls } = fakeCath();

    // Act
    const result = await seedCath(options({ api, only: new Set([noPage.id, noListType.id]) }));

    // Assert
    expect(result.publications).toEqual({});
    expect(calls.map((call) => call.endpoint)).toEqual(["/test-support/list-types"]);
  });

  it("should record as rejected a list CaTH has no list type for, one the API refuses, and an Excel list with no conversion", async () => {
    // Arrange
    const json = byFormat("json");
    const other = fixtures.manifest.publications.find(
      (p) => p.format === "json" && p.cathListType && p.cathListType !== json.cathListType
    ) as PublicationFixture;
    const unconverted = { ...byFormat("excel"), id: "not-converted" };
    const withUnconverted = { ...fixtures, manifest: { ...fixtures.manifest, publications: [...fixtures.manifest.publications, unconverted] } };
    const { api } = fakeCath([json.cathListType as string]);
    const seeding = options({
      api,
      fixtures: withUnconverted,
      only: new Set([json.id, other.id, unconverted.id]),
      publish: async () => {
        throw new Error("publication API 400: invalid");
      }
    });

    // Act
    const result = await seedCath(seeding);

    // Assert
    expect(result.publications).toEqual({});
    expect(result.rejected).toEqual({
      [json.id]: `CaTH has no list type ${json.cathListType}`,
      [other.id]: "publication API 400: invalid",
      "not-converted": "no conversion of its spreadsheet in data/generated: regenerate the fixtures"
    });
    expect(seeding.lines.at(-1)).toBe("published 0 of 3 publications");
  });

  it("should date the publications from now when not told when it seeded", async () => {
    // Arrange
    const { api } = fakeCath();
    const before = Date.now();
    const seeding = options({ api, only: new Set() });
    delete seeding.seededAt;

    // Act
    const result = await seedCath(seeding);

    // Assert
    expect(Date.parse(result.seededAt)).toBeGreaterThanOrEqual(before);
  });
});
