import { HttpError, noContent, parse, readJson } from "@/agent-api/http";
import { orchestratorRoute } from "@/agent-api/route";
import { isUuid } from "@/agents/store";
import { prisma } from "@/store/prisma";
import { recordRunJob } from "@/visual-regression/run-store";
import { runJobBody } from "@/visual-regression/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = orchestratorRoute<{ runId: string }>(async ({ request, params }) => {
  if (!isUuid(params.runId)) {
    throw new HttpError(404, "that run is not there");
  }
  const { job_name } = parse(runJobBody, await readJson(request));
  await recordRunJob(prisma, params.runId, job_name);
  return noContent();
});
