import { randomBytes, randomInt } from "node:crypto";
import type { PipApi, PipService } from "./api.ts";

/**
 * A recording of pip staging seeds data of its own, alongside everyone else's. Everything it seeds is marked with a
 * token of its own, before a name ("uib3f9a2c Oxford Combined Court Centre") or an email
 * ("uib3f9a2c.parity@example.com"), which is what pip's testing-support endpoints delete by afterwards and what a
 * comparison drops. Its courts go at ids of its own, clear of the environment's. The hub keeps every token a run
 * records, so one that ends before removing what it seeded is removed by a later run.
 */

export const PIP_RUN_TOKEN = /^uib[0-9a-f]{6}$/;
/** How pip's courts are named by the run that made them. */
export const PIP_TOKEN_IN_NAME = /^(uib[0-9a-f]{6}) /;
/** A run's location ids are its base plus the fixture's (CaTH's) location id, which stays below this. */
const LOCATION_ID_SPAN = 100_000;
const LOCATION_ID_FIRST_BASE = 10_000_000;
const LOCATION_ID_BASES = 1000;

export function startPipRun(now: Date = new Date()): PipRun {
  return {
    token: `uib${randomBytes(3).toString("hex")}`,
    startedAt: now.toISOString(),
    locationIdBase: LOCATION_ID_FIRST_BASE + randomInt(LOCATION_ID_BASES) * LOCATION_ID_SPAN
  };
}

export function runName(run: PipRun, name: string): string {
  return `${run.token} ${name}`;
}

export function runEmail(run: PipRun, email: string): string {
  return `${run.token}.${email}`;
}

export function runLocationId(run: PipRun, locationId: number): number {
  if (locationId >= LOCATION_ID_SPAN) {
    throw new Error(`location ${locationId} is too large to place clear of pip's own locations`);
  }
  return run.locationIdBase + locationId;
}

/**
 * Deletes what a run seeded through pip's testing-support endpoints, by its whole token: each endpoint deletes by
 * prefix, so anything shorter would take other runs' data with it. What references a court goes before the court,
 * since deleting a court deletes only the court and its metadata, and the run's system admin goes last.
 */
export async function removePipRun(api: PipApi, token: string): Promise<void> {
  if (!PIP_RUN_TOKEN.test(token)) {
    throw new Error(`${token} is not a pip run token`);
  }
  const steps: [PipService, string, string][] = [
    ["account", "subscription", "subscriptions"],
    ["data", "publication", "publications"],
    ["data", "location", "courts"],
    ["account", "application", "media applications"],
    ["account", "third-party", "third-party subscribers"],
    ["account", "audit", "audit entries"],
    ["account", "account", "accounts"]
  ];
  for (const [service, what, label] of steps) {
    const response = await api.request(service, `/testing-support/${what}/${token}`, { method: "DELETE" });
    if (!response.ok) {
      throw new Error(`deleting run ${token}'s ${label} failed: ${response.status} ${(await response.text()).slice(0, 200)}`);
    }
  }
}

/** The run tokens on pip's courts, which a run that died before its clean-up leaves behind. */
export async function pipRunTokens(api: PipApi): Promise<string[]> {
  const locations = (await api.json("data", "/locations")) as { name?: string }[];
  const tokens = new Set(locations.flatMap((location) => PIP_TOKEN_IN_NAME.exec(location.name ?? "")?.[1] ?? []));
  return [...tokens].toSorted((left, right) => (left < right ? -1 : Number(left > right)));
}

export interface PipRun {
  token: string;
  startedAt: string;
  locationIdBase: number;
}
