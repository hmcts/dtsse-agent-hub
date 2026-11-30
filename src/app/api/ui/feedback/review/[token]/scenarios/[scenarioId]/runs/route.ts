import { after, type NextRequest } from "next/server";
import { json, parse, readJson } from "@/agent-api/http";
import { feedbackRoute, noStore } from "@/feedback/review-api";
import { executeScenarioRun, startScenarioRun } from "@/feedback/reviewer-run-store";
import { startScenarioRunBody } from "@/feedback/schemas";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Starts the viewer's run of one of the link's scenarios and answers 202 at once, with the run's id for the page to
 * poll. The recipe runs after the response, in this process, and records its steps in the run's row, so the page
 * follows it on whichever pod answers its polls and a closed tab does not stop it.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ token: string; scenarioId: string }> }): Promise<Response> {
  return await feedbackRoute(request, "start feedback scenario run", async (viewer) => {
    const { token, scenarioId } = await context.params;
    parse(startScenarioRunBody, await readJson(request));
    const started = await startScenarioRun(prisma, viewer.oid, token, scenarioId);
    after(() => executeScenarioRun(prisma, started));
    const stepCount = started.scenario.recipe.steps.length;
    return noStore(json({ run: { id: started.id, scenarioId, status: "queued", steps: [], stepCount, error: null } }, 202));
  });
}
