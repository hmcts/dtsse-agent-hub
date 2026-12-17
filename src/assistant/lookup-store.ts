import { canManageVirtualAgent } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { podGate } from "../agents/client-features.ts";
import { isUuid } from "../agents/store.ts";
import type { EventHub } from "../realtime/hub.ts";
import { notify } from "../realtime/notify.ts";
import type { Database, PrismaClient } from "../store/prisma.ts";
import { findAssistantWithClaims, wakeAssistant } from "./assistant-store.ts";
import {
  checkResults,
  isGithubKind,
  isJiraDetailKind,
  LOOKUP_NOUNS,
  LOOKUP_RATE_LIMIT,
  LOOKUP_RATE_WINDOW_MS,
  LOOKUP_RETENTION_MS,
  type LookupAnswer,
  type LookupKind,
  type LookupResponse,
  lookupResponse
} from "./lookups.ts";

/**
 * A lookup as the hub keeps it: recorded when the owner asks, sent to their pod on its sessions stream, answered by
 * the pod, and read back by the request that asked. See "Atlassian lookups" in docs/agent-api.md.
 */

export interface LookupQuestion {
  viewerOid: string;
  kind: LookupKind;
  query: string;
  /** A Confluence space key to narrow the search to, already checked. */
  space: string | null;
  /** For a GitHub Project: the repository owner whose Projects to search, already checked. */
  owner?: string | null;
  /** For a `jira_epic`: the token of the pod's last page, to read the page after it; absent for the first. */
  after?: string | null;
  signIn: boolean;
}

/** The lookup to wait for, or what to answer straight away because the pod cannot be asked. */
export type Asked = { lookupId: string; virtualAgentId: string } | { answer: LookupResponse };

/** The claim a pod needs to answer a kind of lookup. */
function lookupClaim(question: Pick<LookupQuestion, "kind" | "after">): "github-lookups" | "jira-epic-paging" | "jira-lookups" | "lookups" {
  if (isGithubKind(question.kind)) {
    return "github-lookups";
  }
  if (question.after !== undefined && question.after !== null) {
    return "jira-epic-paging";
  }
  return isJiraDetailKind(question.kind) ? "jira-lookups" : "lookups";
}

/**
 * Records the question for the viewer's own assistant and tells its pod. A stopped assistant is started, and a failed
 * one tried again, rather than asked, and a pod whose client cannot answer is not sent a frame nobody would read: a GitHub search needs
 * `github-lookups` as well, and a read of one Jira epic or issue `jira-lookups`, which a client that knows only the
 * search kinds does not claim; a further page of an epic's stories needs `jira-epic-paging`.
 */
export async function askLookup(prisma: PrismaClient, question: LookupQuestion, now: Date = new Date()): Promise<Asked> {
  const found = await findAssistantWithClaims(prisma, question.viewerOid);
  if (found === undefined || !canManageVirtualAgent(question.viewerOid, found.assistant)) {
    throw new HttpError(404, "you have no assistant to search with yet");
  }
  const { assistant, claims } = found;
  // A failed one is tried again as a stopped one is started: otherwise the picker would say it was waking for ever.
  if (assistant.desired === "stopped" || assistant.status === "failed") {
    await wakeAssistant(prisma, question.viewerOid, assistant, now);
    return { answer: { status: "waking" } };
  }
  const gate = podGate({ status: assistant.status, ...claims }, lookupClaim(question));
  if (gate !== "ok") {
    return { answer: { status: gate } };
  }
  const id = await prisma.$transaction(async (tx) => {
    // The assistant's rows are taken one lookup at a time, so two tabs cannot both find room under the limit.
    await tx.$queryRaw`SELECT 1 FROM virtual_agent WHERE id = ${assistant.id}::uuid FOR UPDATE`;
    await tx.assistantLookup.deleteMany({ where: { virtualAgentId: assistant.id, createdAt: { lt: new Date(now.getTime() - LOOKUP_RETENTION_MS) } } });
    const recent = await tx.assistantLookup.count({
      where: { virtualAgentId: assistant.id, createdAt: { gte: new Date(now.getTime() - LOOKUP_RATE_WINDOW_MS) } }
    });
    if (recent >= LOOKUP_RATE_LIMIT) {
      throw new HttpError(429, "that is a lot of searches at once; wait a moment and try again");
    }
    const row = await tx.assistantLookup.create({
      data: {
        virtualAgentId: assistant.id,
        kind: question.kind,
        query: question.query,
        spaceKey: question.space,
        githubOwner: question.owner ?? null,
        after: question.after ?? null,
        signIn: question.signIn,
        createdAt: now
      },
      select: { id: true }
    });
    await notify(tx, { type: "assistant_lookup", lookup_id: row.id, virtual_agent_id: assistant.id, owner_oid: question.viewerOid });
    return row.id;
  });
  return { lookupId: id, virtualAgentId: assistant.id };
}

