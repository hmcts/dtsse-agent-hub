import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { heartbeat, registerAgent } from "../../src/agents/store.ts";
import * as artefactRoute from "../../src/app/api/agent/[agentId]/artefact/route.ts";
import * as artefactByIdRoute from "../../src/app/api/agent/[agentId]/artefacts/[documentId]/route.ts";
import * as artefactsRoute from "../../src/app/api/agent/[agentId]/artefacts/route.ts";
import * as confluenceRoute from "../../src/app/api/agent/[agentId]/confluence/route.ts";
import * as githubRoute from "../../src/app/api/agent/[agentId]/github/route.ts";
import * as heartbeatRoute from "../../src/app/api/agent/[agentId]/heartbeat/route.ts";
import * as jiraRoute from "../../src/app/api/agent/[agentId]/jira/route.ts";
import * as streamRoute from "../../src/app/api/agent/[agentId]/stream/route.ts";
import * as transcriptRoute from "../../src/app/api/agent/[agentId]/transcript/route.ts";
import * as agentsRoute from "../../src/app/api/agent/agents/route.ts";
import * as registerRoute from "../../src/app/api/agent/register/route.ts";
import * as claimRoute from "../../src/app/api/orchestrator/claim/route.ts";
import * as observedRoute from "../../src/app/api/orchestrator/virtual-agents/[id]/observed/route.ts";
import * as uiTranscriptRoute from "../../src/app/api/ui/agents/[id]/transcript/route.ts";
import * as lookupsRoute from "../../src/app/api/ui/assistant/lookups/route.ts";
import * as lookupAnswerRoute from "../../src/app/api/virtual/[virtualAgentId]/lookups/[lookupId]/route.ts";
import * as sessionsRoute from "../../src/app/api/virtual/[virtualAgentId]/sessions/route.ts";
import * as statusRoute from "../../src/app/api/virtual/[virtualAgentId]/status/route.ts";
import { writeArtefact } from "../../src/assistant/artefact-store.ts";
import { ensureAssistant, wakeAssistant } from "../../src/assistant/assistant-store.ts";
import { CONFLUENCE_EXPORT_TIMEOUT_MS } from "../../src/assistant/confluence.ts";
import {
  createConversation,
  findConversation,
  listConversations,
  pinConversation,
  sidebarConversations,
  sidebarKinds
} from "../../src/assistant/conversation-store.ts";
import { ITEMS_CREATE_REFUSED, ITEMS_EXPORT_REFUSED } from "../../src/assistant/documents.ts";
import { readExportDefaults, saveExportDefaults } from "../../src/assistant/export-default-store.ts";
import { createFolder } from "../../src/assistant/folder-store.ts";
import { assistantFrame } from "../../src/assistant/frame.ts";
import { GITHUB_EXPORT_TIMEOUT_MS } from "../../src/assistant/github.ts";
import { JIRA_EXPORT_TIMEOUT_MS } from "../../src/assistant/jira.ts";
import { askLookup, pendingLookup } from "../../src/assistant/lookup-store.ts";
import { LOOKUP_RATE_LIMIT, LOOKUP_RETENTION_MS } from "../../src/assistant/lookups.ts";
import { searchConversations } from "../../src/assistant/search-store.ts";
import { linkSession, pendingWakes } from "../../src/assistant/session-store.ts";
import { accessToConversation, conversationsSharedBy, conversationsSharedWith, shareConversation } from "../../src/assistant/shares.ts";
import { isChat } from "../../src/assistant/sidebar.ts";
import { credentialBackend } from "../../src/credentials/backend.ts";
import { putCredential } from "../../src/credentials/store.ts";
import { directAsPerson } from "../../src/messages/send.ts";
import { createDirect, expireDeliveries } from "../../src/messages/store.ts";
import { subscribe, subscriptions } from "../../src/topics/store.ts";
import { appendEntries } from "../../src/transcripts/store.ts";
import { MAX_VIRTUAL_AGENTS_PER_USER } from "../../src/virtual-agents/limits.ts";
import { stopVirtualAgents } from "../../src/virtual-agents/stop.ts";
import { type ClaimedVirtualAgent, type ClaimResult, createVirtualAgent, setDesired } from "../../src/virtual-agents/store.ts";
import { sweepVirtualAgents } from "../../src/virtual-agents/sweep.ts";
import { form, podFixture } from "./assistant-pod.ts";
import { assistantSuite } from "./assistant-suite.ts";
import { insertUser, type Person, prisma } from "./database.ts";
import { call, jsonOf } from "./routes.ts";
import { frames } from "./sse-reader.ts";

vi.mock("next/headers", async () => {
  const { jar } = await import("./web-session.ts");
  return { cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }) };
});
vi.mock("next/cache", async () => {
  const { revalidated } = await import("./web-session.ts");
  return { revalidatePath: (path: string) => void revalidated.push(path) };
});

const { actAs } = await import("./web-session.ts");
const actions = await import("../../src/app/_actions/assistant.ts");
const folderActions = await import("../../src/app/_actions/folders.ts");
const { agentAddress, assistantConversation, assistantFolder, assistantFolderName, assistantModel, openAssistant, unsentNewChat } = await import(
  "../../src/web/data.ts"
);

const ALICE: Person = { oid: "dev-alice", name: "Dev alice (sign-in disabled)", email: "alice@dev.invalid" };
const BOB: Person = { oid: "dev-bob", name: "Dev bob (sign-in disabled)", email: "bob@dev.invalid" };
const VIEWER = { ...ALICE, tid: "dev", modelRoute: "own-licence" as const, actionLogReader: false };

const CONFLUENCE_PARENT = { id: "280959611", title: "Guides", space_id: "280952876", space_key: "CCD", space_name: "Core Case Data" };

const documentIds = new Map<string, string>();

/** The id the browser makes for the document a test opens in a conversation, the same on every save of it. */
function docOf(conversationId: string): string {
  const known = documentIds.get(conversationId) ?? randomUUID();
  documentIds.set(conversationId, known);
  return known;
}

type Handler<P> = (request: Request, context: { params: Promise<P> }) => Promise<Response>;

async function pod<P>(handler: Handler<P>, token: string, path: string, params: P, method = "GET", body?: unknown, signal?: AbortSignal): Promise<Response> {
  const request = new Request(`http://localhost:3000${path}`, {
    method,
    signal,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return await handler(request, { params: Promise.resolve(params) });
}

async function orchestrator<P>(handler: Handler<P>, path: string, params: P, body: unknown): Promise<Response> {
  const request = new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { "x-dev-orchestrator": "preview-01", "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  return await handler(request, { params: Promise.resolve(params) });
}

/** The person's assistant, claimed and started by the orchestrator, with its pod's launch token. */
async function startedAssistant(): Promise<{ id: string; token: string; claimed: ClaimedVirtualAgent }> {
  await insertUser(ALICE);
  const assistant = await ensureAssistant(prisma, VIEWER);
  const response = await orchestrator(claimRoute.POST, "/api/orchestrator/claim", {}, { cluster: "preview-01" });
  const claimed = (await jsonOf<ClaimResult>(response)).virtual_agents.find((entry) => entry.id === assistant.id)!;
  await orchestrator(
    observedRoute.POST,
    `/api/orchestrator/virtual-agents/${assistant.id}/observed`,
    { id: assistant.id },
    {
      generation: claimed.generation,
      replicas_ready: 1,
      pod_phase: "Running"
    }
  );
  return { id: assistant.id, token: claimed.launch_token!, claimed };
}

function register(
  token: string,
  sessionId: string,
  conversationId?: string,
  reported: { skills?: { name: string; description: string }[]; clientFeatures?: string[]; repo?: string; branch?: string } = {}
): Promise<Response> {
  return pod(registerRoute.POST, token, "/api/agent/register", {}, "POST", {
    session_id: sessionId,
    name: "session",
    ...(conversationId === undefined ? {} : { conversation_id: conversationId }),
    ...(reported.repo === undefined ? {} : { repo: reported.repo }),
    ...(reported.branch === undefined ? {} : { branch: reported.branch }),
    ...(reported.skills === undefined ? {} : { skills: reported.skills }),
    // Left out unless a test is a newer client: a pod runs whatever client version its image booted with.
    ...(reported.clientFeatures === undefined ? {} : { client_features: reported.clientFeatures })
  });
}

/** The browser's own read of a session's transcript, as the person named by `persona`. */
function uiTranscript(persona: string, agentId: string): Promise<Response> {
  const request = new NextRequest(`http://localhost:3000/api/ui/agents/${agentId}/transcript`, { headers: { cookie: `ah_dev_persona=${persona}` } });
  return uiTranscriptRoute.GET(request, { params: Promise.resolve({ id: agentId }) });
}

async function sessionOf(conversationId: string): Promise<{ agentId: string; sessionId: string }> {
  const conversation = await prisma.assistantConversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: { agent: { select: { id: true, sessionId: true } } }
  });
  return { agentId: conversation.agent!.id, sessionId: conversation.agent!.sessionId };
}

/**
 * Alice's Claude Code session on her own laptop, and the conversation the hub gives it: an ordinary registration
 * that is nobody's pod and names no conversation, which is the whole of what makes a chat local.
 */
async function laptopChat(sessionId = "alices-laptop"): Promise<string> {
  await registerAgent(prisma, { ...ALICE, tid: "dev" }, { sessionId, name: sessionId, cwd: null, repo: null, branch: null, host: null });
  return (await prisma.assistantConversation.findFirstOrThrow({ where: { virtualAgentId: null }, orderBy: { createdAt: "desc" } })).id;
}

/** A prompt typed at the laptop: a chat with nothing said in it is left out of the list, so a test that lists one needs this. */
async function typedAtLaptop(conversationId: string): Promise<void> {
  const agent = await prisma.agent.findFirstOrThrow({ where: { assistantConversationId: conversationId } });
  await appendEntries(prisma, { id: agent.id, ownerOid: agent.ownerOid }, agent.sessionId, [
    { key: "typed", role: "user", content: { text: "look at the claim" }, truncated: false, redacted: false, message_id: null, occurred_at: new Date() }
  ]);
}

assistantSuite([ALICE, BOB]);

describe("the person's assistant", () => {
  it("should create a virtual agent on the first visit of someone who has none, and reuse it on the next", async () => {
    await insertUser(ALICE);
    // A first visit is someone who has connected nothing yet, not the suite's connected Alice.
    await prisma.credential.deleteMany({ where: { ownerOid: ALICE.oid } });
    const first = await openAssistant(VIEWER);
    const second = await openAssistant(VIEWER);

    expect(second.assistant.id).toBe(first.assistant.id);
    expect(await prisma.virtualAgent.findMany({ where: { ownerOid: ALICE.oid }, select: { name: true } })).toEqual([{ name: "assistant" }]);
    expect(first.assistant).toMatchObject({ needed: ["github", "claude"], onboarded: false, readiness: { percent: 10 } });
  });

  it("should answer not found and create no virtual agent when the Assistant is opened with virtual agents off", async () => {
    await insertUser(ALICE);
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "false");

    await expect(openAssistant(VIEWER)).rejects.toMatchObject({ digest: expect.stringContaining("404") });

    expect(await prisma.virtualAgent.count({ where: { ownerOid: ALICE.oid } })).toBe(0);
  });

  it("should count the person as onboarded with GitHub and the model key stored and no Azure", async () => {
    await insertUser(ALICE);
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      throw new Error(backend.reason);
    }
    for (const [kind, value] of [
      ["github", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
      ["claude", `sk-ant-oat01-${"a".repeat(40)}`]
    ] as const) {
      await putCredential(prisma, backend.store, { actorOid: ALICE.oid, ownerOid: ALICE.oid, kind, value, via: "web" });
    }

    const home = await openAssistant(VIEWER);

    expect(home.assistant).toMatchObject({ needed: ["github", "claude"], optional: ["azure", "jenkins", "atlassian", "figma"], onboarded: true });
  });

  it("should offer the plugins the hub is configured with, and the ones the assistant loads", async () => {
    await insertUser(ALICE);
    vi.stubEnv("VIRTUAL_AGENT_PLUGINS", "pcs=PCS team workflows,dtsse");

    expect((await openAssistant(VIEWER)).plugins).toEqual({
      available: [
        { name: "pcs", description: "PCS team workflows" },
        { name: "dtsse", description: "" }
      ],
      checked: []
    });
  });

  it("should offer an empty list of plugins when the hub is configured with none", async () => {
    await insertUser(ALICE);
    vi.stubEnv("VIRTUAL_AGENT_PLUGINS", "");

    expect((await openAssistant(VIEWER)).plugins).toEqual({ available: [], checked: [] });
  });

  // A malformed configuration hides the plugins section and leaves the rest of the Assistant working, because it is
  // someone's whole chat surface and they can neither see the configuration nor fix it. Both halves of that are load
  // bearing: the section hides because `pluginOffer` catches, and the first visit gets that far at all because
  // `createVirtualAgent` reads the offer list only when plugins are ticked. The hub's own plugin surfaces read the
  // same catch and name the fault in place of their plugin form, which is where it is actionable.
  it("should create the assistant and hide the plugins section on a first visit when the configuration is malformed", async () => {
    await insertUser(ALICE);
    vi.stubEnv("VIRTUAL_AGENT_PLUGINS", "Not A Plugin Name");

    const home = await openAssistant(VIEWER);

    expect(home.plugins).toBeNull();
    expect(await prisma.virtualAgent.findMany({ where: { ownerOid: ALICE.oid }, select: { name: true, plugins: true } })).toEqual([
      { name: "assistant", plugins: [] }
    ]);
  });

  it("should hide the plugins section on a return visit when the configuration is malformed", async () => {
    await insertUser(ALICE);
    const existing = await ensureAssistant(prisma, VIEWER);
    vi.stubEnv("VIRTUAL_AGENT_PLUGINS", "Not A Plugin Name");

    const home = await openAssistant(VIEWER);

    expect(home.plugins).toBeNull();
    expect(home.assistant.id).toBe(existing.id);
  });

  it("should use the person's first virtual agent when they already have several", async () => {
    await insertUser(ALICE);
    const first = await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "gateway", name: "pcs-api" });
    await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "gateway", name: "ccd" });

    expect((await ensureAssistant(prisma, VIEWER)).id).toBe(first.id);
    expect(await prisma.virtualAgent.count({ where: { ownerOid: ALICE.oid } })).toBe(2);
  });

  it("should count the virtual agent it creates towards the person's limit", async () => {
    await insertUser(ALICE);
    await ensureAssistant(prisma, VIEWER);
    for (let index = 1; index < MAX_VIRTUAL_AGENTS_PER_USER; index += 1) {
      await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "gateway", name: `agent-${index}` });
    }

    await expect(createVirtualAgent(prisma, { owner: ALICE, modelRoute: "gateway", name: "one-too-many" })).rejects.toMatchObject({ status: 409 });
  });

  it("should move to the next virtual agent when the first is being deleted", async () => {
    await insertUser(ALICE);
    const first = await ensureAssistant(prisma, VIEWER);
    const second = await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "gateway", name: "second" });
    await setDesired(prisma, ALICE.oid, first.id, "deleted");

    expect((await ensureAssistant(prisma, VIEWER)).id).toBe(second.id);
  });

  it("should create one virtual agent when two tabs race to open the Assistant", async () => {
    await insertUser(ALICE);
    const [one, two] = await Promise.all([ensureAssistant(prisma, VIEWER), ensureAssistant(prisma, VIEWER)]);

    expect(one.id).toBe(two.id);
    expect(await prisma.virtualAgent.count({ where: { ownerOid: ALICE.oid } })).toBe(1);
  });

  // A page being read is not the person asking for their assistant: an open tab that restarted it on every refresh
  // answered each of the sweep's stops with a new pod. Something they do starts it, through `wakeAssistant`.
  it("should leave a stopped assistant stopped when the person comes back, and start it when they ask", async () => {
    await insertUser(ALICE);
    const assistant = await ensureAssistant(prisma, VIEWER);
    await setDesired(prisma, ALICE.oid, assistant.id, "stopped");

    const back = await ensureAssistant(prisma, VIEWER);
    expect(back.desired).toBe("stopped");

    expect(await wakeAssistant(prisma, ALICE.oid, back)).toBe("started");
    expect((await ensureAssistant(prisma, VIEWER)).desired).toBe("running");
  });

  // `ensureAssistant` leaves an existing row's `model_route` alone, and the pod boots on it, so an `AIGateway.User`
  // app role granted after the row was made puts the viewer on a different route from their own assistant. What
  // `/assistant` asks for must then be storable: it asks for the row's credentials, and the only Claude token the
  // hub will ever hand that pod is the one this page can take.
  it.each([
    ["gateway", "own-licence", ["github", "claude"], true],
    ["own-licence", "gateway", ["github", "azure"], true],
    ["own-licence", "own-licence", ["github", "claude"], true],
    ["gateway", "gateway", ["github", "azure"], false]
  ] as const)(
    "should ask for the assistant's own credentials and allow every one of them when the viewer is on %s and the row on %s",
    async (viewerRoute, rowRoute, needed, claudeTokenUsable) => {
      await insertUser(ALICE);
      await createVirtualAgent(prisma, { owner: ALICE, modelRoute: rowRoute, name: "assistant" });

      const home = await openAssistant({ ...ALICE, tid: "dev", modelRoute: viewerRoute, actionLogReader: false });

      expect(home.assistant.needed).toEqual(needed);
      // The row's route and not the viewer's, because the Connections list words how this assistant reaches Claude.
      expect(home.assistant.modelRoute).toBe(rowRoute);
      expect(home.credentials).toMatchObject({ modelRoute: viewerRoute, claudeTokenUsable });
    }
  );

  // Microsoft 365 stored and the briefing claimed either way, so the viewer's route is all that differs.
  it.each([
    ["gateway", true],
    ["own-licence", false]
  ] as const)("should offer the morning briefing only to an AI Gateway user when the viewer is on %s", async (modelRoute, offered) => {
    await podFixture(["morning-briefing"])(ALICE);
    const viewer = { ...VIEWER, modelRoute };
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      throw new Error(backend.reason);
    }
    const connection = JSON.stringify({ refresh_token: "a-refresh-token", account: "alice@hmcts.net", scope: "Mail.Read" });
    await putCredential(prisma, backend.store, { actorOid: ALICE.oid, ownerOid: ALICE.oid, kind: "microsoft", value: connection, via: "web" });

    expect((await openAssistant(viewer)).briefing).toBe(offered);
  });
});

