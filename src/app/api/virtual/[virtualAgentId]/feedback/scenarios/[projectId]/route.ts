import { HttpError, json, readJson } from "@/agent-api/http";
import { virtualRoute } from "@/agent-api/route";
import { scenarioImportJson, scenarioIndex } from "@/feedback/scenario-export";
import { podScenarioOwner } from "@/feedback/scenario-generation-store";
import { podConversationId, requireFeedbackOn } from "@/feedback/scenario-pod";
import { listLiveLinks, listScenarioGroups, replaceScenarios } from "@/feedback/scenario-store";
import { issueLines, scenarioImportBody } from "@/feedback/schemas";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { virtualAgentId: string; projectId: string };

/** The project's scenarios as the import takes them (`groups`), and where each is (`scenarios`), for the pod writing them. */
export const GET = virtualRoute<Params>(async ({ virtualAgent, request, params }) => {
  requireFeedbackOn();
  const ownerOid = await podScenarioOwner(prisma, virtualAgent, params.projectId, podConversationId(request));
  const [groups, liveLinks] = await Promise.all([listScenarioGroups(prisma, ownerOid, params.projectId), listLiveLinks(prisma, ownerOid, params.projectId)]);
  return json({ ...scenarioImportJson(groups, liveLinks), scenarios: scenarioIndex(groups) });
});

/** Writes the import in the body into the project's scenarios, matching by Jira key or title and deleting none, refused whole with every issue, one to a line. */
export const PUT = virtualRoute<Params>(async ({ virtualAgent, request, params }) => {
  requireFeedbackOn();
  const ownerOid = await podScenarioOwner(prisma, virtualAgent, params.projectId, podConversationId(request));
  const parsed = scenarioImportBody.safeParse(await readJson(request));
  if (!parsed.success) {
    throw new HttpError(400, issueLines(parsed.error).join("\n"));
  }
  return json(await replaceScenarios(prisma, ownerOid, params.projectId, parsed.data, { prune: false }));
});
