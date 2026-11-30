import { json, parse, readJson } from "@/agent-api/http";
import { virtualRoute } from "@/agent-api/route";
import { podScenarioForTest, podScenarioOwner } from "@/feedback/scenario-generation-store";
import { podConversationId, requireFeedbackOn } from "@/feedback/scenario-pod";
import { recordScenarioTest } from "@/feedback/scenario-run-store";
import { testScenario } from "@/feedback/scenario-test";
import { testScenarioBody } from "@/feedback/schemas";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { virtualAgentId: string; projectId: string };

/** Tries one of the project's scenarios on the runner, as the Test button does, and answers how it went. */
export const POST = virtualRoute<Params>(async ({ virtualAgent, request, params }) => {
  requireFeedbackOn();
  const ownerOid = await podScenarioOwner(prisma, virtualAgent, params.projectId, podConversationId(request));
  const { scenario_id: scenarioId } = parse(testScenarioBody, await readJson(request));
  const { projectId, ...scenario } = await podScenarioForTest(prisma, ownerOid, params.projectId, scenarioId);
  const result = await testScenario(scenario);
  await recordScenarioTest(prisma, projectId, scenarioId, result);
  return json({
    scenario_id: scenarioId,
    status: result.status,
    steps_completed: result.stepsCompleted,
    step_count: result.stepCount,
    duration_ms: result.durationMs,
    error: result.error
  });
});