describe("folders", () => {
  it("should make, list, rename and delete the viewer's folders, revalidating the sidebar each time", async () => {
    await startedAssistant();

    const created = await folderActions.createFolder({ name: "PCS" });
    expect(created).toMatchObject({ ok: true });
    const id = (created as { id: string }).id;
    expect((await openAssistant(VIEWER)).folders).toEqual([{ id, name: "PCS", chats: [] }]);

    expect(await folderActions.renameFolder({ folderId: id, name: "Possession" })).toEqual({ ok: true });
    expect((await assistantFolder(VIEWER, id))?.name).toBe("Possession");
    expect(await assistantFolderName(VIEWER, id)).toBe("Possession");

    expect(await folderActions.deleteFolder({ folderId: id })).toEqual({ ok: true });
    expect(await assistantFolder(VIEWER, id)).toBeUndefined();
    expect(await assistantFolderName(VIEWER, id)).toBeUndefined();
  });

  it("should move the viewer's chat into a folder and out again", async () => {
    await startedAssistant();
    const folder = (await folderActions.createFolder({ name: "PCS" })) as { id: string };
    const chat = (await actions.startConversation({ product: "pcs", body: "hi" })) as { id: string };

    expect(await folderActions.moveConversationToFolder({ conversationId: chat.id, folderId: folder.id })).toEqual({ ok: true });
    expect((await assistantFolder(VIEWER, folder.id))?.chats.map((row) => row.id)).toEqual([chat.id]);
    expect((await assistantConversation(VIEWER, chat.id))?.folderId).toBe(folder.id);

    expect(await folderActions.moveConversationToFolder({ conversationId: chat.id, folderId: null })).toEqual({ ok: true });
    expect((await assistantFolder(VIEWER, folder.id))?.chats).toEqual([]);
    expect((await assistantConversation(VIEWER, chat.id))?.folderId).toBeNull();
  });

  it("should hand a folder's new chat back only the file opened in that folder", async () => {
    await startedAssistant();
    const folder = (await folderActions.createFolder({ name: "PCS" })) as { id: string };
    const opened = (await actions.openConversation({ product: "pcs", folderId: folder.id })) as { id: string };
    await prisma.assistantUpload.create({
      data: { conversationId: opened.id, ownerOid: ALICE.oid, fileName: "a.pdf", storedName: "a.pdf", mediaType: "application/pdf", bytes: 1n, state: "stored" }
    });

    expect((await unsentNewChat(VIEWER, folder.id))?.id).toBe(opened.id);
    expect(await unsentNewChat(VIEWER)).toBeUndefined();
  });

  it("should answer a refusal as the person's sentence", async () => {
    await startedAssistant();

    expect(await folderActions.createFolder({ name: " " })).toEqual({ ok: false, error: "a folder name is 1 to 80 characters" });
    expect(await folderActions.renameFolder({ folderId: randomUUID(), name: "x" })).toEqual({ ok: false, error: "no such folder" });
    expect(await folderActions.deleteFolder({ folderId: 42 })).toEqual({ ok: false, error: "no such folder" });
    expect(await folderActions.moveConversationToFolder({ conversationId: randomUUID(), folderId: null })).toEqual({
      ok: false,
      error: "no such conversation"
    });
  });

  it("should refuse every folder action while the CFT Workspace is off", async () => {
    vi.stubEnv("VIRTUAL_AGENTS_ENABLED", "false");
    const off = { ok: false, error: "the CFT Workspace is not available on this deployment" };

    expect(await folderActions.createFolder({ name: "PCS" })).toEqual(off);
    expect(await folderActions.renameFolder({ folderId: randomUUID(), name: "x" })).toEqual(off);
    expect(await folderActions.deleteFolder({ folderId: randomUUID() })).toEqual(off);
    expect(await folderActions.moveConversationToFolder({ conversationId: randomUUID(), folderId: null })).toEqual(off);
    expect(await prisma.assistantFolder.count()).toBe(0);
  });
});

