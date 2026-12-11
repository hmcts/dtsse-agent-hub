import { HttpError } from "../agent-api/http.ts";
import { askLookup, waitForLookup } from "../assistant/lookup-store.ts";
import { JIRA_DETAIL_WAIT_MS, type LookupResponse } from "../assistant/lookups.ts";
import { realtime } from "../realtime/process.ts";
import type { PrismaClient } from "../store/prisma.ts";
import { virtualAgentsEnabled } from "../virtual-agents/settings.ts";
import type { JiraLookup } from "./jira-source.ts";

/** Reads one Jira issue, or an epic and its stories, through the viewer's own assistant and waits for the answer. */
export function jiraLookupFor(prisma: PrismaClient, viewerOid: string): JiraLookup {
  return async (kind, key, after): Promise<LookupResponse> => {
    if (!virtualAgentsEnabled()) {
      throw new HttpError(404, "reading Jira is not available on this deployment");
    }
    // Subscribed before the lookup is recorded, so an answer that comes back before the wait starts is still heard.
    const { hub, listener } = realtime();
    await listener.ready();
    const asked = await askLookup(prisma, { viewerOid, kind, query: key, space: null, after: after ?? null, signIn: false });
    return "answer" in asked ? asked.answer : await waitForLookup(prisma, hub, asked.lookupId, { timeoutMs: JIRA_DETAIL_WAIT_MS });
  };
}
