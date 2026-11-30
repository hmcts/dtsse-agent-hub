import type { NextRequest } from "next/server";
import { HttpError, json } from "@/agent-api/http";
import { feedbackRoute, noStore } from "@/feedback/review-api";
import { getScenarioRun } from "@/feedback/reviewer-run-store";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How a run of the viewer's is going: its status, the label of each step begun, and why it failed if it did. */
export async function GET(request: NextRequest, context: { params: Promise<{ token: string; scenarioId: string; runId: string }> }): Promise<Response> {
  return await feedbackRoute(request, "read feedback scenario run", async (viewer) => {
    const { token, scenarioId, runId } = await context.params;
    const run = await getScenarioRun(prisma, viewer.oid, token, runId);
    if (run.scenarioId !== scenarioId) {
      throw new HttpError(404, "that run is not there");
    }
    return noStore(json({ run }));
  });
}
