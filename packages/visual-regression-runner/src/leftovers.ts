import type { CathApi } from "./cath/api.ts";
import { type RunCleanUp, removeRuns } from "./cath/run.ts";
import type { FlowContext } from "./flow.ts";
import type { PipApi } from "./pip/api.ts";
import { pipRunTokens, removePipRun } from "./pip/run.ts";
import { activeTokens, leftoverTokens, type SeedLedger } from "./seeds.ts";
import type { RunSpec, SeedToken } from "./spec.ts";

/**
 * Removes what earlier runs left on pip and CaTH before this run seeds its own: every leftover the hub handed it, on
 * either service, and the runs found by listing on the service it seeds, pip's courts named `uib…` that no running
 * run holds, and CaTH's `uic…` runs older than three hours that no running run holds. A run the hub says is still
 * going is never touched, nor is this run's own. Nothing here stops the run: one that cannot be removed now is left
 * for a later one, and said so in the log.
 */
export async function removeLeftovers(options: LeftoverOptions): Promise<void> {
  const { spec, ledger, log, own } = options;
  const pipLeftovers = leftoverTokens(spec, "pip").filter((token) => token !== own.token);
  if (pipLeftovers.length || own.service === "pip") {
    await attempt(log, "pip's leftovers", async () => {
      const api = await options.pip();
      const active = activeTokens(spec, "pip");
      const listed = own.service === "pip" ? (await pipRunTokens(api)).filter((token) => !active.has(token) && token !== own.token) : [];
      const removed: string[] = [];
      for (const token of [...new Set([...pipLeftovers, ...listed])]) {
        await attempt(log, `pip run ${token}`, async () => {
          await removePipRun(api, token);
          removed.push(token);
        });
      }
      await ledger.removed("pip", removed);
    });
  }

  const cathLeftovers = leftoverTokens(spec, "cath").filter((token) => token !== own.token);
  if (cathLeftovers.length || own.service === "cath") {
    await attempt(log, "CaTH's leftovers", async () => {
      const cleanUp = options.cathCleanUp();
      const removed: string[] = [];
      const failed: string[] = [];
      for (const token of cathLeftovers) {
        const result = await removeRuns(options.cath, { token }, cleanUp);
        removed.push(...result.removed);
        failed.push(...result.failed);
      }
      if (own.service === "cath") {
        const keep = new Set([...activeTokens(spec, "cath"), own.token]);
        const result = await removeRuns(options.cath, { staleAt: options.now(), keep }, cleanUp);
        removed.push(...result.removed);
        failed.push(...result.failed);
      }
      if (failed.length) {
        log(`left for a later run: ${failed.join(", ")}`);
      }
      await ledger.removed("cath", removed);
    });
  }
}

/** What removing a CaTH run needs besides its API: the containers its files are in, and the records it may have made. */
export function cathCleanUp(context: Pick<FlowContext, "engine" | "spec" | "fixtures">): RunCleanUp {
  const container = (name: string) =>
    context.engine.openBlobContainer({ connectionString: context.spec.secrets.cath_storage_connection_string, container: name });
  return { files: { artefacts: container("artefact"), publications: container("publications") }, records: context.fixtures.records };
}

async function attempt(log: (line: string) => void, what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    log(`left for a later run: ${what}: ${(error as Error).message.split("\n")[0]}`);
  }
}

export interface LeftoverOptions {
  spec: RunSpec;
  ledger: SeedLedger;
  log: (line: string) => void;
  /** The run's own token, recorded already, on the service it seeds. */
  own: SeedToken;
  pip: () => Promise<PipApi>;
  cath: CathApi;
  cathCleanUp: () => RunCleanUp;
  now: () => number;
}
