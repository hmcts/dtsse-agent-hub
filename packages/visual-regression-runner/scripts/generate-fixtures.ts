import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Writes what the runner needs from CaTH's own code and cannot import, as data under `data/generated/`: the JSON CaTH's
 * Excel converter makes of each Excel fixture, which a check publishes through CaTH's publication API, and the fixture
 * courts with their regions and jurisdictions, which a baseline uploads to pip and a check creates in CaTH.
 *
 * It runs from the root of a checkout of hmcts/cath-service at the commit the fixtures came from, with that checkout's
 * own tsx, which resolves CaTH's packages and their `.js` imports of TypeScript. The checkout is the working directory
 * rather than an argument, so nothing it imports comes from a path anyone passes in:
 *
 *   cd <checkout> && node_modules/.bin/tsx <hub>/packages/visual-regression-runner/scripts/generate-fixtures.ts
 */

const RUNNER = path.join(import.meta.dirname, "..");
const DATA = path.join(RUNNER, "data");
const OUT = path.join(DATA, "generated");

const checkout = process.cwd();
const marker = path.join(checkout, "apps/ui-baseline/environments.json");
await access(marker).catch(() => {
  throw new Error(`run this from the root of a cath-service checkout: ${marker} is not there`);
});

const source = (relative: string) => pathToFileURL(path.join(checkout, relative)).href;
const common = (await import(source("libs/list-types/common/src/index.ts"))) as {
  convertExcelForListTypeName: (name: string, buffer: Buffer) => Promise<unknown[]>;
};
const { locationData } = (await import(source("libs/location/src/location-data.ts"))) as { locationData: LocationData };

// Each list type package registers its Excel converter as its index loads, as the web app's does.
const listTypesDir = path.join(checkout, "libs/list-types");
const packages = (await readdir(listTypesDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
for (const name of packages.toSorted((left, right) => (left < right ? -1 : Number(left > right)))) {
  await import(source(`libs/list-types/${name}/src/index.ts`));
}

const manifest = JSON.parse(await readFile(path.join(DATA, "fixtures/publications.json"), "utf-8")) as {
  publications: { id: string; format: string; cathListType: string | null; payload: string; locationId: number }[];
};

await rm(OUT, { recursive: true, force: true });
await mkdir(path.join(OUT, "converted"), { recursive: true });
for (const publication of manifest.publications.filter((entry) => entry.format === "excel" && entry.cathListType !== null)) {
  const payload = await readFile(path.join(DATA, "fixtures", publication.payload));
  const json = await common.convertExcelForListTypeName(publication.cathListType as string, payload);
  await writeFile(path.join(OUT, "converted", `${publication.id}.json`), `${JSON.stringify(json, null, 2)}\n`);
}

const fixtureCourts = [...new Set(manifest.publications.map((publication) => publication.locationId))].toSorted((left, right) => left - right);
const courts = fixtureCourts.map((locationId) => {
  const court = required(
    locationData.locations.find((location) => location.locationId === locationId),
    `location ${locationId}`
  );
  const subs = court.subJurisdictions.map((id) =>
    required(
      locationData.subJurisdictions.find((sub) => sub.subJurisdictionId === id),
      `sub-jurisdiction ${id}`
    )
  );
  const jurisdictions = [...new Set(subs.map((sub) => sub.jurisdictionId))].map((id) =>
    required(
      locationData.jurisdictions.find((jurisdiction) => jurisdiction.jurisdictionId === id),
      `jurisdiction ${id}`
    )
  );
  const regions = court.regions.map((id) =>
    required(
      locationData.regions.find((region) => region.regionId === id),
      `region ${id}`
    )
  );
  return {
    locationId,
    name: court.name,
    welshName: court.welshName,
    regionIds: court.regions,
    subJurisdictionIds: court.subJurisdictions,
    regions: regions.map(({ name, welshName }) => ({ name, welshName })),
    jurisdictions: jurisdictions.map(({ name, welshName }) => ({ name, welshName })),
    subJurisdictions: subs.map(({ name, welshName }) => ({ name, welshName }))
  };
});
await writeFile(path.join(OUT, "courts.json"), `${JSON.stringify({ courts }, null, 2)}\n`);
console.log(`wrote ${manifest.publications.filter((entry) => entry.format === "excel").length} conversions and ${courts.length} courts to ${OUT}`);

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`location-data.ts has no ${what}`);
  }
  return value;
}

interface LocationData {
  locations: { locationId: number; name: string; welshName: string; regions: number[]; subJurisdictions: number[] }[];
  regions: { regionId: number; name: string; welshName: string }[];
  jurisdictions: { jurisdictionId: number; name: string; welshName: string }[];
  subJurisdictions: { subJurisdictionId: number; name: string; welshName: string; jurisdictionId: number }[];
}
