import { noContent, parse, readJson } from "@/agent-api/http";
import { visualRegressionRunRoute } from "@/agent-api/route";
import { prisma } from "@/store/prisma";
import { runBlobPath } from "@/visual-regression/blob";
import { endRun } from "@/visual-regression/run-store";
import { runEndBody } from "@/visual-regression/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How the run ended, and where in its folder its report starts. Its token stops working with it. */
export const POST = visualRegressionRunRoute<{ runId: string }>(async ({ run, request }) => {
  const end = parse(runEndBody, await readJson(request));
  const reportPath = end.reportPath === null ? null : runBlobPath(run.verificationId, run.id, end.reportPath);
  await endRun(prisma, run.id, { ...end, reportPath });
  return noContent();
});
