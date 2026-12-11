import { noContent, parse, readJson } from "@/agent-api/http";
import { visualRegressionRunRoute } from "@/agent-api/route";
import { prisma } from "@/store/prisma";
import { runSeedsBody } from "@/visual-regression/schemas";
import { reportRunSeeds } from "@/visual-regression/seed-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The run tokens the runner is about to seed pip or CaTH under, which it reports before its first write and does not
 * seed unless this succeeds, and those it has removed, so the hub knows what is still to be removed.
 */
export const POST = visualRegressionRunRoute<{ runId: string }>(async ({ run, request }) => {
  const report = parse(runSeedsBody, await readJson(request));
  await reportRunSeeds(prisma, run.id, report);
  return noContent();
});