describe("conversations", () => {
  it("should start a conversation with its first message queued for an agent that waits for a session", async () => {
    await startedAssistant();
    const started = await actions.startConversation({ product: "ccd", body: "Help me write a user story about listing" });
    expect(started).toMatchObject({ ok: true });
    const id = (started as { id: string }).id;

    const conversation = (await findConversation(prisma, ALICE.oid, id))!;
    expect(conversation).toMatchObject({ product: "ccd", title: "Help me write a user story about listing" });
    expect(conversation.wakeRequestedAt).not.toBeNull();
    const agent = await prisma.agent.findUniqueOrThrow({ where: { id: conversation.agentId! } });
    expect(agent).toMatchObject({ status: "offline", assistantConversationId: id, virtualAgentId: conversation.virtualAgentId, name: "assistant" });
    expect(await prisma.delivery.count({ where: { agentId: agent.id, state: "queued" } })).toBe(1);
  });

  it("should start or open a conversation in one of the viewer's folders when one is named", async () => {
    await startedAssistant();
    const folder = await createFolder(prisma, ALICE.oid, "PCS");

    const started = (await actions.startConversation({ product: "pcs", body: "hi", folderId: folder.id })) as { id: string };
    const opened = (await actions.openConversation({ product: "pcs", folderId: folder.id })) as { id: string };
    const plain = (await actions.startConversation({ product: "pcs", body: "hi", folderId: "" })) as { id: string };

    const folderOf = async (id: string) => (await prisma.assistantConversation.findUniqueOrThrow({ where: { id } })).folderId;
    expect(await folderOf(started.id)).toBe(folder.id);
    expect(await folderOf(opened.id)).toBe(folder.id);
    expect(await folderOf(plain.id)).toBeNull();
  });

  it("should refuse to start a conversation in a folder that is not the viewer's", async () => {
    await startedAssistant();
    await insertUser(BOB);
    const bobs = await createFolder(prisma, BOB.oid, "Bob's");

    expect(await actions.startConversation({ product: "pcs", body: "hi", folderId: bobs.id })).toEqual({ ok: false, error: "no such folder" });
    expect(await actions.openConversation({ product: "pcs", folderId: bobs.id })).toEqual({ ok: false, error: "no such folder" });
  });

  it("should refuse a product it does not offer when starting a conversation", async () => {
    await startedAssistant();

    expect(await actions.startConversation({ product: "nonsense", body: "hi" })).toEqual({ ok: false, error: "pick a product from the list" });
  });

  it("should adopt the conversation's agent and clear its wake when the pod's session registers for it", async () => {
    const { id: assistantId, token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hello" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);

    const response = await register(token, sessionId, id);

    expect(response.status).toBe(200);
    expect((await jsonOf(response)).agent_id).toBe(agentId);
    expect(await findConversation(prisma, ALICE.oid, id)).toMatchObject({ agentId, wakeRequestedAt: null, sessionState: "live" });
    expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id: assistantId } })).agentId).toBeNull();
    expect(await pendingWakes(prisma, assistantId)).toEqual([]);
  });

  it("should move the conversation to the new session's agent when a /clear registers a new session id", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hello" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);

    const cleared = await jsonOf(await register(token, "after-clear", id));

    expect(cleared.agent_id).not.toBe(agentId);
    expect((await findConversation(prisma, ALICE.oid, id))!.agentId).toBe(cleared.agent_id);
  });

  it("should refuse a registration naming another assistant's conversation", async () => {
    const { token } = await startedAssistant();
    await insertUser(BOB);
    const bobs = await ensureAssistant(prisma, { oid: BOB.oid, modelRoute: "gateway" });
    const conversation = await createConversation(prisma, BOB.oid, { product: "general" });

    expect(bobs.id).not.toBe(conversation.id);
    expect((await register(token, "stray", conversation.id)).status).toBe(409);
    expect((await register(token, "stray", "not-a-uuid")).status).toBe(409);
  });

  it("should replay the queued message to the session once its stream connects", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "nfdiv", body: "What is a conditional order?" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);

    const abort = new AbortController();
    const stream = frames(await pod(streamRoute.GET, token, `/api/agent/${agentId}/stream`, { agentId }, "GET", undefined, abort.signal));
    const [direct] = await stream.named("direct", 1);
    abort.abort();
    await stream.cancel();

    const data = JSON.parse(direct!.data!);
    expect(data).toMatchObject({
      from_owner: true,
      message: { body: "What is a conditional order?" },
      assistant: { conversation_id: id, product: "nfdiv", product_label: "No Fault Divorce (NFDIV)", artefact_version: 0, artefact_updated_by: null }
    });
  });

  it("should not expire a new message to a conversation whose agent has been offline for days", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "old" })) as { id: string }).id;
    const { agentId } = await sessionOf(id);
    await prisma.agent.update({ where: { id: agentId }, data: { lastHeartbeatAt: new Date(Date.now() - 3 * 86_400_000) } });

    await prisma.$transaction(async (tx) => {
      await expireDeliveries(tx, 86_400, 100);
    });

    expect(await prisma.delivery.count({ where: { agentId, state: "queued" } })).toBe(1);

    await prisma.delivery.updateMany({ where: { agentId }, data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
    await prisma.$transaction(async (tx) => {
      await expireDeliveries(tx, 86_400, 100);
    });
    expect(await prisma.delivery.count({ where: { agentId, state: "expired" } })).toBe(1);
  });

  /**
   * The exemption above belongs to a pod, whose session a queued message is what wakes. Nothing wakes a session on
   * somebody's laptop, so a message to one that was last seen days ago is not waiting to start anything and expires
   * on the agent's own offline clock, as it would for a session in no conversation at all. Left on the delivery's
   * clock, every laptop chat would hold a colleague's thread at "queued" for a further day.
   */
  it("should expire a new message to a conversation with no pod on the agent's offline clock", async () => {
    const laptop = await registerAgent(
      prisma,
      { ...ALICE, tid: "dev" },
      { sessionId: "alices-laptop", name: "alices-laptop", cwd: null, repo: null, branch: null, host: null }
    );
    await prisma.agent.update({ where: { id: laptop.id }, data: { status: "offline", lastHeartbeatAt: new Date(Date.now() - 3 * 86_400_000) } });
    await directAsPerson(prisma, ALICE.oid, laptop.id, "still there?");

    await prisma.$transaction(async (tx) => {
      await expireDeliveries(tx, 86_400, 100);
    });

    expect((await prisma.assistantConversation.findFirstOrThrow()).virtualAgentId).toBeNull();
    expect(await prisma.delivery.count({ where: { agentId: laptop.id, state: "expired" } })).toBe(1);
  });

  it("should keep a conversation's agent from everyone else and off the messageable list", async () => {
    await startedAssistant();
    await insertUser(BOB);
    const id = ((await actions.startConversation({ product: "general", body: "private" })) as { id: string }).id;
    const { agentId } = await sessionOf(id);

    await expect(directAsPerson(prisma, BOB.oid, agentId, "peek")).rejects.toMatchObject({ status: 404 });
    const listed = await call(agentsRoute.GET, { as: ALICE, path: "/api/agent/agents", params: {} });
    expect((await jsonOf(listed)).agents.map((agent: { id: string }) => agent.id)).not.toContain(agentId);
  });

  it("should send the hub's agent page for a conversation's agent to the conversation when its owner opens it", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId } = await sessionOf(id);

    expect(await agentAddress(VIEWER, agentId)).toEqual({ kind: "chat", conversationId: id });
    expect(await agentAddress({ ...BOB, tid: "dev" }, agentId)).toEqual({ kind: "none" });
  });

  it("should show only the owner their conversation, and nobody else", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "probate", body: "hi" })) as { id: string }).id;

    expect(await assistantConversation(VIEWER, id)).toMatchObject({ id, productLabel: "Probate", agentStatus: "offline" });
    expect(await assistantConversation({ ...BOB, tid: "dev", modelRoute: "gateway", actionLogReader: false }, id)).toBeUndefined();
    actAs("bob");
    expect(await actions.sendAssistantMessage({ conversationId: id, body: "hi" })).toEqual({ ok: false, error: "that conversation no longer exists" });
  });

  /**
   * The activity line, including how many subagents the answer is waiting on, is derived in the browser from these
   * entries. Nothing says so on the wire, so what keeps it from a non-owner is the transcript read itself.
   */
  it("should send a session's tool calls to the owner and to nobody else, so only they see what it is doing", async () => {
    const { token } = await startedAssistant();
    await insertUser(BOB);
    const id = ((await actions.startConversation({ product: "general", body: "look into this" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    await pod(transcriptRoute.POST, token, `/api/agent/${agentId}/transcript`, { agentId }, "POST", {
      session_id: sessionId,
      entries: [{ key: "e1", role: "tool_use", content: { id: "t1", name: "Agent", input: { description: "dig" } }, occurred_at: new Date().toISOString() }]
    });

    const owner = await uiTranscript("alice", agentId);
    expect(owner.status).toBe(200);
    expect((await jsonOf(owner)).entries).toMatchObject([{ role: "tool_use", content: { id: "t1", name: "Agent" } }]);

    expect((await uiTranscript("bob", agentId)).status).toBe(404);
    expect(await assistantConversation({ ...BOB, tid: "dev", modelRoute: "gateway", actionLogReader: false }, id)).toBeUndefined();
  });

  it("should carry a session's skills to the conversation page and the new chat when it registers", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { sessionId } = await sessionOf(id);

    expect((await assistantConversation(VIEWER, id))?.skills).toEqual([]);
    expect((await openAssistant(VIEWER)).skills).toEqual([]);
    await register(token, sessionId, id, {
      skills: [
        { name: "cft-how-to", description: "Find a how-to recipe" },
        { name: "cft-explain", description: "Answer a what is X question" }
      ]
    });

    expect((await assistantConversation(VIEWER, id))?.skills).toEqual([
      { name: "cft-explain", description: "Answer a what is X question" },
      { name: "cft-how-to", description: "Find a how-to recipe" }
    ]);
    expect((await openAssistant(VIEWER)).skills).toEqual([
      { name: "cft-explain", description: "Answer a what is X question" },
      { name: "cft-how-to", description: "Find a how-to recipe" }
    ]);
  });

  it("should offer the pod's skills on the conversation page when the conversation's own session has not registered", async () => {
    const { token } = await startedAssistant();
    const first = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    await register(token, (await sessionOf(first)).sessionId, first, { skills: [{ name: "cft-explain", description: "Answer a what is X question" }] });
    const second = ((await actions.startConversation({ product: "general", body: "and another" })) as { id: string }).id;

    expect((await assistantConversation(VIEWER, second))?.skills).toEqual([{ name: "cft-explain", description: "Answer a what is X question" }]);

    await register(token, (await sessionOf(second)).sessionId, second, { skills: [{ name: "cft-how-to", description: "Find a how-to recipe" }] });
    expect((await assistantConversation(VIEWER, second))?.skills).toEqual([{ name: "cft-how-to", description: "Find a how-to recipe" }]);
  });

  it("should offer no skills on a laptop chat's page when its session has reported none, whatever the pod has", async () => {
    const { token } = await startedAssistant();
    const onPod = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    await register(token, (await sessionOf(onPod)).sessionId, onPod, { skills: [{ name: "cft-explain", description: "Answer a what is X question" }] });
    const local = await laptopChat();

    expect((await assistantConversation(VIEWER, local))?.skills).toEqual([]);
  });

  /** Where a repo-relative path in an answer resolves to, which is the registering session's repo and branch. */
  it("should carry the session's repo and branch to the conversation page as a GitHub base, and none before it registers", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { sessionId } = await sessionOf(id);

    expect((await assistantConversation(VIEWER, id))?.repoBase).toBeNull();

    await register(token, sessionId, id, { repo: "cft-workspace", branch: "feat/repo-relative-links" });
    expect((await assistantConversation(VIEWER, id))?.repoBase).toBe("https://github.com/hmcts/cft-workspace/blob/feat/repo-relative-links/");

    // A session with no branch to report — a detached HEAD, or a worktree git answered nothing for — still links.
    await register(token, sessionId, id, { repo: "cft-workspace" });
    expect((await assistantConversation(VIEWER, id))?.repoBase).toBe("https://github.com/hmcts/cft-workspace/blob/HEAD/");
  });

  it("should record each change of product, and leave it alone when it is the same", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;

    expect(await actions.setConversationProduct({ conversationId: id, product: "ccd" })).toEqual({ ok: true });
    await actions.setConversationProduct({ conversationId: id, product: "ccd" });

    const conversation = (await findConversation(prisma, ALICE.oid, id))!;
    expect(conversation.product).toBe("ccd");
    expect(conversation.productHistory.map((change) => change.product)).toEqual(["ccd"]);
  });

  it("should store and record the pick when the product picked is the default a retired slug reads as", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "ccd", body: "hi" })) as { id: string }).id;
    await prisma.$executeRaw`UPDATE assistant_conversation SET product = 'other' WHERE id = ${id}::uuid`;

    expect(await actions.setConversationProduct({ conversationId: id, product: "general" })).toEqual({ ok: true });

    const [row] = await prisma.$queryRaw<{ product: string }[]>`SELECT product FROM assistant_conversation WHERE id = ${id}::uuid`;
    expect(row!.product).toBe("general");
    expect((await findConversation(prisma, ALICE.oid, id))!.productHistory.map((change) => change.product)).toEqual(["general"]);
  });

  it("should read as the default on every page when a conversation is on a product no longer offered", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "ccd", body: "hi" })) as { id: string }).id;
    // What a replica still on the previous bundle writes during a rolling deploy, and what a retirement leaves.
    await prisma.$executeRaw`UPDATE assistant_conversation SET product = 'other' WHERE id = ${id}::uuid`;

    const view = (await assistantConversation(VIEWER, id))!;

    expect(view).toMatchObject({ product: "general", productLabel: "General" });
    expect((await findConversation(prisma, ALICE.oid, id))!.product).toBe("general");
    expect((await openAssistant(VIEWER)).conversations.flatMap((group) => group.items)).toMatchObject([{ id, product: "general", productLabel: "General" }]);
  });

  it("should tell the session the stored product when a conversation is on one no longer offered", async () => {
    const { id: assistantId } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "ccd", body: "hi" })) as { id: string }).id;
    await prisma.$executeRaw`UPDATE assistant_conversation SET product = 'other' WHERE id = ${id}::uuid`;

    const { agentId } = await sessionOf(id);

    // The session keeps the subject it was started in; its label is the slug, since the list has no name for it.
    expect(await assistantFrame(prisma, agentId)).toMatchObject({ product: "other", product_label: "other" });
    expect((await pendingWakes(prisma, assistantId)).map((wake) => wake.product)).toEqual(["other"]);
  });

  it("should run a new conversation on Sonnet, and tell the pod, when the person has chosen no model", async () => {
    const { id: assistantId } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId } = await sessionOf(id);

    expect(await assistantModel(VIEWER)).toEqual({ model: "sonnet", honoured: false });
    expect(await assistantFrame(prisma, agentId)).toMatchObject({ model: "sonnet" });
    expect((await pendingWakes(prisma, assistantId)).map((wake) => wake.model)).toEqual(["sonnet"]);
  });

  it("should run every chat on the model the person saved, the one already going included, when they change it", async () => {
    const { id: assistantId } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId } = await sessionOf(id);

    expect(await actions.saveAssistantModel(form({ model: "opus" }))).toEqual({ ok: true, confirmation: "Opus saved as the model for your chats" });

    expect(await assistantModel(VIEWER)).toMatchObject({ model: "opus" });
    expect(await assistantFrame(prisma, agentId)).toMatchObject({ model: "opus" });
    expect((await pendingWakes(prisma, assistantId)).map((wake) => wake.model)).toEqual(["opus"]);
  });

  it("should refuse an id the catalogue does not hold and leave the choice they had when they save one", async () => {
    await startedAssistant();
    await actions.saveAssistantModel(form({ model: "opus" }));

    expect(await actions.saveAssistantModel(form({ model: "sonnet --dangerously-skip-permissions" }))).toEqual({
      ok: false,
      error: "pick a model from the list"
    });
    expect(await assistantModel(VIEWER)).toMatchObject({ model: "opus" });
  });

  it("should keep each person's choice to themselves when another person saves their own", async () => {
    await startedAssistant();
    await actions.saveAssistantModel(form({ model: "opus" }));
    await insertUser(BOB);
    actAs("bob");

    expect(await actions.saveAssistantModel(form({ model: "sonnet" }))).toMatchObject({ ok: true });

    const rows = await prisma.assistantModelChoice.findMany({ orderBy: { ownerOid: "asc" }, select: { ownerOid: true, model: true } });
    expect(rows).toEqual([
      { ownerOid: ALICE.oid, model: "opus" },
      { ownerOid: BOB.oid, model: "sonnet" }
    ]);
    expect(await assistantModel(VIEWER)).toMatchObject({ model: "opus" });
  });

  it("should send the pod the default when the stored model has left the catalogue", async () => {
    const { id: assistantId } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    await actions.saveAssistantModel(form({ model: "opus" }));
    await prisma.$executeRaw`UPDATE assistant_model_choice SET model = 'haiku' WHERE owner_oid = ${ALICE.oid}`;
    const { agentId } = await sessionOf(id);

    expect(await assistantModel(VIEWER)).toMatchObject({ model: "sonnet" });
    expect(await assistantFrame(prisma, agentId)).toMatchObject({ model: "sonnet" });
    expect((await pendingWakes(prisma, assistantId)).map((wake) => wake.model)).toEqual(["sonnet"]);
  });

  // Whether the Assistant section's model choice can promise the choice is in force now, read from the pod's own session rather than a
  // conversation's: the supervisor is what starts a session on the model. Nothing is gated on it.
  it("should report the choice honoured once the pod's own session claims the family aliases", async () => {
    const { token, claimed } = await startedAssistant();
    await register(token, claimed.id, undefined, { clientFeatures: ["model", "model-alias"] });

    expect(await assistantModel(VIEWER)).toEqual({ model: "sonnet", honoured: true });
  });

  it("should report it not honoured when the pod's own session claims the older model feature alone", async () => {
    const { token, claimed } = await startedAssistant();
    await register(token, claimed.id, undefined, { clientFeatures: ["model"] });

    expect(await assistantModel(VIEWER)).toEqual({ model: "sonnet", honoured: false });
  });

  it("should offer no model choice to somebody with no assistant at all", async () => {
    await insertUser(ALICE);

    expect(await assistantModel(VIEWER)).toBeUndefined();
  });

  it("should carry attachments on a frame built for a delivery and leave them out of one built for a wake", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { sessionId } = await sessionOf(id);
    // A client from before client features existed: it reports none, so it claims none. No frame field is gated on
    // the claim yet, so what decides `attachments` is the message, not the session — see `AssistantFrame`.
    await register(token, sessionId, id);
    const { agentId } = await sessionOf(id);
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: agentId } })).clientFeatures).toBeNull();

    const { id: messageId } = await prisma.message.findFirstOrThrow({ where: { kind: "direct" }, select: { id: true } });
    const frame = {
      conversation_id: id,
      product: "general",
      product_label: "General",
      model: "sonnet",
      artefact_version: 0,
      artefact_updated_by: null,
      artefacts: [],
      deck_version: 0,
      deck_updated_by: null,
      deck_revision: 0,
      deck_agent_version: 0,
      decks: [],
      docmosis_version: 0,
      docmosis_revision: 0,
      docmosis_updated_by: null,
      docmosis_templates: [],
      notify_version: 0,
      notify_revision: 0,
      notify_updated_by: null,
      notify_templates: []
    };

    // A wake is "this conversation needs a session", so there is no message whose files the field could name.
    expect(await assistantFrame(prisma, agentId)).toEqual(frame);
    expect(await assistantFrame(prisma, agentId, messageId)).toEqual({ ...frame, attachments: [] });
  });

  it("should offer the conversation what its session's client claimed, so the composer can act on it", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { sessionId } = await sessionOf(id);

    // Before any session has registered, and after an old client's, the conversation claims nothing.
    expect((await assistantConversation(VIEWER, id))!.clientFeatures).toBeNull();
    await register(token, sessionId, id);
    expect((await assistantConversation(VIEWER, id))!.clientFeatures).toBeNull();

    // The pod is restarted on a newer client, which re-registers the same session.
    await register(token, sessionId, id, { clientFeatures: ["attachments"] });

    expect((await assistantConversation(VIEWER, id))!.clientFeatures).toEqual(["attachments"]);
  });

  it("should rename and delete a conversation with everything it holds", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId } = await sessionOf(id);

    expect(await actions.renameConversation({ conversationId: id, title: "  Listing   notes " })).toEqual({ ok: true });
    expect((await findConversation(prisma, ALICE.oid, id))!.title).toBe("Listing notes");
    expect(await actions.deleteConversation({ conversationId: id })).toEqual({ ok: true });

    expect(await prisma.assistantConversation.count()).toBe(0);
    expect(await prisma.agent.count({ where: { id: agentId } })).toBe(0);
    expect(await prisma.message.count({ where: { kind: "direct" } })).toBe(0);
  });

  it("should pin and unpin a conversation, list it under Pinned alone while pinned, and back under its date when not", async () => {
    await startedAssistant();
    const first = ((await actions.startConversation({ product: "general", body: "first" })) as { id: string }).id;
    const second = ((await actions.startConversation({ product: "general", body: "second" })) as { id: string }).id;
    const sections = async () => (await openAssistant(VIEWER)).conversations.map((group) => [group.label, group.items.map((item) => item.id)]);

    expect(await sections()).toEqual([["Today", [second, first]]]);

    expect(await actions.pinConversation({ conversationId: first, pinned: true })).toEqual({ ok: true });
    expect((await findConversation(prisma, ALICE.oid, first))!.pinnedAt).toEqual(expect.any(Date));
    expect(await sections()).toEqual([
      ["Pinned", [first]],
      ["Today", [second]]
    ]);

    expect(await actions.pinConversation({ conversationId: second, pinned: true })).toEqual({ ok: true });
    expect(await sections()).toEqual([["Pinned", [second, first]]]);

    expect(await actions.pinConversation({ conversationId: second, pinned: false })).toEqual({ ok: true });
    expect((await findConversation(prisma, ALICE.oid, second))!.pinnedAt).toBeNull();
    expect(await sections()).toEqual([
      ["Pinned", [first]],
      ["Today", [second]]
    ]);
    expect((await assistantConversation(VIEWER, first))!.pinned).toBe(true);
    expect((await assistantConversation(VIEWER, second))!.pinned).toBe(false);
    expect((await searchConversations(prisma, ALICE.oid, "first")).map((match) => match.id)).toEqual([first]);
  });

  it("should keep the time a conversation was first pinned when it is pinned again", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const pinnedAt = new Date("2026-10-21T08:00:00.000Z");

    await pinConversation(prisma, ALICE.oid, id, true, pinnedAt);
    await pinConversation(prisma, ALICE.oid, id, true, new Date("2026-10-22T08:00:00.000Z"));

    expect((await findConversation(prisma, ALICE.oid, id))!.pinnedAt).toEqual(pinnedAt);
  });

  it("should read pinned conversations apart from the limit, so recent unpinned ones still fill it however many are pinned", async () => {
    await startedAssistant();
    const start = async (body: string, lastActiveAt: string) => {
      const id = ((await actions.startConversation({ product: "general", body })) as { id: string }).id;
      await prisma.assistantConversation.update({ where: { id }, data: { lastActiveAt: new Date(lastActiveAt) } });
      return id;
    };
    const oldest = await start("oldest", "2026-01-01T00:00:00.000Z");
    const older = await start("older", "2026-02-01T00:00:00.000Z");
    const newer = await start("newer", "2026-03-01T00:00:00.000Z");
    const newest = await start("newest", "2026-04-01T00:00:00.000Z");
    await pinConversation(prisma, ALICE.oid, older, true, new Date("2026-10-01T00:00:00.000Z"));
    await pinConversation(prisma, ALICE.oid, oldest, true, new Date("2026-10-02T00:00:00.000Z"));
    const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

    const sidebar = await sidebarConversations(prisma, ALICE.oid, 2);

    expect(ids(sidebar.pinned)).toEqual([oldest, older]);
    expect(ids(sidebar.recent)).toEqual([newest, newer]);
    expect(ids(await listConversations(prisma, ALICE.oid, 2))).toEqual([newest, newer]);
  });

  it("should refuse to pin someone else's conversation, or one with no pinned state given", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;

    expect(await actions.pinConversation({ conversationId: id, pinned: "yes" })).toEqual({ ok: false, error: "say whether the chat is pinned" });
    await expect(pinConversation(prisma, BOB.oid, id, true)).rejects.toThrow("no such conversation");
    expect((await findConversation(prisma, ALICE.oid, id))!.pinnedAt).toBeNull();
  });

  /**
   * A conversation with no pod is a session on the person's own computer, and removing the chat has to leave that
   * session exactly as it was and keep the chat gone. `agent.assistant_conversation_id` is `ON DELETE CASCADE` and the
   * agent's own dependants cascade from there, so the row is deleted only once the agent is detached. A detached
   * laptop session is otherwise linked a fresh chat by its next heartbeat, so the detach also marks it
   * (`chat_removed_at`) as one never to be given another.
   *
   * The rename is here too: every write to a conversation announces it inside its own transaction, so a write path
   * that could not announce one with no pod would roll back and leave a chat nobody can rename or get rid of.
   */
  it("should delete a conversation with no pod, keep it gone through its session's writes and heartbeats, and leave the session on the laptop standing", async () => {
    const laptop = await registerAgent(
      prisma,
      { ...ALICE, tid: "dev" },
      { sessionId: "alices-laptop", name: "alices-laptop", cwd: null, repo: null, branch: null, host: null }
    );
    const id = (await prisma.assistantConversation.findFirstOrThrow()).id;
    await typedAtLaptop(id);
    await subscribe(prisma, laptop.id, ["pcs"]);
    // Seeded rather than sent: nobody can direct another owner's session any more, so a cross-owner direct is a row
    // written before that changed. It is here because a delete that cascaded would take every message of the agent
    // with it, including ones that had nothing to do with the chat being removed.
    const board = await createDirect(prisma, {
      author: { oid: BOB.oid, agentId: null },
      targetAgentId: laptop.id,
      inReplyTo: null,
      body: "nothing to do with that chat"
    });
    await shareConversation(prisma, ALICE.oid, id, BOB.oid);
    await writeArtefact(prisma, (await findConversation(prisma, ALICE.oid, id))!, {
      title: "Notes",
      markdown: "something sensitive",
      baseVersion: 0,
      by: "user"
    });

    expect(await actions.renameConversation({ conversationId: id, title: "On my laptop" })).toEqual({ ok: true });
    expect((await findConversation(prisma, ALICE.oid, id))!.title).toBe("On my laptop");
    expect(await actions.deleteConversation({ conversationId: id })).toEqual({ ok: true });

    expect(await prisma.assistantConversation.count()).toBe(0);
    expect(await prisma.assistantConversationShare.count()).toBe(0);

    await heartbeat(prisma, laptop.id, "busy", "alices-laptop");
    await appendEntries(prisma, { id: laptop.id, ownerOid: ALICE.oid }, "alices-laptop", [
      {
        key: "typed-again",
        role: "user",
        content: { text: "and the next claim" },
        truncated: false,
        redacted: false,
        message_id: null,
        occurred_at: new Date()
      }
    ]);
    const artefact = await call(artefactRoute.PUT, {
      as: ALICE,
      path: `/api/agent/${laptop.id}/artefact`,
      params: { agentId: laptop.id },
      method: "PUT",
      body: { markdown: "written after the chat went", base_version: 0 }
    });
    expect(artefact.status).toBe(404);
    await heartbeat(prisma, laptop.id, "idle", "alices-laptop");
    await registerAgent(
      prisma,
      { ...ALICE, tid: "dev" },
      { sessionId: "alices-laptop", name: "alices-laptop", cwd: null, repo: null, branch: null, host: null }
    );

    expect(await prisma.assistantConversation.count()).toBe(0);
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: laptop.id } })).toMatchObject({
      sessionId: "alices-laptop",
      assistantConversationId: null,
      chatRemovedAt: expect.any(Date)
    });
    expect(await assistantConversation(VIEWER, id)).toBeUndefined();
    expect(await actions.deleteConversation({ conversationId: id })).toEqual({ ok: false, error: "no such conversation" });
    expect((await openAssistant(VIEWER)).conversations).toEqual([]);
    expect(await listConversations(prisma, ALICE.oid)).toEqual([]);
    expect((await sidebarKinds(prisma, ALICE.oid)).local).toBe(false);
    expect(await searchConversations(prisma, ALICE.oid, "claim")).toEqual([]);
    expect(await accessToConversation(prisma, BOB.oid, id)).toBeUndefined();
    expect(await conversationsSharedWith(prisma, BOB.oid)).toEqual([]);
    expect(await conversationsSharedBy(prisma, ALICE.oid)).toEqual([]);

    expect(await prisma.transcriptEntry.count({ where: { agentId: laptop.id } })).toBe(2);
    expect(await subscriptions(prisma, laptop.id)).toEqual(["pcs"]);
    expect(await prisma.message.count({ where: { id: BigInt(board.id) } })).toBe(1);
    expect(await prisma.delivery.count({ where: { agentId: laptop.id } })).toBe(1);
  });

  it("should give a new session a chat of its own when the person removed the last one's", async () => {
    const removed = await laptopChat("alices-laptop");
    await typedAtLaptop(removed);
    expect(await actions.deleteConversation({ conversationId: removed })).toEqual({ ok: true });

    const fresh = await laptopChat("alices-laptop-after-clear");
    await typedAtLaptop(fresh);

    expect(fresh).not.toBe(removed);
    expect((await listConversations(prisma, ALICE.oid)).map((chat) => chat.id)).toEqual([fresh]);
    expect((await sidebarKinds(prisma, ALICE.oid)).local).toBe(true);
  });

  /**
   * Where a chat runs is on every view of it, from `hasPod` and nowhere else, because the screens change on it: the
   * sidebar marks it, and its own page shows the tool calls, hides the attach and offers no stop.
   */
  it("should say on every view of a chat whether it is a session on the person's own computer", async () => {
    const { token } = await startedAssistant();
    const onPod = ((await actions.startConversation({ product: "general", body: "on my assistant" })) as { id: string }).id;
    await register(token, (await sessionOf(onPod)).sessionId, onPod);
    const onLaptop = await laptopChat();
    await typedAtLaptop(onLaptop);

    expect((await assistantConversation(VIEWER, onLaptop))!.local).toBe(true);
    expect((await assistantConversation(VIEWER, onPod))!.local).toBe(false);
    const listed = (await openAssistant(VIEWER)).conversations.flatMap((group) => group.items);
    expect(new Map(listed.map((item) => [item.id, !isChat(item) ? null : (item.mark?.where ?? null)]))).toEqual(
      new Map([
        [onLaptop, "computer"],
        [onPod, "assistant"]
      ])
    );
  });

  /**
   * A local chat's mark is coloured by the state of its session, which lives on the agent rather than on the
   * conversation: the sidebar's read has to bring `agent.status` back with each row or every laptop would be marked
   * the same whatever its session was doing.
   */
  it.each([
    ["busy", "working"],
    ["idle", "ready"],
    ["offline", "disconnected"]
  ] as const)("should mark a listed local chat as %s with the state of its session", async (status, session) => {
    await startedAssistant();
    await actions.startConversation({ product: "general", body: "on my assistant" });
    const onLaptop = await laptopChat();
    await typedAtLaptop(onLaptop);
    await prisma.agent.updateMany({ where: { assistantConversationId: onLaptop }, data: { status } });

    const listed = (await openAssistant(VIEWER)).conversations.flatMap((group) => group.items);

    expect(listed.flatMap((item) => (item.id === onLaptop && isChat(item) ? [item.mark] : []))).toEqual([{ where: "computer", session }]);
  });

  /**
   * A mark is there only to tell one kind of item from another, so somebody whose chats all run on their assistant
   * sees no marks at all. One read answers it for the whole list; see `showsMarks`.
   */
  it("should mark no chat when every one of the person's chats runs on their assistant", async () => {
    const { token } = await startedAssistant();
    const onPod = ((await actions.startConversation({ product: "general", body: "on my assistant" })) as { id: string }).id;
    await register(token, (await sessionOf(onPod)).sessionId, onPod);

    const listed = (await openAssistant(VIEWER)).conversations.flatMap((group) => group.items);

    expect(listed.map((item) => [item.id, !isChat(item) ? null : item.mark])).toEqual([[onPod, null]]);
  });

  it("should wake a conversation when its composer is focused and the session is offline", async () => {
    const { id: assistantId, token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    await prisma.agent.updateMany({ where: { sessionId }, data: { status: "offline" } });

    expect(await actions.warmConversation({ conversationId: id })).toEqual({ ok: true });

    expect((await pendingWakes(prisma, assistantId)).map((wake) => wake.conversation_id)).toEqual([id]);
  });
});

