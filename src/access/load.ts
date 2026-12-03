import { clientPrisma } from "../store/client-namespace.ts";
import type { Prisma } from "../store/generated/client.js";
import type { Database } from "../store/prisma.ts";
import type { MessageRef } from "./rules.ts";

/** The loaders the rules in `rules.ts` are applied over. */

/**
 * A pod conversation's agent, as a query: `isPodConversationAgent`, which is the CFT Workspace rather than a
 * session on the board. Both columns, because a conversation with no virtual agent is a session on its owner's
 * laptop, which is an ordinary agent.
 */
export const POD_CONVERSATION_AGENT: Prisma.AgentWhereInput = { assistantConversationId: { not: null }, virtualAgentId: { not: null } };

/** `POD_CONVERSATION_AGENT` for a raw query, over the `agent` table as `alias`, which is always a literal of the caller's. */
export function podConversationAgentSql(alias: string): Prisma.Sql {
  const { raw, sql } = clientPrisma();
  const agent = raw(alias);
  return sql`(${agent}.assistant_conversation_id IS NOT NULL AND ${agent}.virtual_agent_id IS NOT NULL)`;
}

/**
 * Agents `oid`, or any agent `oid` owns, may message by name or pick from a list: `isOwner`, as a query — their own —
 * less every pod conversation's agent, which only its own conversation's page messages. Two conditions rather than
 * one, so not even its owner picks one of those out of a list of sessions.
 */
export function agentsMessageableBy(oid: string): Prisma.AgentWhereInput {
  return { ownerOid: oid, NOT: POD_CONVERSATION_AGENT };
}

export interface LoadedMessageRef extends MessageRef {
  id: bigint;
}

/**
 * A message as `canReadMessage`, `replyRoute` and `canLaunchTokenReadMessage` read it. An agent on it is its id and
 * its owner and nothing more: every rule those three apply is about who owns the thread, so `ownerOnly` — which only
 * `tagRefusal` reads, and a tag names an agent rather than a message — is not among the columns.
 */
export async function loadMessageRef(db: Database, id: bigint): Promise<LoadedMessageRef | undefined> {
  const row = await db.message.findUnique({
    where: { id },
    select: {
      id: true,
      kind: true,
      authorOid: true,
      authorAgent: { select: { id: true, ownerOid: true } },
      targetAgent: { select: { id: true, ownerOid: true } },
      parent: { select: { authorOid: true } }
    }
  });
  if (row === null) {
    return undefined;
  }
  const { parent, ...rest } = row;
  return { ...rest, parentAuthorOid: parent?.authorOid ?? null };
}

/** Every agent a virtual agent's sessions registered: what its launch token may act for and read as. */
export async function virtualAgentSessions(db: Database, virtualAgentId: string): Promise<string[]> {
  const rows = await db.agent.findMany({ where: { virtualAgentId }, select: { id: true } });
  return rows.map((row) => row.id);
}

/** A feedback project's team besides its owner, which `feedbackProjectAccess` and `feedbackLinkAccess` read. */
export async function feedbackMemberOids(db: Database, projectId: string): Promise<string[]> {
  const rows = await db.feedbackMember.findMany({ where: { projectId }, select: { memberOid: true }, orderBy: { memberOid: "asc" } });
  return rows.map((row) => row.memberOid);
}

/** A feedback project's owner and team, for a rule asked of a project named only by its id; `undefined` for none. */
export async function feedbackTeam(db: Database, projectId: string): Promise<{ ownerOid: string; memberOids: string[] } | undefined> {
  const project = await db.feedbackProject.findUnique({ where: { id: projectId }, select: { ownerOid: true } });
  return project === null ? undefined : { ownerOid: project.ownerOid, memberOids: await feedbackMemberOids(db, projectId) };
}

/** A visual regression verification's member rows, for `visualRegressionAccess`. */
export async function visualRegressionMemberOids(db: Database, verificationId: string): Promise<string[]> {
  const rows = await db.visualRegressionMember.findMany({ where: { verificationId }, select: { memberOid: true }, orderBy: { memberOid: "asc" } });
  return rows.map((row) => row.memberOid);
}

/** A verification's owner and team, for a rule asked of a verification named only by its id; `undefined` for none. */
export async function visualRegressionTeam(db: Database, verificationId: string): Promise<{ ownerOid: string; memberOids: string[] } | undefined> {
  const verification = await db.visualRegressionVerification.findUnique({ where: { id: verificationId }, select: { ownerOid: true } });
  return verification === null ? undefined : { ownerOid: verification.ownerOid, memberOids: await visualRegressionMemberOids(db, verificationId) };
}
