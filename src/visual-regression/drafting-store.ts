import { podSetupGrant } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import type { Database, PrismaClient } from "../store/prisma.ts";
import { ownedVerification, teamVerification } from "./store.ts";
import type { Scope } from "./verification.ts";

/**
 * The conversations an owner starts to draft a verification's set-up, and the pod's reach that each gives: reading the
 * verification and saving set-ups, as the owner, from that conversation alone.
 */

/** Records that `conversationId`, the owner's own, was started to draft the verification's set-up. */
export async function recordDrafting(prisma: PrismaClient, viewerOid: string, verificationId: string, conversationId: string): Promise<void> {
  await ownedVerification(prisma, viewerOid, verificationId);
  await prisma.$transaction(async (tx) => {
    const conversation = await tx.assistantConversation.count({ where: { id: conversationId, ownerOid: viewerOid } });
    if (conversation === 0) {
      throw new HttpError(404, "that conversation is not yours");
    }
    await tx.visualRegressionDrafting.create({ data: { verificationId, conversationId, ownerOid: viewerOid } });
  });
}

const NOT_DRAFTING = "this conversation was not started to draft that verification's set-up";

/**
 * The person a pod acts as on a verification's set-up: its owner, who must own the verification (anyone else's is not
 * found, or refused when they are on its team), and only for `conversationId`, the conversation the pod's session says
 * it is, when the owner started that conversation to draft it.
 */
export async function podSetupOwner(
  db: Database,
  virtualAgent: { id: string; ownerOid: string },
  verificationId: string,
  conversationId: string | null,
  now: Date = new Date()
): Promise<string> {
  const { access } = await teamVerification(db, virtualAgent.ownerOid, verificationId).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) {
      return { access: "none" as const };
    }
    throw error;
  });
  const row =
    access !== "none" && conversationId !== null && isUuid(conversationId)
      ? await db.visualRegressionDrafting.findFirst({
          where: { verificationId, conversationId },
          select: { conversationId: true, createdAt: true, conversation: { select: { virtualAgentId: true } } }
        })
      : null;
  const drafting = row === null ? null : { conversationId: row.conversationId, virtualAgentId: row.conversation.virtualAgentId, createdAt: row.createdAt };
  const grant = podSetupGrant(access, drafting, { conversationId, virtualAgentId: virtualAgent.id }, now);
  if (grant === "not_found") {
    throw new HttpError(404, "not found");
  }
  if (grant === "not_drafting") {
    throw new HttpError(403, NOT_DRAFTING);
  }
  return virtualAgent.ownerOid;
}

/** What a pod drafting a set-up is told of the verification, beside its current set-up. */
export interface PodVerification {
  id: string;
  name: string;
  reference_url: string;
  target_url: string;
  scope: Scope;
  scope_value: string | null;
  /** The identity providers its sign-ins may pass through. */
  sign_in_origins: string[];
  archived: boolean;
}

export async function podVerification(db: Database, verificationId: string): Promise<PodVerification> {
  const row = await db.visualRegressionVerification.findUniqueOrThrow({
    where: { id: verificationId },
    select: { id: true, name: true, referenceUrl: true, targetUrl: true, scope: true, scopeValue: true, signInOrigins: true, archivedAt: true }
  });
  return {
    id: row.id,
    name: row.name,
    reference_url: row.referenceUrl,
    target_url: row.targetUrl,
    scope: row.scope as Scope,
    scope_value: row.scopeValue,
    sign_in_origins: row.signInOrigins,
    archived: row.archivedAt !== null
  };
}
