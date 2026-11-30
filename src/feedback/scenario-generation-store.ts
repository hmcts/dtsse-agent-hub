import { HttpError } from "../agent-api/http.ts";
import { notify } from "../realtime/notify.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import type { GenerationInputs } from "./scenario-generation.ts";
import { scenarioForTest } from "./scenario-run-store.ts";
import { teamProject } from "./store.ts";

/**
 * The conversations the team started to write a project's scenarios, and what lets such a conversation's pod reach the
 * project's scenarios: a pod's routes act as its owner, who must still be on the project's team, and only for a project
 * one of the pod's own conversations was started for.
 */

export interface GenerationView {
  id: string;
  conversationId: string;
  title: string | null;
  inputs: GenerationInputs;
  createdAt: string;
}

/** Records that the viewer's `conversationId` writes the project's scenarios. The viewer must be on the team. */
export async function recordGeneration(
  prisma: PrismaClient,
  viewerOid: string,
  projectId: string,
  conversationId: string,
  inputs: GenerationInputs
): Promise<void> {
  await teamProject(prisma, viewerOid, projectId);
  await prisma.$transaction(async (tx) => {
    const conversation = await tx.assistantConversation.count({ where: { id: conversationId, ownerOid: viewerOid } });
    if (conversation === 0) {
      throw new HttpError(404, "that conversation is not yours");
    }
    await tx.feedbackScenarioGeneration.create({
      data: { projectId, conversationId, ownerOid: viewerOid, inputs: inputs as unknown as Prisma.InputJsonValue }
    });
    await notify(tx, { type: "feedback", project_id: projectId, link_id: null });
  });
}

/** The project's generations, newest first, for anyone on its team. */
export async function listGenerations(db: Database, viewerOid: string, projectId: string): Promise<GenerationView[]> {
  await teamProject(db, viewerOid, projectId);
  const rows = await db.feedbackScenarioGeneration.findMany({
    where: { projectId },
    select: { id: true, conversationId: true, inputs: true, createdAt: true, conversation: { select: { title: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  return rows.map((row) => ({
    id: row.id,
    conversationId: row.conversationId,
    title: row.conversation.title,
    inputs: row.inputs as unknown as GenerationInputs,
    createdAt: row.createdAt.toISOString()
  }));
}

const NOT_GENERATING = "this virtual agent has no conversation writing that project's scenarios";

/**
 * The person a pod acts as for the project's scenarios: its owner, who must be on the project's team (anyone else's
 * project is not found), and only when one of the pod's conversations was started to write that project's scenarios.
 */
export async function podScenarioOwner(db: Database, virtualAgent: { id: string; ownerOid: string }, projectId: string): Promise<string> {
  await teamProject(db, virtualAgent.ownerOid, projectId);
  const generating = await db.feedbackScenarioGeneration.count({ where: { projectId, conversation: { virtualAgentId: virtualAgent.id } } });
  if (generating === 0) {
    throw new HttpError(403, NOT_GENERATING);
  }
  return virtualAgent.ownerOid;
}

/** `scenarioForTest` for a scenario that must be the project's, which a path naming one project and another's scenario is not. */
export async function podScenarioForTest(db: Database, ownerOid: string, projectId: string, scenarioId: string) {
  const { projectId: found, ...scenario } = await scenarioForTest(db, ownerOid, scenarioId);
  if (found !== projectId) {
    throw new HttpError(404, "that scenario is not there");
  }
  return { projectId: found, ...scenario };
}
