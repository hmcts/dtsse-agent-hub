import path from "node:path";
import { type Fixtures, type PublicationFixture, publicationMetadata, readConversion, readPayload, type SeedResult } from "../fixtures/fixtures.ts";
import type { CathApi } from "./api.ts";
import { createRunLocations } from "./run.ts";

/**
 * Seeds CaTH AAT with the same publications and metadata as pip was seeded with, on courts of the run's own: as
 * CaTH's own E2E tests do, through the real publication API, with the environment's client credentials. An Excel list
 * is published as the JSON CaTH's Excel converter makes of it, generated once from CaTH's own code and kept with the
 * fixtures, since the publication API takes JSON only; such a list is recorded as having no uploaded Excel. A flat
 * file goes through test-support, which marks the artefact as one and stores the document. CaTH's API validates what
 * is published, so a list it refuses is recorded as rejected with its reason.
 */
export async function seedCath(options: SeedCathOptions): Promise<SeedResult> {
  const { api, fixtures, token, only, log } = options;
  const seededAt = options.seededAt ?? new Date();
  const listTypes = (await api("GET", "/test-support/list-types")) as ListTypeRow[];
  // A flat file has no page of its own: CaTH lists it on the court's summary of publications
  const seedable = fixtures.manifest.publications.filter(
    (publication) => only.has(publication.id) && (publication.paths.cath || (publication.format === "flat-file" && publication.cathListType))
  );
  const locations = await createRunLocations(
    api,
    token,
    fixtures.courts,
    seedable.map((publication) => publication.locationId)
  );
  log(`created ${Object.keys(locations).length} courts for run ${token}`);
  const result: SeedResult = {
    app: "cath",
    seededAt: seededAt.toISOString(),
    ingestion: "publication API POST /publication, on courts of the run's own",
    environment: "aat",
    runToken: token,
    locations,
    publications: {},
    rejected: {}
  };
  for (const publication of seedable) {
    const locationId = locations[String(publication.locationId)] as number;
    try {
      const listType = listTypes.find((row) => row.name === publication.cathListType);
      if (!listType) {
        throw new Error(`CaTH has no list type ${publication.cathListType}`);
      }
      const metadata = publicationMetadata(publication, fixtures.manifest, seededAt);
      if (publication.format === "flat-file") {
        const artefactId = await seedFlatFile(api, publication, listType, locationId, metadata, await readPayload(fixtures, publication));
        result.publications[publication.id] = { artefactId, locationId, metadata };
        continue;
      }
      const json =
        publication.format === "excel" ? await readConversion(fixtures, publication) : JSON.parse((await readPayload(fixtures, publication)).toString("utf-8"));
      if (json === null) {
        throw new Error("no conversion of its spreadsheet in data/generated: regenerate the fixtures");
      }
      const { artefactId } = await options.publish({ locationId, listTypeName: listType.name, metadata, payload: Buffer.from(JSON.stringify(json)) });
      result.publications[publication.id] = { artefactId, locationId, metadata, ...(publication.format === "excel" ? { excelUploaded: false } : {}) };
    } catch (error) {
      result.rejected[publication.id] = (error as Error).message;
      log(`REJECTED ${publication.id}: ${(error as Error).message.slice(0, 120)}`);
    }
  }
  log(`published ${Object.keys(result.publications).length} of ${seedable.length} publications`);
  return result;
}

async function seedFlatFile(
  api: CathApi,
  publication: PublicationFixture,
  listType: ListTypeRow,
  locationId: number,
  metadata: ReturnType<typeof publicationMetadata>,
  file: Buffer
): Promise<string> {
  const fileName = path.basename(publication.payload);
  const { artefactId } = (await api("POST", "/test-support/artefacts", {
    locationId: String(locationId),
    listTypeId: listType.id,
    isFlatFile: true,
    ...metadata
  })) as {
    artefactId: string;
  };
  await api("POST", "/test-support/flat-files", {
    artefactId,
    content: file.toString("base64"),
    extension: path.extname(fileName),
    sourceArtefactId: fileName
  });
  return artefactId;
}

export interface SeedCathOptions {
  api: CathApi;
  fixtures: Fixtures;
  /** The run's token, which the hub has recorded already. */
  token: string;
  /** The fixture publications the check needs. */
  only: ReadonlySet<string>;
  publish: (publication: { locationId: number; listTypeName: string; metadata: ReturnType<typeof publicationMetadata>; payload: Buffer }) => Promise<{
    artefactId: string;
  }>;
  log: (line: string) => void;
  seededAt?: Date;
}

interface ListTypeRow {
  id: number;
  name: string;
}
