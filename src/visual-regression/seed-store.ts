import { HttpError } from "../agent-api/http.ts";
import type { Database, PrismaClient } from "../store/prisma.ts";
import { SEED_LEFTOVER_WARN_MS } from "./limits.ts";
import { isSeedService, type Seed } from "./seed.ts";

/**
 * The run tokens runs seeded pip and CaTH under. A runner records its token before its first write and says once it
 * has removed one; what is left unremoved is a later run's to remove once the run that recorded it has ended, and no
 * run's to touch while it is still going.
 */

export interface SeedReport {
  recorded: readonly Seed[];
  removed: readonly Seed[];
}

export interface RunSeeds {
  leftover: Seed[];
  active: Seed[];
}

function storedSeed(row: { service: string; token: string }): Seed {
  if (!isSeedService(row.service)) {
    throw new Error(`a seed holds a service this build does not know: ${row.service}`);
  }
  return { service: row.service, token: row.token };
}

/**
 * Records the tokens a running run is about to seed under, and the ones it has removed. Recording a token again is
 * nothing; recording one another run still holds unremoved is refused, so the runner seeds under a token of its own.
 * A token removed that was never recorded is kept as removed, with this run, so what was cleaned up is known.
 */
export async function reportRunSeeds(prisma: PrismaClient, runId: string, report: SeedReport, now: Date = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const [run] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM visual_regression_run WHERE id = ${runId}::uuid FOR SHARE`;
    if (run?.status !== "running") {
      throw new HttpError(409, "that run is not running");
    }
    for (const seed of report.recorded) {
      const taken = await tx.$queryRaw<{ runId: string | null }[]>`
        INSERT INTO visual_regression_seed (service, token, run_id, recorded_at)
        VALUES (${seed.service}, ${seed.token}, ${runId}::uuid, ${now})
        ON CONFLICT (service, token) DO UPDATE
           SET run_id = EXCLUDED.run_id, recorded_at = EXCLUDED.recorded_at, removed_at = NULL
         WHERE visual_regression_seed.removed_at IS NOT NULL
        RETURNING run_id::text AS "runId"`;
      if (taken.length === 0) {
        const holder = await tx.visualRegressionSeed.findUniqueOrThrow({ where: { service_token: seed }, select: { runId: true } });
        if (holder.runId !== runId) {
          throw new HttpError(409, `another run has seeded ${seed.service} under ${seed.token} and not removed it: seed under another token`);
        }
      }
    }
    for (const seed of report.removed) {
      await tx.$executeRaw`
        INSERT INTO visual_regression_seed (service, token, run_id, recorded_at, removed_at)
        VALUES (${seed.service}, ${seed.token}, ${runId}::uuid, ${now}, ${now})
        ON CONFLICT (service, token) DO UPDATE SET removed_at = EXCLUDED.removed_at
         WHERE visual_regression_seed.removed_at IS NULL`;
    }
  });
}

/**
 * The seeds the runner of `runId` is told about: leftovers, unremoved by runs that have ended or been deleted, which it
 * removes; and those of other runs still queued or running, which it leaves alone. Oldest first.
 */
export async function seedsForRun(db: Database, runId: string): Promise<RunSeeds> {
  const rows = await db.$queryRaw<{ service: string; token: string; active: boolean }[]>`
    SELECT s.service, s.token, COALESCE(r.status IN ('queued', 'running'), false) AS active
      FROM visual_regression_seed s
      LEFT JOIN visual_regression_run r ON r.id = s.run_id
     WHERE s.removed_at IS NULL
       AND s.run_id IS DISTINCT FROM ${runId}::uuid
     ORDER BY s.recorded_at, s.service, s.token`;
  return {
    leftover: rows.filter((row) => !row.active).map(storedSeed),
    active: rows.filter((row) => row.active).map(storedSeed)
  };
}

export interface StaleSeed extends Seed {
  runId: string | null;
  recordedAt: Date;
}

/** Seeds recorded more than `olderThanMs` ago and still not removed, oldest first, for the sweep to say. */
export async function staleSeeds(db: Database, now: Date = new Date(), olderThanMs: number = SEED_LEFTOVER_WARN_MS): Promise<StaleSeed[]> {
  const rows = await db.visualRegressionSeed.findMany({
    where: { removedAt: null, recordedAt: { lt: new Date(now.getTime() - olderThanMs) } },
    select: { service: true, token: true, runId: true, recordedAt: true },
    orderBy: [{ recordedAt: "asc" }, { service: "asc" }, { token: "asc" }]
  });
  return rows.map((row) => ({ ...storedSeed(row), runId: row.runId, recordedAt: row.recordedAt }));
}