describe("the chat gate", () => {
  /** Leaves the person with only the credentials named, as rows, which is all the gate reads. */
  async function storedOnly(...kinds: ("github" | "azure" | "claude")[]): Promise<void> {
    await prisma.credential.deleteMany({ where: { ownerOid: ALICE.oid, kind: { notIn: kinds } } });
  }

  const BLOCKED = { ok: false, error: "connect your accounts before you start chatting" };

  it("should refuse to start or open a conversation when the person has not connected what the assistant's route needs", async () => {
    await startedAssistant();
    await storedOnly("azure");

    expect(await actions.startConversation({ product: "general", body: "hello" })).toEqual(BLOCKED);
    expect(await actions.openConversation({ product: "general" })).toEqual(BLOCKED);
    expect(await prisma.assistantConversation.count()).toBe(0);
  });

  it("should refuse to export a document as it refuses to send, once a chat credential is gone", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hello" })) as { id: string }).id;
    await actions.saveArtefact({ conversationId: id, documentId: docOf(id), title: "Notes", markdown: "# Notes", baseVersion: 0 });
    await storedOnly("azure");

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual(BLOCKED);
    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual(BLOCKED);
    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: CONFLUENCE_PARENT })).toEqual(BLOCKED);
    expect((await assistantConversation(VIEWER, id))?.documents[0]).toMatchObject({ jira: { status: "none" }, github: { status: "none" } });
  });

  it("should refuse to send or warm when a chat credential is deleted after the conversation was started", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hello" })) as { id: string }).id;
    const queued = await prisma.delivery.count();
    await storedOnly("claude");

    expect(await actions.sendAssistantMessage({ conversationId: id, body: "again" })).toEqual(BLOCKED);
    expect(await actions.warmConversation({ conversationId: id })).toEqual(BLOCKED);
    expect(await prisma.delivery.count()).toBe(queued);
  });

  it("should judge the model key by the assistant's own route when the viewer's differs from it", async () => {
    await insertUser(ALICE);
    await createVirtualAgent(prisma, { owner: ALICE, modelRoute: "gateway", name: "assistant" });
    await storedOnly("github", "claude");

    expect(await actions.startConversation({ product: "general", body: "hello" })).toEqual(BLOCKED);
    expect((await openAssistant(VIEWER)).chat).toBe("blocked");
  });

  it("should open the chat when GitHub and the assistant's model key are stored without Azure", async () => {
    await startedAssistant();
    await storedOnly("github", "claude");

    expect((await openAssistant(VIEWER)).chat).toBe("open");
    expect(await actions.startConversation({ product: "general", body: "hello" })).toMatchObject({ ok: true });
  });

  /**
   * The gate tests the credentials a *pod* needs, so it has nothing to say about a chat that is a session on the
   * person's own computer: that session is already running, on their own Claude Code and their own sign-ins, and all
   * the hub has to do is carry the message to it. Gated, somebody who had never set up an Assistant could read their
   * laptop chats and not answer one, refused in the name of accounts the session never touches.
   */
  it("should let the person send to a chat on their own computer with nothing connected at all", async () => {
    await insertUser(ALICE);
    const laptop = await registerAgent(
      prisma,
      { ...ALICE, tid: "dev" },
      { sessionId: "alices-laptop", name: "alices-laptop", cwd: null, repo: null, branch: null, host: null }
    );
    const id = (await prisma.assistantConversation.findFirstOrThrow()).id;
    await storedOnly();

    expect(await actions.sendAssistantMessage({ conversationId: id, body: "carry on where you left off" })).toMatchObject({ ok: true });

    expect(await prisma.delivery.count({ where: { agentId: laptop.id, state: "queued" } })).toBe(1);
  });

  /**
   * Nothing to wake, and nothing that would ever clear the column if it were written: `pendingWakes` selects on the
   * virtual agent, `linkLocalSession` deliberately leaves the wake alone, and `reportSessions` only sees a pod's own
   * conversations. A wake here would be a row claiming for ever that a session had been asked for.
   */
  it("should ask for no wake on a chat with no pod, whether a message is sent to it or its box is focused", async () => {
    await insertUser(ALICE);
    await registerAgent(
      prisma,
      { ...ALICE, tid: "dev" },
      { sessionId: "alices-laptop", name: "alices-laptop", cwd: null, repo: null, branch: null, host: null }
    );
    const id = (await prisma.assistantConversation.findFirstOrThrow()).id;
    const yesterday = new Date(Date.now() - 86_400_000);
    await prisma.assistantConversation.update({ where: { id }, data: { lastActiveAt: yesterday } });
    await prisma.agent.updateMany({ where: { sessionId: "alices-laptop" }, data: { status: "offline" } });
    await storedOnly();

    expect(await actions.sendAssistantMessage({ conversationId: id, body: "when you are back" })).toMatchObject({ ok: true });
    expect(await actions.warmConversation({ conversationId: id })).toEqual({ ok: true });

    const conversation = (await findConversation(prisma, ALICE.oid, id))!;
    expect(conversation.wakeRequestedAt).toBeNull();
    // The chat still moves up the sidebar when something is sent to it: `touchConversation` does that, not the wake.
    expect(conversation.lastActiveAt.getTime()).toBeGreaterThan(yesterday.getTime());
  });

  describe("bringing back a stopped or failed assistant", () => {
    /** Alice's assistant up, with a chat on it whose session has gone offline. */
    async function offlineChat(): Promise<{ id: string; assistant: string }> {
      const { id: assistant } = await startedAssistant();
      const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
      await prisma.agent.updateMany({ where: { id: (await sessionOf(id)).agentId }, data: { status: "offline" } });
      await prisma.assistantConversation.update({ where: { id }, data: { wakeRequestedAt: null, sessionState: null } });
      return { id, assistant };
    }

    it("should restart a pod that could not start when the person sends to it, rather than leave the message waking", async () => {
      const { id, assistant } = await offlineChat();
      await prisma.virtualAgent.update({ where: { id: assistant }, data: { status: "failed", statusDetail: "it fell over" } });

      expect(await actions.sendAssistantMessage({ conversationId: id, body: "are you there" })).toMatchObject({ ok: true });

      // Back in the queue for an orchestrator to claim, rather than said to be scheduled when nothing yet is.
      expect(await prisma.virtualAgent.findUniqueOrThrow({ where: { id: assistant } })).toMatchObject({ desired: "running", status: "requested" });
    });

    it("should restart a pod that could not start when the person sends to it with a wake already pending", async () => {
      const { id, assistant } = await offlineChat();
      await prisma.assistantConversation.update({ where: { id }, data: { wakeRequestedAt: new Date(Date.now() - 60_000) } });
      await prisma.virtualAgent.update({ where: { id: assistant }, data: { status: "failed" } });

      await actions.sendAssistantMessage({ conversationId: id, body: "still there?" });

      expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id: assistant } })).status).toBe("requested");
    });

    it("should say a chat's pod could not start only while it is meant to be running", async () => {
      const { id, assistant } = await offlineChat();
      await prisma.virtualAgent.update({ where: { id: assistant }, data: { status: "failed" } });

      expect((await assistantConversation(VIEWER, id))?.podFailed).toBe(true);
      await setDesired(prisma, ALICE.oid, assistant, "stopped");
      expect((await assistantConversation(VIEWER, id))?.podFailed).toBe(false);
    });

    it("should start a stopped assistant when its box is focused, even with a wake still pending from before the stop", async () => {
      const { id, assistant } = await offlineChat();
      await setDesired(prisma, ALICE.oid, assistant, "stopped");
      await prisma.assistantConversation.update({ where: { id }, data: { wakeRequestedAt: new Date(Date.now() - 60_000) } });

      expect(await actions.warmConversation({ conversationId: id })).toEqual({ ok: true });

      expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id: assistant } })).desired).toBe("running");
    });

    it("should forget a chat's sessions when its assistant is stopped, and keep its wake for the message waiting on it", async () => {
      const { id, assistant } = await offlineChat();
      const asked = new Date(Date.now() - 60_000);
      await prisma.assistantConversation.update({ where: { id }, data: { wakeRequestedAt: asked, sessionState: "queued", sessionDetail: "two ahead" } });

      await setDesired(prisma, ALICE.oid, assistant, "stopped");

      expect(
        await prisma.assistantConversation.findUniqueOrThrow({ where: { id }, select: { wakeRequestedAt: true, sessionState: true, sessionDetail: true } })
      ).toEqual({
        wakeRequestedAt: asked,
        sessionState: null,
        sessionDetail: null
      });
    });

    it("should wake the pod when the box is focused without moving the chat up the sidebar", async () => {
      const { id, assistant } = await offlineChat();
      const yesterday = new Date(Date.now() - 86_400_000);
      await prisma.assistantConversation.update({ where: { id }, data: { lastActiveAt: yesterday } });
      await setDesired(prisma, ALICE.oid, assistant, "stopped");

      expect(await actions.warmConversation({ conversationId: id })).toEqual({ ok: true });

      expect((await findConversation(prisma, ALICE.oid, id))!.lastActiveAt).toEqual(yesterday);
      expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id: assistant } })).desired).toBe("running");
    });

    it("should leave an assistant already on its way alone when asked to wake it", async () => {
      const { assistant } = await offlineChat();

      expect(await wakeAssistant(prisma, ALICE.oid, await prisma.virtualAgent.findUniqueOrThrow({ where: { id: assistant } }))).toBe("already");
    });
  });

  describe("a message to a pod conversation whose agent reads idle", () => {
    async function idleConversation(sessionState: string | null, started?: Awaited<ReturnType<typeof startedAssistant>>): Promise<string> {
      const { token } = started ?? (await startedAssistant());
      const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
      const { agentId, sessionId } = await sessionOf(id);
      await register(token, sessionId, id);
      await pod(heartbeatRoute.POST, token, `/api/agent/${agentId}/heartbeat`, { agentId }, "POST", { status: "idle" });
      await prisma.assistantConversation.update({ where: { id }, data: { wakeRequestedAt: null, sessionState } });
      return id;
    }

    it.each([null, "starting", "queued"])("should ask for a wake when the supervisor's report leaves the session %s", async (state) => {
      const id = await idleConversation(state);

      expect(await actions.sendAssistantMessage({ conversationId: id, body: "are you there" })).toMatchObject({ ok: true });

      expect((await findConversation(prisma, ALICE.oid, id))!.wakeRequestedAt).not.toBeNull();
    });

    it("should not ask for a wake when the session is live", async () => {
      const id = await idleConversation("live");

      expect(await actions.sendAssistantMessage({ conversationId: id, body: "are you there" })).toMatchObject({ ok: true });

      expect((await findConversation(prisma, ALICE.oid, id))!.wakeRequestedAt).toBeNull();
    });

    it("should keep the time of a wake already pending when another message is sent", async () => {
      const id = await idleConversation(null);
      const asked = new Date(Date.now() - 60_000);
      await prisma.assistantConversation.update({ where: { id }, data: { wakeRequestedAt: asked } });

      await actions.sendAssistantMessage({ conversationId: id, body: "are you there" });

      expect((await findConversation(prisma, ALICE.oid, id))!.wakeRequestedAt).toEqual(asked);
    });

    it("should ask for a wake when the conversation is warmed and its session is not live", async () => {
      const id = await idleConversation(null);

      expect(await actions.warmConversation({ conversationId: id })).toEqual({ ok: true });

      expect((await findConversation(prisma, ALICE.oid, id))!.wakeRequestedAt).not.toBeNull();
    });

    it("should not ask for a wake when the conversation is warmed and its session is live", async () => {
      const id = await idleConversation("live");

      expect(await actions.warmConversation({ conversationId: id })).toEqual({ ok: true });

      expect((await findConversation(prisma, ALICE.oid, id))!.wakeRequestedAt).toBeNull();
    });

    it("should mark the agent offline when the supervisor's report drops the conversation, and leave one it keeps live alone", async () => {
      const started = await startedAssistant();
      const { id: assistantId, token } = started;
      const put = (body: unknown) => pod(sessionsRoute.PUT, token, `/api/virtual/${assistantId}/sessions`, { virtualAgentId: assistantId }, "PUT", body);
      const kept = await idleConversation("live", started);
      const dropped = await idleConversation("live", started);
      const droppedSession = await sessionOf(dropped);

      await put({ sessions: [{ conversation_id: kept, state: "live" }], max: 2 });

      expect((await prisma.agent.findUniqueOrThrow({ where: { id: droppedSession.agentId } })).status).toBe("offline");
      expect((await prisma.agent.findUniqueOrThrow({ where: { id: (await sessionOf(kept)).agentId } })).status).toBe("idle");
    });

    it("should clear the session state and mark the agents offline when the assistant is stopped", async () => {
      const started = await startedAssistant();
      const id = await idleConversation("live", started);
      const { agentId } = await sessionOf(id);

      await stopVirtualAgents(prisma, [started.id], "idle", new Date());

      expect(await findConversation(prisma, ALICE.oid, id)).toMatchObject({ sessionState: null });
      expect((await prisma.agent.findUniqueOrThrow({ where: { id: agentId } })).status).toBe("offline");
    });
  });

  it("should not hold the person when the hub cannot read the credentials", async () => {
    await startedAssistant();
    await storedOnly();
    vi.stubEnv("SESSION_SECRET", "");

    expect((await openAssistant(VIEWER)).chat).toBe("open");
    expect(await actions.startConversation({ product: "general", body: "hello" })).toMatchObject({ ok: true });
  });
});

