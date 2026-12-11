import { CATH_RUN_TOKEN } from "./cath/run.ts";
import type { HubClient } from "./hub.ts";
import { PIP_RUN_TOKEN } from "./pip/run.ts";
import type { RunSpec, SeedService, SeedToken } from "./spec.ts";

/**
 * The run's seed tokens as the hub keeps them. A run tells the hub its own token before it writes anything under it,
 * so nothing it seeds is ever untracked: if the hub cannot be told, nothing is seeded. Every token whose removal the
 * run confirms, its own, one another run left, or one it found by listing, is reported as removed, so the hub stops
 * handing it to later runs. A report of a removal that does not reach the hub is only logged: the token is handed to a
 * later run as a leftover, and removing it again removes nothing.
 */

const TOKEN_PATTERN: Record<SeedService, RegExp> = { pip: PIP_RUN_TOKEN, cath: CATH_RUN_TOKEN };

export function seedLedger(hub: HubClient, log: (line: string) => void): SeedLedger {
  return {
    record: async (service, token) => {
      try {
        await hub.seeds({ recorded: [{ service, token }] });
      } catch (error) {
        throw new Error(`the hub did not record the run's ${service} token, so nothing was seeded: ${(error as Error).message}`);
      }
    },
    removed: async (service, tokens) => {
      if (!tokens.length) {
        return;
      }
      log(`removed ${service} ${tokens.length === 1 ? "run" : "runs"} ${tokens.join(", ")}`);
      await hub.seeds({ removed: tokens.map((token): SeedToken => ({ service, token })) }).catch((error: Error) => {
        log(`the hub was not told of the removal of ${tokens.join(", ")}: ${error.message}`);
      });
    }
  };
}

/** The tokens ended runs left on `service` that the hub has handed this run, as long as they are well formed. */
export function leftoverTokens(spec: RunSpec, service: SeedService): string[] {
  return spec.seeds.leftover.filter((seed) => seed.service === service && TOKEN_PATTERN[service].test(seed.token)).map((seed) => seed.token);
}

/** The tokens of runs still going on `service`, which this run must never remove. */
export function activeTokens(spec: RunSpec, service: SeedService): Set<string> {
  return new Set(spec.seeds.active.filter((seed) => seed.service === service).map((seed) => seed.token));
}

export interface SeedLedger {
  /** Throws when the hub did not record it, so the caller seeds nothing. */
  record: (service: SeedService, token: string) => Promise<void>;
  removed: (service: SeedService, tokens: readonly string[]) => Promise<void>;
}
