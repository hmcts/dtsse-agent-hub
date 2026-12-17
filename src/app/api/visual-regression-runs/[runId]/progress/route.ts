import { json, parse, readJson } from "@/agent-api/http";
import { visualRegressionRunRoute } from "@/agent-api/route";
import { prisma } from "@/store/prisma";
import { reportRunProgress } from "@/visual-regression/run-store";
import { runProgressBody } from "@/visual-regression/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How far the run has got; the answer says whether it has been asked to stop. */
export const POST = visualRegressionRunRoute<{ runId: string }>(async ({ run, request }) => {
  const report = parse(runProgressBody, await readJson(request));
  const { cancelRequested } = await reportRunProgress(prisma, run.id, report);
  return json({ cancel_requested: cancelRequested });
});