describe("the sessions stream and report", () => {
  it("should replay pending wakes, then send a close when a conversation is deleted", async () => {
    const { id: assistantId, token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "pcs", body: "hi" })) as { id: string }).id;
    const { sessionId } = await sessionOf(id);

    const abort = new AbortController();
    const stream = frames(
      await pod(sessionsRoute.GET, token, `/api/virtual/${assistantId}/sessions`, { virtualAgentId: assistantId }, "GET", undefined, abort.signal)
    );
    const [wake] = await stream.named("wake", 1);
    expect(JSON.parse(wake!.data!)).toEqual({ conversation_id: id, session_id: sessionId, resume: false, product: "pcs", model: "sonnet" });

    await actions.deleteConversation({ conversationId: id });
    const [close] = await stream.named("close", 1);
    abort.abort();
    await stream.cancel();

    expect(JSON.parse(close!.data!)).toEqual({ conversation_id: id });
  });

  it("should ask the pod to resume a session that has sent its transcript", async () => {
    const { id: assistantId, token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    await pod(transcriptRoute.POST, token, `/api/agent/${agentId}/transcript`, { agentId }, "POST", {
      session_id: sessionId,
      entries: [{ key: "e1", role: "assistant", content: { text: "Hello" }, occurred_at: new Date().toISOString() }]
    });
    await pod(heartbeatRoute.POST, token, `/api/agent/${agentId}/heartbeat`, { agentId }, "POST", { status: "idle" });
    await prisma.agent.update({ where: { id: agentId }, data: { status: "offline" } });

    await actions.sendAssistantMessage({ conversationId: id, body: "again" });

    expect(await pendingWakes(prisma, assistantId)).toEqual([
      { conversation_id: id, session_id: sessionId, resume: true, product: "general", model: "sonnet" }
    ]);
  });

  it("should store what the supervisor reports, and clear a conversation it leaves out", async () => {
    const { id: assistantId, token } = await startedAssistant();
    const first = ((await actions.startConversation({ product: "general", body: "one" })) as { id: string }).id;
    const second = ((await actions.startConversation({ product: "general", body: "two" })) as { id: string }).id;
    const put = (body: unknown) => pod(sessionsRoute.PUT, token, `/api/virtual/${assistantId}/sessions`, { virtualAgentId: assistantId }, "PUT", body);

    expect(
      (
        await put({
          sessions: [
            { conversation_id: first, state: "live" },
            { conversation_id: second, state: "queued", detail: "2 of 2 busy" }
          ],
          max: 2
        })
      ).status
    ).toBe(204);
    expect(await findConversation(prisma, ALICE.oid, second)).toMatchObject({ sessionState: "queued", sessionDetail: "2 of 2 busy" });

    await put({
      sessions: [
        { conversation_id: second, state: "live" },
        { conversation_id: "unknown", state: "live" }
      ],
      max: 2
    });
    expect(await findConversation(prisma, ALICE.oid, first)).toMatchObject({ sessionState: null });
    expect((await put({ sessions: [], max: 0 })).status).toBe(400);
  });

  it("should answer the wake when the supervisor reports a session live, and keep it while one is still starting", async () => {
    // A conversation resumed on a new pod never registers again, so the report is the only thing that can answer its
    // wake. Left pending, it is replayed on every stream the pod opens and keeps taking a newer conversation's slot.
    const { id: assistantId, token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const put = (body: unknown) => pod(sessionsRoute.PUT, token, `/api/virtual/${assistantId}/sessions`, { virtualAgentId: assistantId }, "PUT", body);

    await put({ sessions: [{ conversation_id: id, state: "starting", detail: "resuming the conversation" }], max: 5 });
    expect((await pendingWakes(prisma, assistantId)).map((wake) => wake.conversation_id)).toEqual([id]);

    await put({ sessions: [{ conversation_id: id, state: "live" }], max: 5 });

    expect(await pendingWakes(prisma, assistantId)).toEqual([]);
  });

  it("should send the pod an interrupt, and record the stop, when the person stops the answer", async () => {
    const { id: assistantId, token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id, { clientFeatures: ["stop"] });
    await pod(heartbeatRoute.POST, token, `/api/agent/${agentId}/heartbeat`, { agentId }, "POST", { status: "busy" });

    const abort = new AbortController();
    const stream = frames(
      await pod(sessionsRoute.GET, token, `/api/virtual/${assistantId}/sessions`, { virtualAgentId: assistantId }, "GET", undefined, abort.signal)
    );

    const result = await actions.stopAssistantAnswer({ conversationId: id });
    const [interrupt] = await stream.named("interrupt", 1);
    abort.abort();
    await stream.cancel();

    expect(result).toEqual({ ok: true, stopped: true });
    expect(JSON.parse(interrupt!.data!)).toEqual({ conversation_id: id });
    expect((await assistantConversation(VIEWER, id))?.stopHistory).toHaveLength(1);
  });

  it("should do nothing when there is no answer running to stop", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id, { clientFeatures: ["stop"] });
    await pod(heartbeatRoute.POST, token, `/api/agent/${agentId}/heartbeat`, { agentId }, "POST", { status: "idle" });

    // Pressing stop as the answer lands is a race nobody can be expected to win, so it is not a refusal — but
    // `stopped: false` is what keeps the caller from saying it stopped, and nothing goes in the thread either.
    expect(await actions.stopAssistantAnswer({ conversationId: id })).toEqual({ ok: true, stopped: false });
    expect((await assistantConversation(VIEWER, id))?.stopHistory).toEqual([]);
  });

  it("should refuse to stop, and record nothing, when the session's client cannot act on an interrupt", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    await pod(heartbeatRoute.POST, token, `/api/agent/${agentId}/heartbeat`, { agentId }, "POST", { status: "busy" });

    expect(await actions.stopAssistantAnswer({ conversationId: id })).toMatchObject({ ok: false });
    expect((await assistantConversation(VIEWER, id))?.stopHistory).toEqual([]);
  });

  it("should not let anyone but the owner stop a conversation's answer", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id, { clientFeatures: ["stop"] });
    await pod(heartbeatRoute.POST, token, `/api/agent/${agentId}/heartbeat`, { agentId }, "POST", { status: "busy" });
    await insertUser(BOB);
    actAs("bob");

    expect(await actions.stopAssistantAnswer({ conversationId: id })).toEqual({ ok: false, error: "that conversation no longer exists" });
    actAs("alice");
    expect((await assistantConversation(VIEWER, id))?.stopHistory).toEqual([]);
  });

  it("should refuse the sessions routes to another virtual agent's launch token", async () => {
    const { token } = await startedAssistant();
    await insertUser(BOB);
    const bobs = await createVirtualAgent(prisma, { owner: BOB, modelRoute: "gateway", name: "bobs" });

    expect((await pod(sessionsRoute.PUT, token, `/api/virtual/${bobs.id}/sessions`, { virtualAgentId: bobs.id }, "PUT", { sessions: [], max: 1 })).status).toBe(
      403
    );
  });
});

describe("artefacts", () => {
  it("should let the session write the document against its version and refuse a stale one", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "draft it" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    const route = (method: string, body?: unknown) =>
      pod(method === "GET" ? artefactRoute.GET : artefactRoute.PUT, token, `/api/agent/${agentId}/artefact`, { agentId }, method, body);

    expect(await jsonOf(await route("GET"))).toEqual({ title: null, markdown: "", version: 0, updated_by: null, updated_at: null });
    expect(await jsonOf(await route("PUT", { title: "User story", markdown: "# As a clerk", base_version: 0 }))).toEqual({ version: 1 });

    const stale = await route("PUT", { markdown: "# Mine", base_version: 0 });
    expect(stale.status).toBe(409);
    expect((await jsonOf(stale)).current).toMatchObject({ title: "User story", markdown: "# As a clerk", version: 1, updated_by: "agent" });
  });

  it("should save the person's edit, and hand back the assistant's newer version when theirs is stale", async () => {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "draft it" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);

    expect(await actions.saveArtefact({ conversationId: id, documentId: docOf(id), title: "Plan", markdown: "one\r\ntwo", baseVersion: 0 })).toEqual({
      ok: true,
      saved: true,
      version: 1
    });
    await pod(artefactRoute.PUT, token, `/api/agent/${agentId}/artefact`, { agentId }, "PUT", { markdown: "agent", base_version: 1 });

    expect(await actions.saveArtefact({ conversationId: id, documentId: docOf(id), title: "Plan", markdown: "mine", baseVersion: 1 })).toEqual({
      ok: true,
      saved: false,
      current: { title: "Plan", markdown: "agent", version: 2, updatedBy: "agent" }
    });
    expect((await prisma.assistantDocument.findFirstOrThrow({ where: { conversationId: id } })).markdown).toBe("agent");
  });

  it("should answer 404 for the document of an agent that is not a conversation's", async () => {
    const { id: assistantId, token } = await startedAssistant();
    const registered = await jsonOf(await register(token, "not-a-conversation"));

    expect(assistantId).toBeDefined();
    const refused = await pod(artefactRoute.GET, token, `/api/agent/${registered.agent_id}/artefact`, { agentId: registered.agent_id });
    expect(refused.status).toBe(404);
    expect(await jsonOf(refused)).toEqual({ error: "that agent is not an assistant conversation's" });
  });
});