/** What a stored lookup answers, or `undefined` while the pod has not. A lookup that has gone answers `timeout`. */
async function readLookup(db: Database, lookupId: string): Promise<LookupResponse | undefined> {
  const row = await db.assistantLookup.findUnique({ where: { id: lookupId }, select: { kind: true, status: true, results: true, error: true, detail: true } });
  return row === null ? { status: "timeout" } : lookupResponse(row);
}

/**
 * Waits for the pod's answer: on its NOTIFY, and on a slow poll as well, since a NOTIFY sent while this pod's listener
 * was reconnecting is gone. Subscribed before the first read, so an answer committed in between is not missed.
 */
export async function waitForLookup(
  db: Database,
  hub: EventHub,
  lookupId: string,
  { timeoutMs, pollMs = 2000, signal }: { timeoutMs: number; pollMs?: number; signal?: AbortSignal }
): Promise<LookupResponse> {
  return await new Promise<LookupResponse>((resolve) => {
    let done = false;
    let reading = false;
    let again = false;
    const finish = (answer: LookupResponse) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        unsubscribe();
        signal?.removeEventListener("abort", aborted);
        resolve(answer);
      }
    };
    const check = async (): Promise<void> => {
      if (done) {
        return;
      }
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        const answer = await readLookup(db, lookupId);
        if (answer !== undefined) {
          finish(answer);
        }
      } catch {
        // A failed read is tried again on the next poll; the timeout bounds it.
      } finally {
        reading = false;
      }
      if (again) {
        again = false;
        await check();
      }
    };
    const aborted = () => finish({ status: "timeout" });
    const unsubscribe = hub.subscribe((event) => {
      if ((event.type === "assistant_lookup_answered" && event.lookup_id === lookupId) || event.type === "resync") {
        void check();
      }
    });
    const timer = setTimeout(() => finish({ status: "timeout" }), timeoutMs);
    const poll = setInterval(() => void check(), pollMs);
    signal?.addEventListener("abort", aborted, { once: true });
    void check();
  });
}

/**
 * The pod's answer, kept only for one of its own lookups that is still unanswered, so a late or repeated answer, or one
 * for another assistant's lookup, changes nothing. Results that are not of the lookup's kind are refused.
 */
export async function answerLookup(
  prisma: PrismaClient,
  virtualAgent: { id: string; ownerOid: string },
  lookupId: string,
  answer: LookupAnswer,
  now: Date = new Date()
): Promise<void> {
  if (!isUuid(lookupId)) {
    return;
  }
  const row = await prisma.assistantLookup.findUnique({ where: { id: lookupId }, select: { virtualAgentId: true, kind: true, status: true } });
  if (row === null || row.virtualAgentId !== virtualAgent.id || row.status !== "pending") {
    return;
  }
  let data: { status: string; results?: object; error?: string; detail?: string | null; answeredAt: Date };
  if ("results" in answer) {
    const results = checkResults(row.kind as LookupKind, answer.results);
    if (results === undefined) {
      const nouns = LOOKUP_NOUNS[row.kind as LookupKind];
      throw new HttpError(400, `those are not ${nouns.where} ${nouns.many}`);
    }
    data = { status: "done", results, answeredAt: now };
  } else {
    data = { status: "failed", error: answer.error, detail: answer.detail ?? null, answeredAt: now };
  }
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.assistantLookup.updateMany({ where: { id: lookupId, virtualAgentId: virtualAgent.id, status: "pending" }, data });
    if (count > 0) {
      await notify(tx, { type: "assistant_lookup_answered", lookup_id: lookupId, virtual_agent_id: virtualAgent.id, owner_oid: virtualAgent.ownerOid });
    }
  });
}

/** What the sessions stream sends the pod for one lookup. */
export interface LookupFrame {
  lookup_id: string;
  kind: string;
  query: string;
  space: string | null;
  /** For a GitHub Project: the owner whose Projects to search. */
  owner: string | null;
  /** For a `jira_epic`: the pod's token for the page to read, null for the first. */
  after: string | null;
  sign_in: boolean;
}

/** The frame for a lookup of this virtual agent's still waiting for an answer, or `undefined`. */
export async function pendingLookup(db: Database, virtualAgentId: string, lookupId: string): Promise<LookupFrame | undefined> {
  const row = await db.assistantLookup.findUnique({
    where: { id: lookupId },
    select: { virtualAgentId: true, kind: true, query: true, spaceKey: true, githubOwner: true, after: true, signIn: true, status: true }
  });
  if (row === null || row.virtualAgentId !== virtualAgentId || row.status !== "pending") {
    return undefined;
  }
  return { lookup_id: lookupId, kind: row.kind, query: row.query, space: row.spaceKey, owner: row.githubOwner, after: row.after, sign_in: row.signIn };
}
