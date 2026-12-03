import { noContent, parse, readJson } from "@/agent-api/http";
import { visualRegressionRunRoute } from "@/agent-api/route";
import { prisma } from "@/store/prisma";
import { endRun } from "@/visual-regression/run-store";
import { runEndBody } from "@/visual-regression/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How the run ended. Its token stops working with it. */
export const POST = visualRegressionRunRoute<{ runId: string }>(async ({ run, request }) => {
  await endRun(prisma, run.id, parse(runEndBody, await readJson(request)));
  return noContent();
});