describe("several documents", () => {
  async function conversationOnPod(): Promise<{ token: string; id: string; agentId: string; assistantId: string }> {
    const { token, id: assistantId } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "draft them" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    return { token, id, agentId, assistantId };
  }

  function agentApi(token: string, agentId: string) {
    return {
      list: () => pod(artefactsRoute.GET, token, `/api/agent/${agentId}/artefacts`, { agentId }),
      create: (body: unknown) => pod(artefactsRoute.POST, token, `/api/agent/${agentId}/artefacts`, { agentId }, "POST", body),
      get: (documentId: string) => pod(artefactByIdRoute.GET, token, `/api/agent/${agentId}/artefacts/${documentId}`, { agentId, documentId }),
      put: (documentId: string, body: unknown) =>
        pod(artefactByIdRoute.PUT, token, `/api/agent/${agentId}/artefacts/${documentId}`, { agentId, documentId }, "PUT", body),
      remove: (documentId: string) => pod(artefactByIdRoute.DELETE, token, `/api/agent/${agentId}/artefacts/${documentId}`, { agentId, documentId }, "DELETE"),
      primary: (method: "GET" | "PUT", body?: unknown) =>
        pod(method === "GET" ? artefactRoute.GET : artefactRoute.PUT, token, `/api/agent/${agentId}/artefact`, { agentId }, method, body)
    };
  }

  it("should list, create, read, write and remove documents by id, oldest first, when the session uses the id routes", async () => {
    const { token, id, agentId } = await conversationOnPod();
    const api = agentApi(token, agentId);

    const plan = await jsonOf(await api.create({ kind: "document", title: "Plan", markdown: "# Plan" }));
    const story = await jsonOf(await api.create({ kind: "ticket", title: "Add a hearing", markdown: "As a clerk" }));
    expect(plan).toEqual({ id: expect.any(String), version: 1 });

    expect((await jsonOf(await api.list())).artefacts).toEqual([
      { id: plan.id, kind: "document", title: "Plan", version: 1, updated_by: "agent", updated_at: expect.any(String) },
      { id: story.id, kind: "ticket", title: "Add a hearing", version: 1, updated_by: "agent", updated_at: expect.any(String) }
    ]);
    expect(await jsonOf(await api.get(story.id))).toMatchObject({ id: story.id, kind: "ticket", markdown: "As a clerk", version: 1 });

    expect(await jsonOf(await api.put(story.id, { markdown: "As a clerk, I want", base_version: 1 }))).toEqual({ version: 2 });
    const stale = await api.put(story.id, { markdown: "late", base_version: 1 });
    expect(stale.status).toBe(409);
    expect((await jsonOf(stale)).current).toMatchObject({ markdown: "As a clerk, I want", version: 2 });

    expect((await api.remove(story.id)).status).toBe(204);
    expect((await api.get(story.id)).status).toBe(404);
    expect((await api.remove(story.id)).status).toBe(404);
    expect((await assistantConversation(VIEWER, id))?.documents.map((document) => document.title)).toEqual(["Plan"]);
  });

  it("should read and write the oldest plain document through /artefact when the conversation holds several", async () => {
    const { token, agentId } = await conversationOnPod();
    const api = agentApi(token, agentId);
    await api.create({ kind: "ticket", title: "Add a hearing", markdown: "As a clerk" });
    const first = await jsonOf(await api.create({ kind: "document", title: "Plan", markdown: "# Plan" }));
    await api.create({ kind: "document", title: "Later", markdown: "# Later" });

    expect(await jsonOf(await api.primary("GET"))).toMatchObject({ title: "Plan", markdown: "# Plan", version: 1 });
    expect(await jsonOf(await api.primary("PUT", { markdown: "# Plan, v2", base_version: 1 }))).toEqual({ version: 2 });
    expect(await jsonOf(await api.get(first.id))).toMatchObject({ markdown: "# Plan, v2", version: 2 });
  });

  it("should make the primary document on the first /artefact write when the conversation has none", async () => {
    const { token, id, agentId } = await conversationOnPod();
    const api = agentApi(token, agentId);

    expect(await jsonOf(await api.primary("PUT", { title: "Plan", markdown: "# Plan", base_version: 0 }))).toEqual({ version: 1 });
    expect((await assistantConversation(VIEWER, id))?.documents).toMatchObject([{ kind: "document", title: "Plan", version: 1, updatedBy: "agent" }]);
    expect((await prisma.assistantConversation.findUniqueOrThrow({ where: { id } })).firstContentAt).not.toBeNull();
  });

  it("should create a document of the browser's id on its first save, and find it again rather than make another on a repeat", async () => {
    const { id } = await conversationOnPod();
    const documentId = randomUUID();

    expect(await actions.saveArtefact({ conversationId: id, documentId, kind: "confluence", title: "Guide", markdown: "# Guide", baseVersion: 0 })).toEqual({
      ok: true,
      saved: true,
      version: 1
    });
    expect(await actions.saveArtefact({ conversationId: id, documentId, kind: "confluence", title: "Guide", markdown: "# Again", baseVersion: 0 })).toEqual({
      ok: true,
      saved: false,
      current: { title: "Guide", markdown: "# Guide", version: 1, updatedBy: "user" }
    });
    expect((await assistantConversation(VIEWER, id))?.documents).toMatchObject([{ id: documentId, kind: "confluence" }]);

    expect(await actions.removeArtefact({ conversationId: id, documentId })).toEqual({ ok: true });
    expect((await assistantConversation(VIEWER, id))?.documents).toEqual([]);
  });

  it("should refuse a second document, or a ticket, but keep the first, when the running pod's client does not claim items", async () => {
    const { token, id, agentId, assistantId } = await conversationOnPod();
    await prisma.virtualAgent.update({ where: { id: assistantId }, data: { status: "running", clientFeatures: ["lookups", "github-lookups"] } });
    const api = agentApi(token, agentId);

    expect(await jsonOf(await api.primary("PUT", { markdown: "# Plan", base_version: 0 }))).toEqual({ version: 1 });
    const second = await api.create({ kind: "document", markdown: "# More" });
    expect(second.status).toBe(409);
    expect(await jsonOf(second)).toEqual({ error: ITEMS_CREATE_REFUSED });
    expect(await actions.saveArtefact({ conversationId: id, documentId: randomUUID(), kind: "ticket", title: "T", markdown: "x", baseVersion: 0 })).toEqual({
      ok: false,
      error: ITEMS_CREATE_REFUSED
    });

    await prisma.virtualAgent.update({ where: { id: assistantId }, data: { clientFeatures: ["lookups", "github-lookups", "items", "item-templates"] } });
    expect((await api.create({ kind: "ticket", markdown: "As a clerk" })).status).toBe(201);
  });

  it("should refuse a ticket or a Confluence page in a chat on the person's own computer, and keep its plain documents", async () => {
    const id = await laptopChat();

    expect(await actions.saveArtefact({ conversationId: id, documentId: randomUUID(), title: "Notes", markdown: "one", baseVersion: 0 })).toMatchObject({
      ok: true
    });
    expect(await actions.saveArtefact({ conversationId: id, documentId: randomUUID(), title: "More", markdown: "two", baseVersion: 0 })).toMatchObject({
      ok: true
    });
    expect(await actions.saveArtefact({ conversationId: id, documentId: randomUUID(), kind: "ticket", title: "T", markdown: "x", baseVersion: 0 })).toEqual({
      ok: false,
      error: "this chat is a session on your own computer, which cannot export, so it holds plain documents only"
    });
  });

  it("should export each document on its own, carry its id in the frame and record a report on the document it was for", async () => {
    const { token, id, agentId } = await conversationOnPod();
    const plan = randomUUID();
    const story = randomUUID();
    await actions.saveArtefact({ conversationId: id, documentId: plan, title: "Plan", markdown: "# Plan", baseVersion: 0 });
    await actions.saveArtefact({ conversationId: id, documentId: story, kind: "ticket", title: "Add a hearing", markdown: "As a clerk", baseVersion: 0 });

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: story, project: "VIBE" })).toEqual({ ok: true });
    const frame = await assistantFrame(prisma, agentId);
    expect(frame?.jira_export).toMatchObject({ document_id: story, project: "VIBE" });
    expect(frame?.artefacts.map((document) => document.id)).toEqual([plan, story]);
    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: plan, project: "VIBE" })).toEqual({ ok: true });

    const exportOf = async (documentId: string) =>
      (await prisma.assistantDocument.findUniqueOrThrow({ where: { id: documentId }, select: { jiraExportId: true } })).jiraExportId!;
    await pod(jiraRoute.PUT, token, `/api/agent/${agentId}/jira`, { agentId }, "PUT", { export_id: await exportOf(story), key: "VIBE-9" });

    const documents = (await assistantConversation(VIEWER, id))?.documents;
    expect(documents?.find((document) => document.id === story)?.jira).toMatchObject({ status: "done", key: "VIBE-9" });
    expect(documents?.find((document) => document.id === plan)?.jira).toMatchObject({ status: "pending" });
  });

  it("should frame each queued export request with its own document's export when two are asked for before the session wakes", async () => {
    const { id, agentId } = await conversationOnPod();
    const first = randomUUID();
    const second = randomUUID();
    await actions.saveArtefact({ conversationId: id, documentId: first, kind: "ticket", title: "First", markdown: "a", baseVersion: 0 });
    await actions.saveArtefact({ conversationId: id, documentId: second, kind: "ticket", title: "Second", markdown: "b", baseVersion: 0 });
    await actions.exportArtefactToJira({ conversationId: id, documentId: first, project: "VIBE" });
    await actions.exportArtefactToJira({ conversationId: id, documentId: second, project: "VIBE" });

    const asked = await prisma.message.findMany({ where: { targetAgentId: agentId, body: { startsWith: "Please export" } }, orderBy: { id: "asc" } });
    const frames = await Promise.all(asked.map((message) => assistantFrame(prisma, agentId, message.id)));

    expect(frames.map((frame) => frame?.jira_export?.document_id)).toEqual([first, second]);
  });

  it("should refuse to send a ticket to Confluence, or a Confluence page to Jira, when the kind does not go there", async () => {
    const { id } = await conversationOnPod();
    const story = randomUUID();
    const page = randomUUID();
    await actions.saveArtefact({ conversationId: id, documentId: story, kind: "ticket", title: "Story", markdown: "x", baseVersion: 0 });
    await actions.saveArtefact({ conversationId: id, documentId: page, kind: "confluence", title: "Page", markdown: "x", baseVersion: 0 });

    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: story, parent: CONFLUENCE_PARENT })).toEqual({
      ok: false,
      error: "this document is a ticket, so it goes to your ticket tool only"
    });
    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: page, project: "VIBE" })).toEqual({
      ok: false,
      error: "this document is a Confluence page, so it goes to Confluence only"
    });
  });

  it("should export only the primary document when the running pod's client does not claim items", async () => {
    const { id, assistantId } = await conversationOnPod();
    const plan = randomUUID();
    const later = randomUUID();
    await actions.saveArtefact({ conversationId: id, documentId: plan, title: "Plan", markdown: "# Plan", baseVersion: 0 });
    await actions.saveArtefact({ conversationId: id, documentId: later, title: "Later", markdown: "# Later", baseVersion: 0 });
    await prisma.virtualAgent.update({ where: { id: assistantId }, data: { status: "running", clientFeatures: ["lookups", "github-lookups"] } });

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: later, project: "VIBE" })).toEqual({ ok: false, error: ITEMS_EXPORT_REFUSED });
    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: plan, project: "VIBE" })).toEqual({ ok: true });
  });

  it("should refuse a document of another conversation, by the agent API and the person's own save alike", async () => {
    const { token, id, agentId } = await conversationOnPod();
    const other = ((await actions.startConversation({ product: "general", body: "another" })) as { id: string }).id;
    const theirs = randomUUID();
    await actions.saveArtefact({ conversationId: other, documentId: theirs, title: "Theirs", markdown: "x", baseVersion: 0 });

    expect((await agentApi(token, agentId).get(theirs)).status).toBe(404);
    expect(await actions.saveArtefact({ conversationId: id, documentId: theirs, title: "Mine", markdown: "y", baseVersion: 0 })).toEqual({
      ok: false,
      error: "that document no longer exists"
    });
    expect(await actions.removeArtefact({ conversationId: id, documentId: theirs })).toEqual({ ok: false, error: "that document no longer exists" });
  });
});

describe("the idle sweep", () => {
  const MORNING = new Date("2026-10-21T07:00:00.000Z");

  it("should keep an assistant running while any of its sessions is busy", async () => {
    const { id: assistantId, token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    await pod(heartbeatRoute.POST, token, `/api/agent/${agentId}/heartbeat`, { agentId }, "POST", { status: "busy" });
    await prisma.virtualAgent.update({
      where: { id: assistantId },
      data: { status: "running", startedAt: MORNING, statusChangedAt: MORNING, lastActiveAt: MORNING }
    });
    // Three hours after a weekday morning start, well before the evening stop.
    const options = { now: new Date("2026-10-21T10:00:00.000Z"), idleMinutes: 120, eveningStop: { hour: 19, minute: 0 } };

    expect((await sweepVirtualAgents(prisma, options))?.idle).toEqual([]);

    await prisma.agent.update({ where: { id: agentId }, data: { status: "idle" } });
    await prisma.transcriptEntry.deleteMany();
    expect((await sweepVirtualAgents(prisma, options))?.idle).toEqual([assistantId]);
  });

  it("should refuse to link a session when called for a conversation that is not there", async () => {
    await expect(
      prisma.$transaction(async (tx) =>
        linkSession(tx, { conversationId: "00000000-0000-0000-0000-000000000000", virtualAgentId: "x", ownerOid: "o", agentId: "a" })
      )
    ).rejects.toBeDefined();
  });
});

describe("jira export", () => {
  async function written(): Promise<{ token: string; id: string; agentId: string }> {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "write a story" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    await actions.saveArtefact({
      conversationId: id,
      documentId: docOf(id),
      title: "Flags for caseworkers",
      markdown: "# Problem\n\nFlags are hidden.",
      baseVersion: 0
    });
    return { token, id, agentId };
  }

  function report(token: string, agentId: string, body: unknown): Promise<Response> {
    return pod(jiraRoute.PUT, token, `/api/agent/${agentId}/jira`, { agentId }, "PUT", body);
  }

  async function currentExport(id: string): Promise<string> {
    return (await prisma.assistantDocument.findFirstOrThrow({ where: { conversationId: id }, select: { jiraExportId: true } })).jiraExportId!;
  }

  it("should ask the session in the chat, with the export in the message's frame, and show the ticket once it reports the key", async () => {
    const { token, id, agentId } = await written();

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual({ ok: true });
    const exportId = await currentExport(id);
    const abort = new AbortController();
    const stream = frames(await pod(streamRoute.GET, token, `/api/agent/${agentId}/stream`, { agentId }, "GET", undefined, abort.signal));
    const sent = await stream.named("direct", 2);
    abort.abort();
    await stream.cancel();
    const request = JSON.parse(sent[1]!.data!);

    expect(request).toMatchObject({
      message: { body: 'Please export the document "Flags for caseworkers" to the VIBE backlog in Jira.' },
      assistant: { conversation_id: id, jira_export: { export_id: exportId, project: "VIBE", issue_type: "Story", labels: ["cft-workspace"] } }
    });
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.jira).toMatchObject({
      status: "pending",
      project: "VIBE",
      requestedAt: expect.any(String)
    });

    expect((await report(token, agentId, { export_id: exportId, key: "VIBE-701" })).status).toBe(204);
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.jira).toEqual({
      status: "done",
      project: "VIBE",
      key: "VIBE-701",
      url: "https://hmcts.atlassian.net/browse/VIBE-701"
    });
  });

  it("should leave the export out of the frame once it is reported or has timed out", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" });
    expect((await assistantFrame(prisma, agentId))?.jira_export?.export_id).toBe(await currentExport(id));

    await prisma.assistantDocument.updateMany({
      where: { conversationId: id },
      data: { jiraRequestedAt: new Date(Date.now() - JIRA_EXPORT_TIMEOUT_MS - 1000) }
    });
    expect((await assistantFrame(prisma, agentId))?.jira_export).toBeUndefined();

    await prisma.assistantDocument.updateMany({ where: { conversationId: id }, data: { jiraRequestedAt: new Date() } });
    await report(token, agentId, { export_id: await currentExport(id), key: "VIBE-702" });
    expect((await assistantFrame(prisma, agentId))?.jira_export).toBeUndefined();
  });

  it("should refuse a second export while one is pending, and any once the document is in Jira", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" });

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual({
      ok: false,
      error: "this document is already being exported"
    });

    await report(token, agentId, { export_id: await currentExport(id), key: "VIBE-701" });

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual({
      ok: false,
      error: "this document is already in Jira as VIBE-701"
    });
  });

  it("should let the person try again under a new export id, and ignore the old one's late report, when the export failed", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" });
    const first = await currentExport(id);
    await report(token, agentId, { export_id: first, error: "Story is not an issue type of VIBE" });
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.jira).toEqual({
      status: "failed",
      project: "VIBE",
      error: "Story is not an issue type of VIBE"
    });

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual({ ok: true });
    expect(await currentExport(id)).not.toBe(first);

    expect((await report(token, agentId, { export_id: first, key: "VIBE-1" })).status).toBe(204);
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.jira).toMatchObject({
      status: "pending",
      project: "VIBE",
      requestedAt: expect.any(String)
    });
  });

  it("should record the project a key is really in when the ticket went somewhere other than asked", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" });

    await report(token, agentId, { export_id: await currentExport(id), key: "OTHER-7" });

    expect((await assistantConversation(VIEWER, id))?.documents[0]?.jira).toMatchObject({ status: "done", key: "OTHER-7", project: "OTHER" });
  });

  it("should allow a new export once the session has not answered in time", async () => {
    const { id } = await written();
    await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" });
    await prisma.assistantDocument.updateMany({
      where: { conversationId: id },
      data: { jiraRequestedAt: new Date(Date.now() - JIRA_EXPORT_TIMEOUT_MS - 1000) }
    });

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual({ ok: true });
  });

  it("should refuse an export of a document nobody has written, or to something that is not a project key", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual({
      ok: false,
      error: "that document no longer exists"
    });
    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "ccd" })).toEqual({
      ok: false,
      error: "pick a Jira project to export to"
    });
  });

  /**
   * A local chat's document is real — `saveArtefact` works there, because the document is a hub row — so the export's
   * own `artefact_version > 0` is satisfied and the only thing standing between the person and a 15-minute wait is
   * this refusal. There is no carrier: `assistantFrame` is the only way the steps reach a session, and the stream
   * route suppresses it for a conversation with no pod. The UI offers no export either; this is the server's half.
   */
  it("should refuse an export from a chat that is a session on the person's own computer, and claim nothing", async () => {
    const id = await laptopChat();
    await actions.saveArtefact({ conversationId: id, documentId: docOf(id), title: "Notes", markdown: "# What I found", baseVersion: 0 });

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual({
      ok: false,
      error: "this chat is a session on your own computer, which cannot export to Jira; download the document and attach it yourself"
    });

    expect(await prisma.assistantDocument.findFirstOrThrow({ where: { conversationId: id }, select: { jiraStatus: true, jiraExportId: true } })).toEqual({
      jiraStatus: null,
      jiraExportId: null
    });
  });

  it("should start a stopped assistant when the person exports", async () => {
    const { id } = await written();
    const assistantId = (await findConversation(prisma, ALICE.oid, id))!.virtualAgentId!;
    await prisma.agent.updateMany({ where: { assistantConversationId: id }, data: { status: "offline" } });
    await setDesired(prisma, ALICE.oid, assistantId, "stopped");

    await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" });

    expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id: assistantId }, select: { desired: true } })).desired).toBe("running");
  });

  it("should refuse a report from an agent that is not a conversation's, and one that breaks the contract", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" });
    const exportId = await currentExport(id);
    const { agent_id: plain } = await jsonOf<{ agent_id: string }>(await register(token, "plain-session"));

    const jiraRefused = await report(token, plain, { export_id: exportId, key: "VIBE-1" });
    expect(jiraRefused.status).toBe(404);
    expect(await jsonOf(jiraRefused)).toEqual({ error: "that agent is not an assistant conversation's" });
    expect((await report(token, agentId, { export_id: exportId, key: "not a key" })).status).toBe(400);
  });
});

