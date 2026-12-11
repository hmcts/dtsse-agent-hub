import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DATA_DIR,
  loadFixtures,
  type Manifest,
  type PublicationFixture,
  publicationMetadata,
  readConversion,
  readFixtureFile,
  readPayload,
  required
} from "./fixtures.ts";

describe("loadFixtures", () => {
  it("should load every part of the runner's data", async () => {
    // Act
    const fixtures = await loadFixtures();

    // Assert
    expect(fixtures.dir).toBe(DATA_DIR);
    expect(fixtures.manifest.displayWindowDays).toEqual({ before: expect.any(Number), after: expect.any(Number) });
    expect(fixtures.manifest.publications.length).toBeGreaterThan(0);
    expect(fixtures.users.map((user) => user.id)).toContain("verified-media");
    expect(fixtures.records.subscriptions.length).toBeGreaterThan(0);
    expect(Object.keys(fixtures.searchConfig).length).toBeGreaterThan(0);
    expect(fixtures.pipRoutes.length).toBeGreaterThan(0);
    expect(fixtures.routeMap.length).toBeGreaterThan(0);
    expect(fixtures.downloads.length).toBeGreaterThan(0);
    expect(fixtures.cookies.pip.length).toBeGreaterThan(0);
    expect(fixtures.cookies.cath.length).toBeGreaterThan(0);
    expect(fixtures.courts.map((court) => court.locationId)).toContain(9);
  });

  it("should have a court for every publication's location", async () => {
    // Arrange
    const fixtures = await loadFixtures();

    // Act
    const missing = fixtures.manifest.publications.filter((publication) => !fixtures.courts.some((court) => court.locationId === publication.locationId));

    // Assert
    expect(missing).toEqual([]);
  });
});

describe("readPayload, readFixtureFile and readConversion", () => {
  it("should read a publication's payload and another fixture file from the fixtures directory", async () => {
    // Arrange
    const fixtures = await loadFixtures();
    const publication = fixtures.manifest.publications[0] as PublicationFixture;

    // Act
    const payload = await readPayload(fixtures, publication);
    const users = await readFixtureFile(fixtures, "users.json");

    // Assert
    expect(payload.equals(await readFile(path.join(DATA_DIR, "fixtures", publication.payload)))).toBe(true);
    expect(users.equals(await readFile(path.join(DATA_DIR, "fixtures/users.json")))).toBe(true);
  });

  it("should read what CaTH's converter made of an Excel fixture, and null for one it made nothing of", async () => {
    // Arrange
    const fixtures = await loadFixtures();
    const excel = fixtures.manifest.publications.find((publication) => publication.format === "excel") as PublicationFixture;
    const json = fixtures.manifest.publications.find((publication) => publication.format === "json") as PublicationFixture;

    // Act
    const converted = await readConversion(fixtures, excel);
    const none = await readConversion(fixtures, json);

    // Assert
    expect(Array.isArray(converted)).toBe(true);
    expect(none).toBeNull();
  });
});

describe("publicationMetadata", () => {
  const manifest = { displayWindowDays: { before: 1, after: 30 }, publications: [] } as Manifest;
  const publication = {
    contentDate: "2022-02-14",
    type: "LIST",
    language: "ENGLISH",
    sensitivity: "PUBLIC",
    provenance: "MANUAL_UPLOAD"
  } as PublicationFixture;

  it("should give the display window as London wall-clock time in summer", () => {
    // Act
    const metadata = publicationMetadata(publication, manifest, new Date("2026-07-10T12:00:00Z"));

    // Assert
    expect(metadata).toEqual({
      contentDate: "2022-02-14T00:00:00",
      displayFrom: "2026-07-09T13:00:00",
      displayTo: "2026-08-09T13:00:00",
      type: "LIST",
      language: "ENGLISH",
      sensitivity: "PUBLIC",
      provenance: "MANUAL_UPLOAD"
    });
  });

  it("should give the display window as London wall-clock time in winter", () => {
    // Act
    const metadata = publicationMetadata(publication, manifest, new Date("2026-01-10T23:30:05Z"));

    // Assert
    expect(metadata.displayFrom).toBe("2026-01-09T23:30:05");
    expect(metadata.displayTo).toBe("2026-02-09T23:30:05");
  });
});

describe("required", () => {
  it("should give back a value that is there, and name what is missing when it is not", () => {
    expect(required(0, "a count")).toBe(0);
    expect(() => required(undefined, "the run's token")).toThrow("missing the run's token");
  });
});
