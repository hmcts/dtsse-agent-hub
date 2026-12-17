import { noContent, parse, readJson } from "@/agent-api/http";
import { orchestratorRoute } from "@/agent-api/route";
import { prisma } from "@/store/prisma";
import { endRunForOrchestrator } from "@/visual-regression/run-store";
import { orchestratorRunEndBody } from "@/visual-regression/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Answers 409 for a run that has ended already, which is the runner having ended it first. */
export const POST = orchestratorRoute<{ runId: string }>(async ({ request, params }) => {
  const body = parse(orchestratorRunEndBody, await readJson(request));
  await endRunForOrchestrator(prisma, params.runId, body);
  return noContent();
});