describe("github export", () => {
  async function written(): Promise<{ token: string; id: string; agentId: string }> {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "write a story" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    await actions.saveArtefact({
      conversationId: id,
      documentId: docOf(id),
      title: "Flags for caseworkers",
      markdown: "# Problem\n\nFlags are hidden.",
      baseVersion: 0
    });
    return { token, id, agentId };
  }

  function report(token: string, agentId: string, body: unknown): Promise<Response> {
    return pod(githubRoute.PUT, token, `/api/agent/${agentId}/github`, { agentId }, "PUT", body);
  }

  async function currentExport(id: string): Promise<string> {
    return (await prisma.assistantDocument.findFirstOrThrow({ where: { conversationId: id }, select: { githubExportId: true } })).githubExportId!;
  }

  it("should ask the session in the chat, with the export in the message's frame, and show the issue once it reports the number", async () => {
    const { token, id, agentId } = await written();

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: " https://github.com/hmcts/cft-workspace " })).toEqual({
      ok: true
    });
    const exportId = await currentExport(id);
    const abort = new AbortController();
    const stream = frames(await pod(streamRoute.GET, token, `/api/agent/${agentId}/stream`, { agentId }, "GET", undefined, abort.signal));
    const sent = await stream.named("direct", 2);
    abort.abort();
    await stream.cancel();
    const request = JSON.parse(sent[1]!.data!);

    expect(request).toMatchObject({
      message: { body: 'Please create a GitHub issue for the document "Flags for caseworkers" in hmcts/cft-workspace.' },
      assistant: { conversation_id: id, github_export: { export_id: exportId, repo: "hmcts/cft-workspace", labels: ["cft-workspace"] } }
    });
    expect(request.assistant.jira_export).toBeUndefined();
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.github).toMatchObject({
      status: "pending",
      repo: "hmcts/cft-workspace",
      requestedAt: expect.any(String)
    });

    expect((await report(token, agentId, { export_id: exportId, number: 42 })).status).toBe(204);
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.github).toEqual({
      status: "done",
      repo: "hmcts/cft-workspace",
      number: 42,
      url: "https://github.com/hmcts/cft-workspace/issues/42",
      project: null,
      projectError: null
    });
    expect((await assistantFrame(prisma, agentId))?.github_export).toBeUndefined();
  });

  it("should carry the Project to the session, and show why the issue is not on it when adding it failed", async () => {
    const { token, id, agentId } = await written();
    const project = { owner: "hmcts", number: 12, title: "CFT roadmap" };

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace", project })).toEqual({ ok: true });
    const exportId = await currentExport(id);
    expect((await assistantFrame(prisma, agentId))?.github_export).toEqual({
      export_id: exportId,
      document_id: docOf(id),
      repo: "hmcts/cft-workspace",
      labels: ["cft-workspace"],
      project: { owner: "hmcts", number: 12 }
    });
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.github).toMatchObject({ status: "pending", project });

    expect((await report(token, agentId, { export_id: exportId, number: 42, project_error: "needs the project scope" })).status).toBe(204);
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.github).toMatchObject({
      status: "done",
      number: 42,
      project,
      projectError: "needs the project scope"
    });
  });

  it("should say the Project in the message the person sends, and refuse one that is not whole", async () => {
    const { id } = await written();

    expect(
      await actions.exportArtefactToGithub({
        conversationId: id,
        documentId: docOf(id),
        repo: "hmcts/cft-workspace",
        project: { owner: "hmcts", number: 0, title: "x" }
      })
    ).toEqual({ ok: false, error: "pick the GitHub Project from the search, or none" });
    await actions.exportArtefactToGithub({
      conversationId: id,
      documentId: docOf(id),
      repo: "hmcts/cft-workspace",
      project: { owner: "hmcts", number: 12, title: "CFT roadmap" }
    });

    const sent = await prisma.message.findFirstOrThrow({ where: { body: { startsWith: "Please create a GitHub issue" } }, select: { body: true } });
    expect(sent.body).toBe('Please create a GitHub issue for the document "Flags for caseworkers" in hmcts/cft-workspace, on the "CFT roadmap" Project.');
  });

  it("should refuse an issue for a document already in Jira, or on its way there", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" });

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({
      ok: false,
      error: "this document is already being exported"
    });
    const jiraExport = (await prisma.assistantDocument.findFirstOrThrow({ where: { conversationId: id }, select: { jiraExportId: true } })).jiraExportId!;
    await pod(jiraRoute.PUT, token, `/api/agent/${agentId}/jira`, { agentId }, "PUT", { export_id: jiraExport, key: "VIBE-9" });
    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({
      ok: false,
      error: "this document is already in Jira as VIBE-9"
    });
  });

  it("should refuse a Jira ticket for a document that is already a GitHub issue", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" });
    await report(token, agentId, { export_id: await currentExport(id), number: 5 });

    expect(await actions.exportArtefactToJira({ conversationId: id, documentId: docOf(id), project: "VIBE" })).toEqual({
      ok: false,
      error: "this document is already on GitHub as hmcts/cft-workspace#5"
    });
  });

  it("should export to a repository whose name starts with a dot", async () => {
    const { id } = await written();

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/.github" })).toEqual({ ok: true });
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.github).toMatchObject({ status: "pending", repo: "hmcts/.github" });
  });

  it("should refuse an export, claiming nothing, when the running pod's client is too old to carry it out", async () => {
    const { id } = await written();
    const assistantId = (await findConversation(prisma, ALICE.oid, id))!.virtualAgentId!;
    await prisma.virtualAgent.update({ where: { id: assistantId }, data: { status: "running", clientFeatures: ["lookups"] } });

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({
      ok: false,
      error: "your assistant needs an update to create GitHub issues; it gets one the next time it restarts"
    });
    expect(await currentExport(id)).toBeNull();

    await prisma.virtualAgent.update({ where: { id: assistantId }, data: { clientFeatures: ["lookups", "github-lookups"] } });
    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({ ok: true });
  });

  it("should refuse a second export while one is pending, and any once the document is an issue", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" });

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({
      ok: false,
      error: "this document is already being exported"
    });

    await report(token, agentId, { export_id: await currentExport(id), number: 42 });

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({
      ok: false,
      error: "this document is already on GitHub as hmcts/cft-workspace#42"
    });
  });

  it("should let the person try again under a new export id, and ignore the old one's late report, when the export failed", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/nope" });
    const first = await currentExport(id);
    await report(token, agentId, { export_id: first, error: "GitHub refused the issue: no such repository" });
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.github).toEqual({
      status: "failed",
      repo: "hmcts/nope",
      project: null,
      error: "GitHub refused the issue: no such repository"
    });

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({ ok: true });
    expect(await currentExport(id)).not.toBe(first);

    expect((await report(token, agentId, { export_id: first, number: 1 })).status).toBe(204);
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.github).toMatchObject({ status: "pending", repo: "hmcts/cft-workspace" });
  });

  it("should allow a new export once the session has not answered in time", async () => {
    const { id } = await written();
    await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" });
    await prisma.assistantDocument.updateMany({
      where: { conversationId: id },
      data: { githubRequestedAt: new Date(Date.now() - GITHUB_EXPORT_TIMEOUT_MS - 1000) }
    });

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({ ok: true });
  });

  it("should refuse an export of a document nobody has written, or to something that is not a repository", async () => {
    await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "hi" })) as { id: string }).id;

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({
      ok: false,
      error: "that document no longer exists"
    });
    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "cft-workspace" })).toEqual({
      ok: false,
      error: "name the GitHub repository as owner/name, such as hmcts/cft-workspace"
    });
  });

  it("should refuse an export from a chat that is a session on the person's own computer, and claim nothing", async () => {
    const id = await laptopChat();
    await actions.saveArtefact({ conversationId: id, documentId: docOf(id), title: "Notes", markdown: "# What I found", baseVersion: 0 });

    expect(await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" })).toEqual({
      ok: false,
      error: "this chat is a session on your own computer, which cannot export to GitHub; download the document and attach it yourself"
    });
    expect(await prisma.assistantDocument.findFirstOrThrow({ where: { conversationId: id }, select: { githubStatus: true, githubExportId: true } })).toEqual({
      githubStatus: null,
      githubExportId: null
    });
  });

  it("should refuse a report from an agent that is not a conversation's, and one that breaks the contract", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToGithub({ conversationId: id, documentId: docOf(id), repo: "hmcts/cft-workspace" });
    const exportId = await currentExport(id);
    const { agent_id: plain } = await jsonOf<{ agent_id: string }>(await register(token, "plain-session"));

    const githubRefused = await report(token, plain, { export_id: exportId, number: 1 });
    expect(githubRefused.status).toBe(404);
    expect(await jsonOf(githubRefused)).toEqual({ error: "that agent is not an assistant conversation's" });
    expect((await report(token, agentId, { export_id: exportId, number: 0 })).status).toBe(400);
    expect((await report(token, agentId, { export_id: exportId, number: "42" })).status).toBe(400);
    expect((await report(token, agentId, { export_id: exportId, number: 1, project_error: "x".repeat(301) })).status).toBe(400);
  });
});

describe("confluence export", () => {
  const PARENT = { id: "280959611", title: "Guides", space_id: "280952876", space_key: "CCD", space_name: "Core Case Data" };

  async function written(): Promise<{ token: string; id: string; agentId: string }> {
    const { token } = await startedAssistant();
    const id = ((await actions.startConversation({ product: "general", body: "write a guide" })) as { id: string }).id;
    const { agentId, sessionId } = await sessionOf(id);
    await register(token, sessionId, id);
    await actions.saveArtefact({
      conversationId: id,
      documentId: docOf(id),
      title: "Case flags guide",
      markdown: "# Case flags guide\n\nHow flags work.",
      baseVersion: 0
    });
    return { token, id, agentId };
  }

  function report(token: string, agentId: string, body: unknown): Promise<Response> {
    return pod(confluenceRoute.PUT, token, `/api/agent/${agentId}/confluence`, { agentId }, "PUT", body);
  }

  async function currentExport(id: string): Promise<string> {
    return (await prisma.assistantDocument.findFirstOrThrow({ where: { conversationId: id }, select: { confluenceExportId: true } })).confluenceExportId!;
  }

  it("should ask the session in the chat, with where to publish in the message's frame, and show the page once it reports its id", async () => {
    const { token, id, agentId } = await written();

    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT })).toEqual({ ok: true });
    const exportId = await currentExport(id);
    const abort = new AbortController();
    const stream = frames(await pod(streamRoute.GET, token, `/api/agent/${agentId}/stream`, { agentId }, "GET", undefined, abort.signal));
    const sent = await stream.named("direct", 2);
    abort.abort();
    await stream.cancel();

    expect(JSON.parse(sent[1]!.data!)).toMatchObject({
      message: { body: 'Please publish the document "Case flags guide" to Confluence, under "Guides" in Core Case Data.' },
      assistant: { conversation_id: id, confluence_export: { export_id: exportId, space_id: PARENT.space_id, parent_id: PARENT.id } }
    });
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.confluence).toMatchObject({
      status: "pending",
      parentTitle: "Guides",
      spaceName: "Core Case Data",
      requestedAt: expect.any(String)
    });

    expect((await report(token, agentId, { export_id: exportId, page_id: "300000001", title: "Case flags guide" })).status).toBe(204);
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.confluence).toEqual({
      status: "done",
      pageId: "300000001",
      pageTitle: "Case flags guide",
      url: "https://hmcts.atlassian.net/wiki/spaces/CCD/pages/300000001",
      parentTitle: "Guides",
      spaceName: "Core Case Data"
    });
    expect((await assistantFrame(prisma, agentId))?.confluence_export).toBeUndefined();
  });

  it("should refuse a second export while one is pending, and any once the document is in Confluence", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT });

    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT })).toEqual({
      ok: false,
      error: "this document is already being published"
    });
    await report(token, agentId, { export_id: await currentExport(id), page_id: "300000001" });

    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT })).toEqual({
      ok: false,
      error: "this document is already in Confluence"
    });
  });

  it("should let the person try again under a new export id, and ignore the old one's late report, once it failed or timed out", async () => {
    const { token, id, agentId } = await written();
    await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT });
    const first = await currentExport(id);
    await report(token, agentId, { export_id: first, error: "A page with this title already exists" });
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.confluence).toMatchObject({
      status: "failed",
      error: "A page with this title already exists"
    });

    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT })).toEqual({ ok: true });
    await prisma.assistantDocument.updateMany({
      where: { conversationId: id },
      data: { confluenceRequestedAt: new Date(Date.now() - CONFLUENCE_EXPORT_TIMEOUT_MS - 1000) }
    });
    expect((await assistantFrame(prisma, agentId))?.confluence_export).toBeUndefined();
    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT })).toEqual({ ok: true });

    await report(token, agentId, { export_id: first, page_id: "1" });
    expect((await assistantConversation(VIEWER, id))?.documents[0]?.confluence.status).toBe("pending");
  });

  // The same refusal and for the same reason as the Jira export's: the steps go out in `assistantFrame`, which no
  // conversation without a pod gets, so a claimed export could only ever time out.
  it("should refuse a publish from a chat that is a session on the person's own computer, and claim nothing", async () => {
    const id = await laptopChat();
    await actions.saveArtefact({ conversationId: id, documentId: docOf(id), title: "Notes", markdown: "# What I found", baseVersion: 0 });

    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT })).toEqual({
      ok: false,
      error: "this chat is a session on your own computer, which cannot publish to Confluence; download the document and publish it yourself"
    });

    expect(
      await prisma.assistantDocument.findFirstOrThrow({ where: { conversationId: id }, select: { confluenceStatus: true, confluenceExportId: true } })
    ).toEqual({
      confluenceStatus: null,
      confluenceExportId: null
    });
  });

  it("should refuse a parent page that is not one, and a report that breaks the contract or is not a conversation's", async () => {
    const { token, id, agentId } = await written();

    expect(await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: { ...PARENT, id: "../1" } })).toEqual({
      ok: false,
      error: "pick a Confluence page to put the document under"
    });
    await actions.exportArtefactToConfluence({ conversationId: id, documentId: docOf(id), parent: PARENT });
    const { agent_id: plain } = await jsonOf<{ agent_id: string }>(await register(token, "plain-session"));

    const confluenceRefused = await report(token, plain, { export_id: await currentExport(id), page_id: "1" });
    expect(confluenceRefused.status).toBe(404);
    expect(await jsonOf(confluenceRefused)).toEqual({ error: "that agent is not an assistant conversation's" });
    expect((await report(token, agentId, { export_id: await currentExport(id), page_id: "not-a-page" })).status).toBe(400);
  });
});

