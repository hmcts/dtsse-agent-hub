import type { NextRequest } from "next/server";
import { errorResponse, json, readJson } from "@/agent-api/http";
import { findAssistant } from "@/assistant/assistant-store";
import { GITHUB_OWNER_RE } from "@/assistant/github";
import { askLookup, waitForLookup } from "@/assistant/lookup-store";
import { isGithubKind, isJiraDetailKind, isLookupKind, LOOKUP_WAIT_MS, type LookupResponse, lookupQuery, SPACE_KEY_RE, searchable } from "@/assistant/lookups";
import { credentialBackend } from "@/credentials/backend";
import { realtime } from "@/realtime/process";
import { prisma } from "@/store/prisma";
import { reconnectSignIn } from "@/virtual-agents/logins";
import { virtualAgentsEnabled } from "@/virtual-agents/settings";
import { uiRefusals, uiViewer } from "../../request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A fresh GitHub sign-in for the person's assistant, for a search GitHub refused for want of one. */
async function signInToGithub(viewerOid: string): Promise<Response> {
  const assistant = await findAssistant(prisma, viewerOid);
  if (assistant === undefined) {
    return errorResponse(404, "you have no assistant to sign in with yet");
  }
  const backend = credentialBackend(prisma);
  if (!backend.available) {
    return json({ status: "failed", detail: backend.reason } satisfies LookupResponse);
  }
  await reconnectSignIn(prisma, backend.store, viewerOid, assistant.id, "github");
  return json({ status: "signing_in" } satisfies LookupResponse);
}

/**
 * Searches the signed-in person's own Jira, Confluence or GitHub, as them, through their assistant's pod, and answers
 * what it found. The person comes from the session cookie and never from the request, so there is nobody else's
 * Atlassian or GitHub to ask. See "Atlassian lookups" in docs/agent-api.md.
 *
 * A route rather than a server action because the panel cancels a search as the person types on, and an aborted
 * fetch is something a server action cannot be.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const viewer = await uiViewer(request);
  if (viewer instanceof Response) {
    return viewer;
  }
  if (!virtualAgentsEnabled()) {
    return errorResponse(404, "searching Atlassian is not available on this deployment");
  }
  return await uiRefusals("atlassian lookup", async () => {
    const body = (await readJson(request)) as { kind?: unknown; query?: unknown; space?: unknown; owner?: unknown; sign_in?: unknown };
    if (!isLookupKind(body.kind) || isJiraDetailKind(body.kind)) {
      return errorResponse(400, "kind must be jira_project, confluence_page, github_repo or github_project");
    }
    // gh is signed in as the pod boots, so a GitHub sign-in is the boot's: the saved token goes and the assistant
    // restarts to relay a code, which grants the scopes asked for now. Answered at once, as an Atlassian one is, and
    // before the search's own checks, since it searches nothing.
    if (body.sign_in === true && isGithubKind(body.kind)) {
      return await signInToGithub(viewer.oid);
    }
    // A Project is searched for in one owner, the chosen repository's. The pod searches as the person, so it can only
    // ever see Projects they can see whatever owner is named.
    const owner = body.kind === "github_project" ? body.owner : null;
    if (owner !== null && !(typeof owner === "string" && GITHUB_OWNER_RE.test(owner))) {
      return errorResponse(400, "choose the repository first: its owner's Projects are the ones searched");
    }
    const space = body.kind === "confluence_page" && typeof body.space === "string" && body.space !== "" ? body.space : null;
    if (space !== null && !SPACE_KEY_RE.test(space)) {
      return errorResponse(400, "that is not a Confluence space key");
    }
    const query = lookupQuery(body.query);
    const signIn = body.sign_in === true;
    if (!signIn && !searchable(query, body.kind)) {
      return json({ status: "done", results: [] } satisfies LookupResponse);
    }
    // Subscribed before the lookup is recorded, so an answer that comes back before the wait starts is still heard.
    const { hub, listener } = realtime();
    await listener.ready();
    const asked = await askLookup(prisma, {
      viewerOid: viewer.oid,
      kind: body.kind,
      query: query === "" ? "-" : query,
      space,
      owner: owner as string | null,
      signIn
    });
    if ("answer" in asked) {
      return json(asked.answer);
    }
    if (signIn) {
      // The pod answers once the person has finished signing in, which takes minutes; the panel follows the sign-in
      // through the page instead, and searches again when it is done.
      return json({ status: "signing_in" } satisfies LookupResponse);
    }
    return json(await waitForLookup(prisma, hub, asked.lookupId, { timeoutMs: LOOKUP_WAIT_MS, signal: request.signal }));
  });
}
