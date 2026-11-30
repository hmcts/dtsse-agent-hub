import { podScenarioGrant } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import { notify } from "../realtime/notify.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import type { GenerationInputs } from "./scenario-generation.ts";
import { scenarioForTest } from "./scenario-run-store.ts";
import { teamProject } from "./store.ts";

/**
 * The conversations the team started to write a project's scenarios, and what lets such a conversation's pod reach the
 * project's scenarios: a pod's routes act as its owner, who must still be on the project's team, and only for the
 * conversation the pod names that was started for that project (`podScenarioGrant`).
 */

export interface GenerationView {
  id: string;
  authorName: string;
  /** Whether the viewer started it: only its author's conversation, with its id and title, is theirs to open. */
  own: boolean;
  conversationId: string | null;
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

/** The project's generations, newest first, for anyone on its team; a conversation's id and title only for its author. */
export async function listGenerations(db: Database, viewerOid: string, projectId: string): Promise<GenerationView[]> {
  await teamProject(db, viewerOid, projectId);
  const rows = await db.feedbackScenarioGeneration.findMany({
    where: { projectId },
    select: {
      id: true,
      ownerOid: true,
      conversationId: true,
      inputs: true,
      createdAt: true,
      owner: { select: { name: true } },
      conversation: { select: { title: true } }
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  return rows.map((row) => {
    const own = row.ownerOid === viewerOid;
    return {
      id: row.id,
      authorName: row.owner.name,
      own,
      conversationId: own ? row.conversationId : null,
      title: own ? row.conversation.title : null,
      inputs: row.inputs as unknown as GenerationInputs,
      createdAt: row.createdAt.toISOString()
    };
  });
}

const NOT_GENERATING = "this conversation was not started to write that project's scenarios";

/**
 * The person a pod acts as for the project's scenarios: its owner, who must be on the project's team (anyone else's
 * project is not found), and only for `conversationId`, the conversation the pod's session says it is, when that
 * conversation was started to write that project's scenarios.
 */
export async function podScenarioOwner(
  db: Database,
  virtualAgent: { id: string; ownerOid: string },
  projectId: string,
  conversationId: string | null,
  now: Date = new Date()
): Promise<string> {
  const { access } = await teamProject(db, virtualAgent.ownerOid, projectId);
  const row =
    conversationId !== null && isUuid(conversationId)
      ? await db.feedbackScenarioGeneration.findFirst({
          where: { projectId, conversationId },
          select: { conversationId: true, createdAt: true, conversation: { select: { virtualAgentId: true } } }
        })
      : null;
  const generation = row === null ? null : { conversationId: row.conversationId, virtualAgentId: row.conversation.virtualAgentId, createdAt: row.createdAt };
  const grant = podScenarioGrant(access, generation, { conversationId, virtualAgentId: virtualAgent.id }, now);
  if (grant === "not_found") {
    throw new HttpError(404, "not found");
  }
  if (grant === "not_generating") {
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