describe("atlassian lookups", () => {
  const PAGE = { id: "280959611", title: "Guides", space_id: "280952876", space_key: "CCD", space_name: "Core Case Data", ancestors: ["Core Case Data"] };

  /** The person's assistant running with its own session registered, as a pod whose supervisor answers lookups. */
  async function answeringAssistant(features: string[] = ["lookups"]): Promise<{ id: string; token: string }> {
    const { id, token } = await startedAssistant();
    await register(token, "pod-session", undefined, { clientFeatures: features });
    await prisma.virtualAgent.update({ where: { id }, data: { status: "running" } });
    return { id, token };
  }

  function ask(body: unknown, persona = "alice"): Promise<Response> {
    const request = new NextRequest("http://localhost:3000/api/ui/assistant/lookups", {
      method: "POST",
      headers: { cookie: `ah_dev_persona=${persona}`, "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    return lookupsRoute.POST(request);
  }

  function answer(id: string, token: string, lookupId: string, body: unknown): Promise<Response> {
    return pod(lookupAnswerRoute.PUT, token, `/api/virtual/${id}/lookups/${lookupId}`, { virtualAgentId: id, lookupId }, "PUT", body);
  }

  it("should send the pod the lookup on its sessions stream and answer the browser with what the pod found", async () => {
    const { id, token } = await answeringAssistant();
    const abort = new AbortController();
    const stream = frames(await pod(sessionsRoute.GET, token, `/api/virtual/${id}/sessions`, { virtualAgentId: id }, "GET", undefined, abort.signal));

    const asked = ask({ kind: "confluence_page", query: "  case  guides ", space: "CCD" });
    const [frame] = await stream.named("lookup", 1);
    const lookup = JSON.parse(frame!.data!);
    expect(lookup).toEqual({
      lookup_id: expect.any(String),
      kind: "confluence_page",
      query: "case guides",
      space: "CCD",
      owner: null,
      after: null,
      sign_in: false
    });
    expect((await answer(id, token, lookup.lookup_id, { results: [PAGE] })).status).toBe(204);
    const answered = await jsonOf<{ status: string; results: unknown[] }>(await asked);
    abort.abort();
    await stream.cancel();

    expect(answered).toEqual({ status: "done", results: [{ ...PAGE, url: "https://hmcts.atlassian.net/wiki/spaces/CCD/pages/280959611" }] });
  });

  it("should start a stopped assistant and say it is waking, without recording a lookup", async () => {
    const { id } = await answeringAssistant();
    await setDesired(prisma, ALICE.oid, id, "stopped");

    expect(await jsonOf(await ask({ kind: "jira_project", query: "vibe" }))).toEqual({ status: "waking" });
    expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id }, select: { desired: true } })).desired).toBe("running");
    expect(await prisma.assistantLookup.count()).toBe(0);
  });

  it("should try a failed assistant again and say it is waking, rather than waking for ever", async () => {
    const { id } = await answeringAssistant();
    await prisma.virtualAgent.update({ where: { id }, data: { status: "failed", statusDetail: "the pod ran out of memory" } });

    expect(await jsonOf(await ask({ kind: "jira_project", query: "vibe" }))).toEqual({ status: "waking" });
    expect(await prisma.virtualAgent.findUniqueOrThrow({ where: { id }, select: { status: true, statusDetail: true } })).toEqual({
      status: "requested",
      statusDetail: null
    });
    expect(await prisma.assistantLookup.count()).toBe(0);
  });

  it("should say the pod cannot answer when its client never claimed lookups", async () => {
    await answeringAssistant(["files"]);

    expect(await jsonOf(await ask({ kind: "jira_project", query: "vibe" }))).toEqual({ status: "unsupported" });
  });

  it("should send the lookup when the pod claims lookups on its status and no main session has registered", async () => {
    const { id, token } = await startedAssistant();
    const reported = await pod(statusRoute.POST, token, `/api/virtual/${id}/status`, { virtualAgentId: id }, "POST", {
      phase: "running",
      client_features: ["lookups"]
    });
    expect(reported.status).toBe(204);
    expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id }, select: { agentId: true } })).agentId).toBeNull();

    const asked = await askLookup(prisma, { viewerOid: ALICE.oid, kind: "jira_project", query: "vibe", space: null, signIn: false });

    expect(asked).toEqual({ lookupId: expect.any(String), virtualAgentId: id });
  });

  it("should read the pod's own claim over its main session's when the pod reported one", async () => {
    const { id, token } = await answeringAssistant(["lookups"]);
    await pod(statusRoute.POST, token, `/api/virtual/${id}/status`, { virtualAgentId: id }, "POST", { phase: "running", client_features: ["files"] });

    expect(await jsonOf(await ask({ kind: "jira_project", query: "vibe" }))).toEqual({ status: "unsupported" });
  });

  it("should say the assistant is waking when it runs with neither a claim of its own nor a main session", async () => {
    const { id } = await startedAssistant();
    await prisma.virtualAgent.update({ where: { id }, data: { status: "running" } });

    expect(await jsonOf(await ask({ kind: "jira_project", query: "vibe" }))).toEqual({ status: "waking" });
  });

  it("should say a pod that claims only lookups cannot read a Jira epic, and send the read to one that claims jira-lookups", async () => {
    await answeringAssistant(["lookups"]);

    expect(await askLookup(prisma, { viewerOid: ALICE.oid, kind: "jira_epic", query: "HDPI-1", space: null, signIn: false })).toEqual({
      answer: { status: "unsupported" }
    });
    expect(await prisma.assistantLookup.count()).toBe(0);
  });

  it("should send a further page of an epic with the token when the pod claims jira-epic-paging", async () => {
    await answeringAssistant(["lookups", "jira-lookups"]);
    const question = { viewerOid: ALICE.oid, kind: "jira_epic" as const, query: "HDPI-1", space: null, after: "2:Q3Vyc29y", signIn: false };

    expect(await askLookup(prisma, question)).toEqual({ answer: { status: "unsupported" } });
    expect(await prisma.assistantLookup.count()).toBe(0);

    await prisma.virtualAgent.updateMany({ data: { clientFeatures: ["lookups", "jira-lookups", "jira-epic-paging"] } });
    const asked = await askLookup(prisma, question);

    expect(asked).toEqual({ lookupId: expect.any(String), virtualAgentId: expect.any(String) });
    expect(await prisma.assistantLookup.findMany({ select: { kind: true, after: true } })).toEqual([{ kind: "jira_epic", after: "2:Q3Vyc29y" }]);
    const lookupId = (asked as { lookupId: string; virtualAgentId: string }).lookupId;
    expect(await pendingLookup(prisma, (asked as { virtualAgentId: string }).virtualAgentId, lookupId)).toMatchObject({
      kind: "jira_epic",
      after: "2:Q3Vyc29y"
    });
  });

  it("should record a read of a Jira issue for a pod that claims jira-lookups", async () => {
    const { id } = await answeringAssistant(["lookups", "jira-lookups"]);

    const asked = await askLookup(prisma, { viewerOid: ALICE.oid, kind: "jira_issue", query: "HDPI-2", space: null, signIn: false });

    expect(asked).toEqual({ lookupId: expect.any(String), virtualAgentId: id });
    expect(await prisma.assistantLookup.findMany({ select: { kind: true, query: true } })).toEqual([{ kind: "jira_issue", query: "HDPI-2" }]);
  });

  it("should refuse a read of a Jira epic from the browser's search route, which only searches", async () => {
    await answeringAssistant(["lookups", "jira-lookups"]);

    expect((await ask({ kind: "jira_epic", query: "HDPI-1" })).status).toBe(400);
    expect(await prisma.assistantLookup.count()).toBe(0);
  });

  it("should answer a query too short to search, or a bad request, without asking the pod", async () => {
    await answeringAssistant();

    expect(await jsonOf(await ask({ kind: "jira_project", query: "v" }))).toEqual({ status: "done", results: [] });
    expect((await ask({ kind: "people", query: "vibe" })).status).toBe(400);
    expect((await ask({ kind: "confluence_page", query: "vibe", space: "CCD OR 1=1" })).status).toBe(400);
    expect(await prisma.assistantLookup.count()).toBe(0);
  });

  it("should send a Project search with the repository owner to a pod that claims github-lookups", async () => {
    const { id, token } = await answeringAssistant(["lookups", "github-lookups"]);
    const abort = new AbortController();
    const stream = frames(await pod(sessionsRoute.GET, token, `/api/virtual/${id}/sessions`, { virtualAgentId: id }, "GET", undefined, abort.signal));

    const asked = ask({ kind: "github_project", query: "roadmap", owner: "hmcts" });
    const [frame] = await stream.named("lookup", 1);
    const lookup = JSON.parse(frame!.data!);
    expect(lookup).toEqual({
      lookup_id: expect.any(String),
      kind: "github_project",
      query: "roadmap",
      space: null,
      owner: "hmcts",
      after: null,
      sign_in: false
    });
    const project = { owner: "hmcts", number: 12, title: "CFT roadmap" };
    expect((await answer(id, token, lookup.lookup_id, { results: [project] })).status).toBe(204);
    const answered = await jsonOf(await asked);
    abort.abort();
    await stream.cancel();

    expect(answered).toEqual({ status: "done", results: [project] });
  });

  // gh signs in as the pod boots, so a GitHub sign-in is the boot's: the saved token goes and the assistant restarts
  // to relay a code, and no lookup is sent to the pod that is about to go.
  it("should delete the saved GitHub token and restart the assistant when a GitHub search asks for a sign-in", async () => {
    const { id } = await answeringAssistant(["lookups", "github-lookups"]);
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      throw new Error(backend.reason);
    }
    await putCredential(prisma, backend.store, { actorOid: ALICE.oid, ownerOid: ALICE.oid, kind: "github", value: `ghp_${"A1b2".repeat(9)}`, via: "web" });
    const before = await prisma.virtualAgent.findUniqueOrThrow({ where: { id }, select: { generation: true } });

    const answered = await jsonOf(await ask({ kind: "github_project", query: "roadmap", sign_in: true }));

    expect(answered).toEqual({ status: "signing_in" });
    expect(await prisma.credential.count({ where: { ownerOid: ALICE.oid, kind: "github" } })).toBe(0);
    expect(await prisma.virtualAgent.findUniqueOrThrow({ where: { id }, select: { status: true } })).toEqual({ status: "provisioning" });
    expect((await prisma.virtualAgent.findUniqueOrThrow({ where: { id }, select: { generation: true } })).generation).toBeGreaterThanOrEqual(before.generation);
    expect(await prisma.assistantLookup.count()).toBe(0);
  });

  it("should refuse a GitHub sign-in for someone with no assistant", async () => {
    await insertUser(ALICE);

    expect((await ask({ kind: "github_repo", query: "ccd", sign_in: true })).status).toBe(404);
  });

  it("should answer a repository search with links the hub builds, and refuse repositories that are not", async () => {
    const { id, token } = await answeringAssistant(["lookups", "github-lookups"]);
    const abort = new AbortController();
    const stream = frames(await pod(sessionsRoute.GET, token, `/api/virtual/${id}/sessions`, { virtualAgentId: id }, "GET", undefined, abort.signal));

    const asked = ask({ kind: "github_repo", query: "cft workspace" });
    const [frame] = await stream.named("lookup", 1);
    const lookup = JSON.parse(frame!.data!);
    expect((await answer(id, token, lookup.lookup_id, { results: [{ full_name: "not a repo", description: null }] })).status).toBe(400);
    expect((await answer(id, token, lookup.lookup_id, { results: [{ full_name: "hmcts/cft-workspace", description: null }] })).status).toBe(204);
    const answered = await jsonOf(await asked);
    abort.abort();
    await stream.cancel();

    expect(answered).toEqual({
      status: "done",
      results: [{ full_name: "hmcts/cft-workspace", description: null, url: "https://github.com/hmcts/cft-workspace" }]
    });
  });

  it("should say the pod cannot search GitHub when its client claims lookups but not github-lookups", async () => {
    await answeringAssistant(["lookups"]);

    expect(await jsonOf(await ask({ kind: "github_repo", query: "cft" }))).toEqual({ status: "unsupported" });
    expect(await prisma.assistantLookup.count()).toBe(0);
  });

  it("should refuse a Project search with no repository owner, without asking the pod", async () => {
    await answeringAssistant(["lookups", "github-lookups"]);

    expect((await ask({ kind: "github_project", query: "roadmap" })).status).toBe(400);
    expect((await ask({ kind: "github_project", query: "roadmap", owner: "hmcts --jq ." })).status).toBe(400);
    expect(await prisma.assistantLookup.count()).toBe(0);
  });

  it("should answer a sign-in at once, and tell the pod to sign in first", async () => {
    const { id, token } = await answeringAssistant();
    const abort = new AbortController();
    const stream = frames(await pod(sessionsRoute.GET, token, `/api/virtual/${id}/sessions`, { virtualAgentId: id }, "GET", undefined, abort.signal));

    const response = ask({ kind: "jira_project", query: "vibe", sign_in: true });
    const [frame] = await stream.named("lookup", 1);
    abort.abort();
    await stream.cancel();

    expect(await jsonOf(await response)).toEqual({ status: "signing_in" });
    expect(JSON.parse(frame!.data!)).toMatchObject({ kind: "jira_project", sign_in: true });
  });

  it("should keep only its own pod's first answer, of the lookup's own kind", async () => {
    const { id, token } = await answeringAssistant();
    const asked = await askLookup(prisma, { viewerOid: ALICE.oid, kind: "jira_project", query: "vibe", space: null, signIn: false });
    const lookupId = "lookupId" in asked ? asked.lookupId : "";

    expect((await answer(id, token, lookupId, { results: [PAGE] })).status).toBe(400);
    expect((await answer(id, token, lookupId, { error: "signed_out" })).status).toBe(204);
    expect((await answer(id, token, lookupId, { results: [{ key: "VIBE", name: "Vibe" }] })).status).toBe(204);
    expect(await prisma.assistantLookup.findUniqueOrThrow({ where: { id: lookupId }, select: { status: true, error: true, results: true } })).toEqual({
      status: "failed",
      error: "signed_out",
      results: null
    });
  });

  it("should refuse a person their own lookups past the rate limit, and sweep old ones as it records new ones", async () => {
    const { id } = await answeringAssistant();
    const old = new Date(Date.now() - LOOKUP_RETENTION_MS - 1000);
    await prisma.assistantLookup.create({ data: { virtualAgentId: id, kind: "jira_project", query: "old", createdAt: old } });
    await prisma.assistantLookup.createMany({
      data: Array.from({ length: LOOKUP_RATE_LIMIT - 1 }, () => ({ virtualAgentId: id, kind: "jira_project", query: "recent" }))
    });

    await askLookup(prisma, { viewerOid: ALICE.oid, kind: "jira_project", query: "one more", space: null, signIn: false });
    expect(await prisma.assistantLookup.count({ where: { query: "old" } })).toBe(0);

    await expect(askLookup(prisma, { viewerOid: ALICE.oid, kind: "jira_project", query: "too many", space: null, signIn: false })).rejects.toMatchObject({
      status: 429
    });
  });

  it("should search only the asker's own assistant, and refuse someone with none", async () => {
    await answeringAssistant();
    await insertUser(BOB);

    expect((await ask({ kind: "jira_project", query: "vibe" }, "bob")).status).toBe(404);
  });
});

describe("export defaults", () => {
  const PAGE = { id: "100", title: "Team space", space_id: "200", space_key: "CCD", space_name: "Core Case Data", ancestors: ["Core Case Data"] };

  it("should keep each person's own defaults, either of which may be none", async () => {
    await insertUser(ALICE);
    await insertUser(BOB);
    const alice = { actorOid: ALICE.oid, ownerOid: ALICE.oid };

    expect(await readExportDefaults(prisma, alice)).toEqual({ ticketTool: "jira", jira: null, github: null, githubProject: null, confluence: null });
    await saveExportDefaults(prisma, alice, { jira: { key: "CCD", name: "Core Case Data" }, confluence: PAGE });
    expect(await readExportDefaults(prisma, alice)).toEqual({
      ticketTool: "jira",
      jira: { key: "CCD", name: "Core Case Data" },
      github: null,
      githubProject: null,
      confluence: PAGE
    });
    await saveExportDefaults(prisma, alice, { jira: null, confluence: PAGE });

    expect((await readExportDefaults(prisma, alice)).jira).toBeNull();
    expect(await readExportDefaults(prisma, { actorOid: BOB.oid, ownerOid: BOB.oid })).toEqual({
      ticketTool: "jira",
      jira: null,
      github: null,
      githubProject: null,
      confluence: null
    });
    await expect(readExportDefaults(prisma, { actorOid: BOB.oid, ownerOid: ALICE.oid })).rejects.toMatchObject({ status: 403 });
  });

  it("should refuse a project or a page that is not one", async () => {
    await insertUser(ALICE);
    const alice = { actorOid: ALICE.oid, ownerOid: ALICE.oid };

    await expect(saveExportDefaults(prisma, alice, { jira: { key: "ccd", name: "x" }, confluence: null })).rejects.toMatchObject({ status: 400 });
    await expect(saveExportDefaults(prisma, alice, { jira: null, confluence: { ...PAGE, space_id: "x" } })).rejects.toMatchObject({ status: 400 });
  });

  it("should keep GitHub as the person's ticket tool, with its repository and Project, beside their Jira project", async () => {
    await insertUser(ALICE);
    const alice = { actorOid: ALICE.oid, ownerOid: ALICE.oid };
    const githubProject = { owner: "hmcts", number: 12, title: "CFT roadmap" };

    await saveExportDefaults(prisma, alice, {
      ticketTool: "github",
      jira: { key: "CCD", name: "Core Case Data" },
      github: "https://github.com/hmcts/cft-workspace",
      githubProject,
      confluence: null
    });

    expect(await readExportDefaults(prisma, alice)).toEqual({
      ticketTool: "github",
      jira: { key: "CCD", name: "Core Case Data" },
      github: "hmcts/cft-workspace",
      githubProject,
      confluence: null
    });
    // A caller that sends no ticket tool is one that knows nothing of GitHub, so it puts the person back on Jira.
    await saveExportDefaults(prisma, alice, { jira: null, confluence: null });
    expect(await readExportDefaults(prisma, alice)).toEqual({ ticketTool: "jira", jira: null, github: null, githubProject: null, confluence: null });
  });

  it("should refuse a ticket tool or a repository that is not one", async () => {
    await insertUser(ALICE);
    const alice = { actorOid: ALICE.oid, ownerOid: ALICE.oid };

    await saveExportDefaults(prisma, alice, { ticketTool: "github", jira: null, github: "hmcts/.github", confluence: null });
    expect((await readExportDefaults(prisma, alice)).github).toBe("hmcts/.github");
    await expect(saveExportDefaults(prisma, alice, { ticketTool: "trello", jira: null, confluence: null })).rejects.toMatchObject({ status: 400 });
    await expect(
      saveExportDefaults(prisma, alice, {
        ticketTool: "github",
        jira: null,
        github: "hmcts/x",
        githubProject: { owner: "hmcts", number: 0, title: "x" },
        confluence: null
      })
    ).rejects.toMatchObject({ status: 400 });
    await expect(saveExportDefaults(prisma, alice, { ticketTool: "github", jira: null, github: "cft-workspace", confluence: null })).rejects.toMatchObject({
      status: 400
    });
  });
});
