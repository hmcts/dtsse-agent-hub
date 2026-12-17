import "server-only";
import { notFound } from "next/navigation";
import {
  actionLogOwner,
  type ConversationAccess,
  canConnectMicrosoft,
  canManageVirtualAgent,
  canOwnerReadCredential,
  canReadDeck,
  canReadDocmosis,
  canReadMessage,
  canReadNotify,
  canReadVideo,
  canViewActionsOf,
  canViewOthersActions,
  isOwner
} from "../access/rules.ts";
import { type ActionPage, type ActionQuery, listActions, readActionInput } from "../actions/store.ts";
import type { Skill } from "../agents/skills.ts";
import { isUuid } from "../agents/store.ts";
import { UUID_RE } from "../assistant/artefact-store.ts";
import { ensureAssistantWithClaims, findAssistant } from "../assistant/assistant-store.ts";
import { offersBriefing } from "../assistant/briefing.ts";
import { conversationAgent, findConversation } from "../assistant/conversation-store.ts";
import { isSha256 } from "../assistant/deck.ts";
import { type DeckVersionEntry, type DeckVersionView, listDeckVersions, readDeckVersion, readVersionPptx } from "../assistant/deck-history-store.ts";
import { type DeckAsset, type DeckView, deckView, holdsDeckAsset, readDeckAsset } from "../assistant/deck-store.ts";
import { docmosisView, listDocmosisVersions, readDocmosisPdf } from "../assistant/docmosis-store.ts";
import { readExportDefaults } from "../assistant/export-default-store.ts";
import type { ExportDefaults } from "../assistant/export-defaults.ts";
import { findFolder, listFolders } from "../assistant/folder-store.ts";
import { conversationsForkableBy, conversationsOfferedBy, forkChoice, forkRecipients } from "../assistant/fork-store.ts";
import type { SidebarGroup } from "../assistant/grouping.ts";
import { type AssistantMemory, assistantMemory } from "../assistant/memory.ts";
import { type AssistantModelChoice, assistantModelChoice } from "../assistant/model-store.ts";
import { listNotifyVersions, notifyView } from "../assistant/notify-store.ts";
import { type ChatGate, chatCredentials, chatGate } from "../assistant/onboarding.ts";
import { readAssistantSchedule } from "../assistant/schedule-store.ts";
import { MAX_SCHEDULED_PROMPTS, type ScheduledPromptView, scheduledViews } from "../assistant/scheduled.ts";
import { listScheduledPrompts, markScheduledRunOpened } from "../assistant/scheduled-store.ts";
import {
  accessToConversation,
  conversationRef,
  conversationsSharedBy,
  conversationsSharedWith,
  type SharedChatLink,
  type SharePerson,
  sharedWithSince,
  shareRecipients
} from "../assistant/shares.ts";
import { type SharedConversationView, sharedConversation } from "../assistant/sharing.ts";
import { listTemplates } from "../assistant/template-store.ts";
import type { SavedTemplate } from "../assistant/templates.ts";
import { type UploadsOnDisk, uploadsOnDisk } from "../assistant/upload-disk.ts";
import { VIDEO_READ_TTL_MS, videoPath } from "../assistant/video.ts";
import { videoBlobs } from "../assistant/video-blob.ts";
import { readyCaptions, readyVideo, type VideoView, videoIntact } from "../assistant/video-store.ts";
import {
  type AssistantSummary,
  assistantSummary,
  type ConversationView,
  conversationView,
  type FolderView,
  folderView,
  podSkills,
  type SidebarFolderView,
  type SidebarItem,
  sidebarFolders,
  sidebarGroups,
  type UnsentChat,
  unsentChat
} from "../assistant/views.ts";
import { hasWelshPlugin } from "../assistant/welsh.ts";
import { type BulkScanEditorView, bulkScanEditorView } from "../bulk-scan/editor-view.ts";
import { podConversationId } from "../bulk-scan/pod-conversation.ts";
import { listSpecs, readSpec, type SpecSummary } from "../bulk-scan/spec-store.ts";
import { findChannel, listChannels } from "../channels/store.ts";
import { credentialBackend } from "../credentials/backend.ts";
import { DEFAULT_CLAUDE_MD } from "../credentials/claude-md.ts";
import { type GitIdentity, readGitIdentity } from "../credentials/git-identity.ts";
import type { CredentialKind } from "../credentials/names.ts";
import { type CredentialStatus, credentialStatus, ownerRefusal, readCredential } from "../credentials/store.ts";
import { mentionsBadge } from "../feedback/mention-store.ts";
import { feedbackEnabled } from "../feedback/settings.ts";
import { type LoadedThreadMessage, loadReplies, loadThreadMessage, type ThreadMessage } from "../messages/direct-thread.ts";
import { channelFeed, type Match, type PostScope, recentPosts } from "../messages/feed.ts";
import { FEED_PAGE_SIZE, type FeedPageView, toPage } from "../messages/pagination.ts";
import { parseMessageRef } from "../messages/permalink.ts";
import { prisma } from "../store/prisma.ts";
import { hiddenTopicPrefix } from "../topics/slug.ts";
import { listTopics, mostActiveTopics } from "../topics/store.ts";
import type { Identity } from "../users/identity.ts";
import type { ModelRoute, Viewer } from "../viewer/identity.ts";
import { availablePlugins, PluginConfigurationError, type PluginOffer, type PluginOption } from "../virtual-agents/plugins.ts";
import { autoStartTimes, idleOffers, idleSelected, NO_AUTO_START } from "../virtual-agents/schedule.ts";
import { eveningStop, idleMinutes, virtualAgentsEnabled } from "../virtual-agents/settings.ts";
import { liveModelRoutes, type VirtualAgentRow } from "../virtual-agents/store.ts";
import { claudeTokenUsable, neededCredentials, type PortLink, portLinks } from "../virtual-agents/views.ts";
import { type AgentAddress, NO_AGENT } from "./home.ts";

/**
 * The reads the pages make, in one place. `server-only` so a client component importing it fails the build rather
 * than trying to reach Postgres from a browser. Every read that depends on who is looking takes the viewer, and
 * applies `src/access/` through the stores it calls.
 */

const SIDEBAR_TOPICS = 12;

export async function sidebarData(viewer: Identity) {
  const [channels, topics] = await Promise.all([listChannels(prisma, viewer.oid), mostActiveTopics(prisma, SIDEBAR_TOPICS, hiddenTopicPrefix(""))]);
  return { channels, topics };
}

export async function feedPage(topics: PostScope, match: Match): Promise<FeedPageView> {
  const limit = FEED_PAGE_SIZE + 1;
  return toPage(topics === "everything" ? await recentPosts(prisma, { limit }) : await channelFeed(prisma, { topics, match, limit }));
}

/** Home watches the topics of the viewer's own channels, or every post when they have none. */
export async function overview(viewer: Identity) {
  const channels = await listChannels(prisma, viewer.oid);
  const topics = [...new Set(channels.mine.flatMap((channel) => channel.topics))];
  const watched: PostScope = topics.length > 0 ? topics : "everything";
  return { topics, watched, activity: await feedPage(watched, "any") };
}

export async function channel(viewer: Identity, id: string) {
  return await findChannel(prisma, viewer.oid, id);
}

export async function topics(prefix: string) {
  return await listTopics(prisma, prefix, 200, hiddenTopicPrefix(prefix));
}

/**
 * A page of the agent action log for `viewer`. `person` is what the request asked for and is never trusted:
 * `actionLogOwner` pins anyone without the `ActionLog.Reader` role to their own actions.
 */
export async function actions(viewer: Viewer, filters: Omit<ActionQuery, "userOid"> & { person?: string }): Promise<ActionPage> {
  const { person, ...query } = filters;
  return await listActions(prisma, { ...query, userOid: actionLogOwner(viewer, person) });
}

/** One action's input, or `undefined` when there is no such action or the viewer may not read its owner's, which look the same. */
export async function actionInput(viewer: Viewer, id: string): Promise<{ input: unknown } | undefined> {
  const action = await readActionInput(prisma, id);
  return action !== undefined && canViewActionsOf(viewer, action.userOid) ? { input: action.input } : undefined;
}

/** Who the action log's person picker shows as chosen, for a reader who named `oid`; nobody for anyone else. */
export async function actionLogPerson(viewer: Viewer, oid: string): Promise<{ oid: string; name: string } | undefined> {
  if (!canViewOthersActions(viewer) || oid === "") {
    return undefined;
  }
  const person = await prisma.user.findUnique({ where: { oid }, select: { oid: true, name: true } });
  return person ?? undefined;
}

export type CredentialSettings = { modelRoute: ModelRoute; claudeTokenUsable: boolean } & (
  | { available: true; statuses: CredentialStatus[] }
  | { available: false; reason: string }
);

/**
 * What the viewer has stored, as metadata: nothing here carries a credential's value. Their CLAUDE.md and git identity
 * are not among them; `claudeMdSettings` and `gitIdentitySettings` read those for their own forms.
 *
 * `modelRoute` is the viewer's own, which is what a new agent of theirs would be created on; `claudeTokenUsable`
 * answers the one question that route is not enough for, because it is the agents' routes that decide whether a
 * Claude token is any use.
 */
export async function credentialSettings(viewer: Viewer): Promise<CredentialSettings> {
  const route = { modelRoute: viewer.modelRoute, claudeTokenUsable: claudeTokenUsable(viewer.modelRoute, await liveModelRoutes(prisma, viewer.oid)) };
  const backend = credentialBackend(prisma);
  if (!backend.available) {
    return { ...route, available: false, reason: backend.reason };
  }
  const refusal = ownerRefusal(backend.store, viewer.oid);
  if (refusal !== undefined) {
    return { ...route, available: false, reason: refusal.message };
  }
  const statuses = await credentialStatus(prisma, viewer.oid);
  return {
    ...route,
    available: true,
    statuses: statuses.filter((status) => status.kind !== "claude_md" && status.kind !== "git_identity")
  };
}

export type ClaudeMdSettings = { available: true; stored: boolean; text: string; updatedAt: string | null } | { available: false; reason: string };

/** The viewer's own CLAUDE.md for editing, which `canOwnerReadCredential` lets them read back, or the default. */
export async function claudeMdSettings(viewer: Identity): Promise<ClaudeMdSettings> {
  const backend = credentialBackend(prisma);
  if (!backend.available) {
    return { available: false, reason: backend.reason };
  }
  const refusal = ownerRefusal(backend.store, viewer.oid);
  if (refusal !== undefined || !canOwnerReadCredential("claude_md")) {
    return { available: false, reason: refusal?.message ?? "your CLAUDE.md cannot be shown" };
  }
  const [stored, status] = await Promise.all([
    readCredential(prisma, backend.store, viewer.oid, "claude_md"),
    prisma.credential.findUnique({ where: { ownerOid_kind: { ownerOid: viewer.oid, kind: "claude_md" } }, select: { updatedAt: true } })
  ]);
  return {
    available: true,
    stored: stored !== undefined,
    text: stored ?? DEFAULT_CLAUDE_MD,
    updatedAt: stored === undefined ? null : (status?.updatedAt.toISOString() ?? null)
  };
}

export type GitIdentitySettings = { available: true; stored: boolean; identity: GitIdentity } | { available: false; reason: string };

/** The viewer's own git identity override for editing, which `canOwnerReadCredential` lets them read back. */
export async function gitIdentitySettings(viewer: Identity): Promise<GitIdentitySettings> {
  const backend = credentialBackend(prisma);
  if (!backend.available) {
    return { available: false, reason: backend.reason };
  }
  const refusal = ownerRefusal(backend.store, viewer.oid);
  if (refusal !== undefined || !canOwnerReadCredential("git_identity")) {
    return { available: false, reason: refusal?.message ?? "your git identity cannot be shown" };
  }
  const stored = await readCredential(prisma, backend.store, viewer.oid, "git_identity");
  return { available: true, stored: stored !== undefined, identity: readGitIdentity(stored) };
}

/** What the Start and stop section shows: the selected value of each control, and the idle periods on offer. */
export interface ScheduleSettings {
  autoStart: string;
  idleAfter: string;
  idleOffers: { value: string; label: string }[];
  /** The times the deployment's evening stop leaves room to start at. */
  autoStartTimes: string[];
}

/** The viewer's own schedule for their virtual agents, with the deployment's idle period standing in for one they have not set. */
export async function scheduleSettings(viewer: Identity): Promise<ScheduleSettings> {
  const stored = await readAssistantSchedule(prisma, viewer.oid);
  const fallback = idleMinutes();
  return {
    autoStart: stored.autoStartTime ?? NO_AUTO_START,
    idleAfter: idleSelected(stored.idleAfter, fallback),
    idleOffers: idleOffers(fallback),
    autoStartTimes: autoStartTimes(eveningStop())
  };
}

export interface ScheduledPageView {
  prompts: ScheduledPromptView[];
  /** The times a prompt can run at, for the deployment's evening stop. */
  times: string[];
  folders: { id: string; name: string }[];
  /** Whether the person may add another. */
  room: boolean;
  /** The pod's skills (`podSkills`), which the prompt box offers on "/" as the new-chat screen's does. */
  skills: Skill[];
}

/** The viewer's scheduled prompts and what the form offers, for the Scheduled page. */
export async function scheduledPage(viewer: Identity, now: Date = new Date()): Promise<ScheduledPageView> {
  const stop = eveningStop();
  const assistant = await findAssistant(prisma, viewer.oid);
  const [rows, folders, skills] = await Promise.all([
    listScheduledPrompts(prisma, viewer.oid),
    listFolders(prisma, viewer.oid),
    assistant === undefined ? [] : podSkills(prisma, assistant)
  ]);
  return {
    prompts: scheduledViews(rows, now, stop),
    times: autoStartTimes(stop),
    folders: folders.map((folder) => ({ id: folder.id, name: folder.name })),
    room: rows.length < MAX_SCHEDULED_PROMPTS,
    skills
  };
}

export interface MessagePageView {
  message: ThreadMessage;
  /** The message this one replies to, or `null` when it is not a reply or the viewer may not read the parent. */
  parent: ThreadMessage | null;
  replies: ThreadMessage[];
}

/**
 * A message with its parent and its direct replies, keeping only what `canReadMessage` lets the viewer read, or
 * `undefined` for the not-found the page answers when the id is malformed, missing or not the viewer's to read.
 */
export async function messagePage(viewer: Identity, rawId: string): Promise<MessagePageView | undefined> {
  const id = parseMessageRef(rawId);
  if (id === null) {
    return undefined;
  }
  const loaded = await loadThreadMessage(prisma, id);
  if (loaded === undefined || !canReadMessage(viewer.oid, loaded.ref)) {
    return undefined;
  }
  const inReplyTo = loaded.message.in_reply_to;
  const [parent, replies] = await Promise.all([inReplyTo === null ? undefined : loadThreadMessage(prisma, BigInt(inReplyTo)), loadReplies(prisma, id)]);
  const readable = (entry: LoadedThreadMessage | undefined): entry is LoadedThreadMessage => entry !== undefined && canReadMessage(viewer.oid, entry.ref);
  return {
    message: loaded.message,
    parent: readable(parent) ? parent.message : null,
    replies: replies.filter((reply) => readable(reply)).map((reply) => reply.message)
  };
}

/**
 * What `/hub/agents/{id}` names for the viewer, for `retiredAgentPath` to send them on from. Only their own agents and
 * virtual agents are told apart from nothing, as `isOwner` decides.
 */
export async function agentAddress(viewer: Identity, id: string): Promise<AgentAddress> {
  if (!isUuid(id)) {
    return NO_AGENT;
  }
  const [virtualAgent, agent] = await Promise.all([
    prisma.virtualAgent.findUnique({ where: { id }, select: { id: true, ownerOid: true } }),
    prisma.agent.findUnique({ where: { id }, select: { id: true, ownerOid: true, virtualAgentId: true, assistantConversationId: true } })
  ]);
  if (virtualAgent !== null && isOwner(viewer.oid, virtualAgent)) {
    return await virtualAddress(viewer, virtualAgent.id);
  }
  if (agent === null || !isOwner(viewer.oid, agent)) {
    return NO_AGENT;
  }
  if (agent.assistantConversationId !== null) {
    return { kind: "chat", conversationId: agent.assistantConversationId };
  }
  return agent.virtualAgentId === null ? NO_AGENT : await virtualAddress(viewer, agent.virtualAgentId);
}

/**
 * A virtual agent of the viewer's, and whether it is the one their Assistant runs on: only that one is what the
 * Assistant's settings show and restart, so only its address may be sent there.
 */
async function virtualAddress(viewer: Identity, virtualAgentId: string): Promise<AgentAddress> {
  return { kind: "virtual", assistant: (await findAssistant(prisma, viewer.oid))?.id === virtualAgentId };
}

export interface AssistantHome {
  assistant: AssistantSummary;
  credentials: CredentialSettings;
  conversations: { label: SidebarGroup; items: SidebarItem[] }[];
  /** The viewer's folders, by name, with their chats, which the sidebar lists and every chat's options menu moves a chat into. */
  folders: SidebarFolderView[];
  /**
   * The workspace plugins this hub offers, and the ones the viewer's assistant loads; `null` when the configuration
   * cannot be read, which is not the same as its offering nothing.
   */
  plugins: { available: PluginOption[]; checked: string[] } | null;
  /** Its assistant has the Welsh plugin ticked, so the sidebar offers the Welsh page; read from the row, not the offer. */
  welsh: boolean;
  /**
   * The sidebar offers the morning briefing when the viewer may connect Microsoft 365 on their own route
   * (`canConnectMicrosoft`) and `offersBriefing` holds: the `microsoft` credential is stored and the pod's client
   * claims `morning-briefing` (`podSupports`). A connection Microsoft then refuses is the briefing's to report, in its
   * own section.
   */
  briefing: boolean;
  /** The pod's skills (`podSkills`), which the new chat offers on "/" before it has a session of its own to ask. */
  skills: Skill[];
  /** Whether the page may render the chat, or only the getting-ready screen; see `chatGate`. */
  chat: ChatGate;
  /** How many feedback comments have named the viewer that they have not seen; null, hiding Mentions, while they have none or prototype feedback is off. */
  mentions: number | null;
}

function storedKinds(credentials: CredentialSettings): Set<CredentialKind> {
  return new Set(credentials.available ? credentials.statuses.filter((status) => status.stored).map((status) => status.kind) : []);
}

function chatGateOf(toChat: readonly CredentialKind[], credentials: CredentialSettings, stored = storedKinds(credentials)): ChatGate {
  return chatGate(toChat, stored, credentials.available ? null : credentials.reason);
}

/**
 * `VIRTUAL_AGENT_PLUGINS` as a plugin form can use it: its options, or the reason it is unreadable. The one catch a
 * malformed configuration gets, which every surface that offers plugins reads through, so none of them can let it
 * throw out through a page.
 *
 * The Assistant, the one surface that offers plugins, says nothing about an unreadable configuration and hides the
 * section, because it is someone's whole chat surface and a configuration they can neither see nor fix must not put a
 * hub error in front of their chats.
 *
 * Nor may it answer an unreadable configuration with an empty offer. "The hub offers none" is a state a person can
 * trust and act on; "the configuration cannot be read" is not, and silently merging the two would show every plugin
 * an agent already loads as one the hub no longer offers.
 */
export function pluginOffer(): PluginOffer {
  try {
    return { ok: true, available: availablePlugins() };
  } catch (error) {
    if (error instanceof PluginConfigurationError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

function pluginSettings(assistant: { plugins: string[] }): AssistantHome["plugins"] {
  const offer = pluginOffer();
  return offer.ok ? { available: [...offer.available], checked: assistant.plugins } : null;
}

/**
 * Opening the Assistant: the viewer's assistant, created on their first visit and otherwise as it is, stopped or not,
 * since reading a page starts nothing; what it still needs from them; and their conversations.
 *
 * Not found while virtual agents are off. The layout says so too, but Next renders it alongside the page, so without
 * this check the page's read would still create the agent the layout is turning away.
 */
export async function openAssistant(viewer: Viewer): Promise<AssistantHome> {
  if (!virtualAgentsEnabled()) {
    notFound();
  }
  const { assistant, claims } = await ensureAssistantWithClaims(prisma, viewer);
  const [credentials, conversations, folders, skills, mentions] = await Promise.all([
    credentialSettings(viewer),
    sidebarGroups(prisma, viewer.oid),
    sidebarFolders(prisma, viewer.oid),
    podSkills(prisma, assistant),
    feedbackEnabled() ? mentionsBadge(prisma, viewer.oid) : null
  ]);
  const stored = storedKinds(credentials);
  const summary = await assistantSummary(prisma, assistant, stored);
  return {
    assistant: summary,
    credentials,
    conversations,
    folders,
    plugins: pluginSettings(assistant),
    welsh: hasWelshPlugin(assistant),
    briefing: canConnectMicrosoft(viewer.modelRoute) && offersBriefing(stored, claims),
    skills,
    chat: chatGateOf(summary.toChat, credentials, stored),
    mentions
  };
}

/**
 * Whether the viewer may chat yet, for the server actions that start, open, warm or send to a conversation: the same
 * `chatGate` the pages render from, read again here because a page loaded before a credential was deleted, or a
 * request made without the page at all, must not get past what the page would have stopped.
 *
 * Read without `ensureAssistant`, since an action has no business creating an assistant. Someone with none yet is
 * judged on their own route, which is the route the one `openAssistant` makes them would be on.
 */
export async function assistantChatGate(viewer: Viewer): Promise<ChatGate> {
  const [assistant, credentials] = await Promise.all([findAssistant(prisma, viewer.oid), credentialSettings(viewer)]);
  const route = assistant?.modelRoute ?? viewer.modelRoute;
  return chatGateOf(chatCredentials(neededCredentials(route), route), credentials);
}

/**
 * The new chat the viewer already opened for a file and never sent, for `/assistant` to hand back to that screen.
 * Its own read rather than part of `openAssistant`, because every other page that renders the sidebar has no use for
 * it and should not pay for the query.
 */
export async function unsentNewChat(viewer: Viewer, folderId: string | null = null): Promise<UnsentChat | undefined> {
  return await unsentChat(prisma, viewer.oid, folderId);
}

/** What one of the viewer's folders is called, for its page's title; `undefined` for one that is not theirs. */
export async function assistantFolderName(viewer: Viewer, folderId: string): Promise<string | undefined> {
  return (await findFolder(prisma, viewer.oid, folderId))?.name;
}

/** One of the viewer's folders and its chats, for its page; `undefined` for one that is not theirs. */
export async function assistantFolder(viewer: Viewer, folderId: string): Promise<FolderView | undefined> {
  return await folderView(prisma, viewer.oid, folderId);
}

/**
 * What the viewer's assistant holds on its own volume, for the settings dialog's Files section. `undefined` when
 * they have no assistant at all, which is the one case the section is not offered.
 *
 * Its own read rather than part of `openAssistant`, because only the settings dialog uses it and it costs a second
 * query over the viewer's uploads. The owner check is the store's, through `isOwner`.
 */
export async function assistantFiles(viewer: Viewer): Promise<UploadsOnDisk | undefined> {
  const assistant = await findAssistant(prisma, viewer.oid);
  return assistant === undefined ? undefined : await uploadsOnDisk(prisma, viewer.oid, assistant.id);
}

/** Whether the viewer's assistant has the Welsh plugin ticked, which is what the Welsh page needs to run anything. */
export async function assistantHasWelsh(viewer: Identity): Promise<boolean> {
  const assistant = await findAssistant(prisma, viewer.oid);
  return assistant !== undefined && hasWelshPlugin(assistant);
}

/**
 * How much the viewer's assistant has to work with, for the settings dialog's size part: its size, what its pod
 * reports about its memory, and how many chats have a session on it. `undefined` when they have no assistant at all,
 * which is the one case it is not shown.
 *
 * Its own read rather than part of `openAssistant`, as the files are: only the settings dialog uses it, and it costs a
 * second query over the viewer's conversations. The owner check is the store's, through `isOwner`.
 */
export async function assistantSize(viewer: Viewer): Promise<AssistantMemory | undefined> {
  const assistant = await findAssistant(prisma, viewer.oid);
  return assistant === undefined ? undefined : await assistantMemory(prisma, viewer.oid, assistant.id);
}

/**
 * The viewer's own saved prompts, for the settings dialog to edit and both composers to offer.
 *
 * Its own read rather than part of `openAssistant` so the one place that decides whose templates these are is the
 * store, which asks `isOwner` with the viewer as both the actor and the owner.
 */
export async function assistantTemplates(viewer: Identity): Promise<SavedTemplate[]> {
  return await listTemplates(prisma, { actorOid: viewer.oid, ownerOid: viewer.oid });
}

/** What the settings show and manage of the virtual agent the viewer's Assistant runs on. */
export type AssistantAgent = Pick<VirtualAgentRow, "id" | "name" | "desired" | "status" | "statusDetail"> & {
  exposedPorts: PortLink[];
  localOnlyPorts: number[];
};

/**
 * The viewer's assistant as its settings manage it: its name and where it stands, and the web servers its pod
 * reports. `undefined` when they have no assistant at all. Read when the settings' Assistant or Web servers section
 * opens, from the one row `findAssistant` reads.
 */
export async function assistantAgent(viewer: Viewer): Promise<AssistantAgent | undefined> {
  const row = await findAssistant(prisma, viewer.oid);
  if (row === undefined || !canManageVirtualAgent(viewer.oid, row)) {
    return undefined;
  }
  return { id: row.id, name: row.name, desired: row.desired, status: row.status, statusDetail: row.statusDetail, ...portLinks(row) };
}

/**
 * The Claude model the viewer's chats run on, for the settings to show and change, with whether their assistant's pod
 * can act on a choice yet. `undefined` when they have no assistant at all, which is the one case the section is not
 * offered — as the Files section and the size are not.
 */
export async function assistantModel(viewer: Viewer): Promise<AssistantModelChoice | undefined> {
  const assistant = await findAssistant(prisma, viewer.oid);
  return assistant === undefined ? undefined : await assistantModelChoice(prisma, viewer.oid, assistant.id);
}

/** Where the viewer's documents go by default, for the settings to edit and the document panel to start from. */
export async function assistantExportDefaults(viewer: Identity): Promise<ExportDefaults> {
  return await readExportDefaults(prisma, { actorOid: viewer.oid, ownerOid: viewer.oid });
}

/** A conversation's title and no more, for a tab title: the page reads the whole view, which a title does not need. */
export async function assistantConversationTitle(viewer: Viewer, id: string): Promise<string | undefined> {
  const conversation = await findConversation(prisma, viewer.oid, id);
  return conversation === undefined ? undefined : (conversation.title ?? "");
}

/** One of the viewer's conversations, or `undefined` for the not-found the page answers. */
export async function assistantConversation(viewer: Viewer, id: string): Promise<ConversationView | undefined> {
  const conversation = await findConversation(prisma, viewer.oid, id);
  if (conversation === undefined) {
    return undefined;
  }
  // The owner reading a scheduled run's chat, which counts as using the Assistant.
  await markScheduledRunOpened(prisma, viewer.oid, conversation.id);
  return await conversationView(prisma, conversation, await conversationAgent(prisma, conversation));
}

/**
 * The read-only share of a conversation, for its owner or for someone they named, and `undefined` for everyone else
 * — including someone who was handed the link, since the link is how a recipient reaches a share and never what
 * grants one. `accessToConversation` applies `conversationAccess`.
 */
export async function sharedChat(viewer: Identity, id: string): Promise<SharedConversationView | undefined> {
  const allowed = await accessToConversation(prisma, viewer.oid, id);
  if (allowed === undefined) {
    return undefined;
  }
  const [fork, sharedAt] = await Promise.all([
    forkChoice(prisma, viewer.oid, allowed.conversation, allowed.forks),
    allowed.access === "owner" ? null : sharedWithSince(prisma, id, viewer.oid)
  ]);
  return await sharedConversation(prisma, allowed.conversation, allowed.access, fork, sharedAt);
}

/** Whether the viewer may read the conversation's deck: its owner, or someone it is shared with or offered to. */
async function deckReadable(viewer: Identity, id: string): Promise<boolean> {
  const allowed = await accessToConversation(prisma, viewer.oid, id);
  return allowed !== undefined && canReadDeck(allowed.access);
}

/** The latest version of one of a conversation's decks, outline and all, under the same rule as its pictures; `null` while it has none. */
export async function readableDeck(viewer: Identity, id: string, itemId: string): Promise<DeckView | null | undefined> {
  if (!isUuid(itemId) || !(await deckReadable(viewer, id))) {
    return undefined;
  }
  return await deckView(prisma, id, itemId);
}

/** One picture of a conversation's deck, for anyone `canReadDeck` lets read it; `undefined` for everyone else. */
export async function deckAsset(viewer: Identity, id: string, sha256: string): Promise<DeckAsset | undefined> {
  if (!isSha256(sha256) || !(await deckReadable(viewer, id))) {
    return undefined;
  }
  return await readDeckAsset(prisma, id, sha256);
}

/** Whether the viewer may still read a picture they hold a copy of: the check a revalidation answers `304` on. */
export async function deckAssetReadable(viewer: Identity, id: string, sha256: string): Promise<boolean> {
  return isSha256(sha256) && (await deckReadable(viewer, id)) && (await holdsDeckAsset(prisma, id, sha256));
}

/** Whether the deck is one of this conversation's, which a reader of the conversation may read. */
async function deckOfConversation(viewer: Identity, id: string, itemId: string): Promise<boolean> {
  return isUuid(itemId) && (await deckReadable(viewer, id)) && (await prisma.assistantDeck.count({ where: { id: itemId, conversationId: id } })) > 0;
}

/** One version's .pptx, kept with it or built on request, under the same rule as its pictures. */
export async function deckPptx(viewer: Identity, id: string, itemId: string, version: number): Promise<{ title: string; bytes: Uint8Array } | undefined> {
  if (!(await deckOfConversation(viewer, id, itemId))) {
    return undefined;
  }
  return await readVersionPptx(prisma, itemId, version);
}

/** Every kept version of one of a conversation's decks, newest first, under the same rule as its pictures; `undefined` for anyone else and for a deck with none. */
export async function deckVersions(viewer: Identity, id: string, itemId: string): Promise<DeckVersionEntry[] | undefined> {
  if (!(await deckOfConversation(viewer, id, itemId))) {
    return undefined;
  }
  const versions = await listDeckVersions(prisma, itemId);
  return versions.length === 0 ? undefined : versions;
}

/** One kept version of one of a conversation's decks, outline and all, under the same rule as its pictures. */
export async function deckVersion(viewer: Identity, id: string, itemId: string, version: number): Promise<DeckVersionView | undefined> {
  if (!(await deckOfConversation(viewer, id, itemId))) {
    return undefined;
  }
  return await readDeckVersion(prisma, id, itemId, version);
}

/** What the viewer may do with the conversation's Docmosis template: `owner` or `reader`, and `undefined` for everyone else. */
export async function docmosisAccess(viewer: Identity, id: string): Promise<Exclude<ConversationAccess, "none"> | undefined> {
  const allowed = await accessToConversation(prisma, viewer.oid, id);
  if (allowed === undefined || allowed.access === "none" || !canReadDocmosis(allowed.access)) {
    return undefined;
  }
  return allowed.access;
}

/** One kept version of one of a conversation's templates, or its latest without `version`, for anyone `canReadDocmosis` lets read it; `undefined` for everyone else and when there is none. */
export async function readableDocmosis(
  viewer: Identity,
  id: string,
  item: string,
  version?: number
): Promise<NonNullable<Awaited<ReturnType<typeof docmosisView>>> | undefined> {
  if ((await docmosisAccess(viewer, id)) === undefined) {
    return undefined;
  }
  return (await docmosisView(prisma, id, item, version)) ?? undefined;
}

/** Every kept version of one of a conversation's templates, newest first, under the same rule; `undefined` for anyone else and for a chat with none. */
export async function docmosisVersions(viewer: Identity, id: string, item: string): Promise<Awaited<ReturnType<typeof listDocmosisVersions>> | undefined> {
  if ((await docmosisAccess(viewer, id)) === undefined) {
    return undefined;
  }
  const versions = await listDocmosisVersions(prisma, id, item);
  return versions.length === 0 ? undefined : versions;
}

/** One version's rendered PDF with the template's name, under the same rule; `undefined` when there is none or the viewer may not read it. */
export async function docmosisPdf(viewer: Identity, id: string, item: string, version: number): Promise<{ name: string; bytes: Uint8Array } | undefined> {
  if ((await docmosisAccess(viewer, id)) === undefined) {
    return undefined;
  }
  if (!UUID_RE.test(item)) {
    return undefined;
  }
  const [row, bytes] = await Promise.all([
    prisma.assistantDocmosisVersion.findFirst({ where: { itemId: item, conversationId: id, version }, select: { name: true } }),
    readDocmosisPdf(prisma, id, item, version)
  ]);
  return row === null || bytes === null ? undefined : { name: row.name, bytes };
}

/** What the viewer may do with one of the conversation's Notify templates: `owner` or `reader`, and `undefined` for everyone else and for an id that is not a template of the conversation. */
export async function notifyAccess(viewer: Identity, id: string, itemId: string): Promise<Exclude<ConversationAccess, "none"> | undefined> {
  const allowed = await accessToConversation(prisma, viewer.oid, id);
  if (allowed === undefined || allowed.access === "none" || !canReadNotify(allowed.access)) {
    return undefined;
  }
  return UUID_RE.test(itemId) && (await prisma.assistantNotify.count({ where: { id: itemId, conversationId: id } })) > 0 ? allowed.access : undefined;
}

/** One kept version of one of a conversation's Notify templates, or its latest without `version`, for anyone `canReadNotify` lets read it; `undefined` for everyone else and when there is none. */
export async function readableNotify(
  viewer: Identity,
  id: string,
  itemId: string,
  version?: number
): Promise<NonNullable<Awaited<ReturnType<typeof notifyView>>> | undefined> {
  if ((await notifyAccess(viewer, id, itemId)) === undefined) {
    return undefined;
  }
  return (await notifyView(prisma, id, itemId, version)) ?? undefined;
}

/** Every kept version of one of a conversation's Notify templates, newest first, under the same rule; `undefined` for anyone else and for a template with none. */
export async function notifyVersions(viewer: Identity, id: string, itemId: string): Promise<Awaited<ReturnType<typeof listNotifyVersions>> | undefined> {
  if ((await notifyAccess(viewer, id, itemId)) === undefined) {
    return undefined;
  }
  const versions = await listNotifyVersions(prisma, itemId);
  return versions.length === 0 ? undefined : versions;
}

/** A conversation's journey video for the panel, with the URL its MP4 plays from, which lasts `VIDEO_READ_TTL_MS`. */
export type ReadableVideo = VideoView & { play_url: string; expires_in: number };

/** What the viewer may do with the conversation's video: `owner` or `reader`, and `undefined` for everyone else. */
export async function videoAccess(viewer: Identity, id: string): Promise<Exclude<ConversationAccess, "none"> | undefined> {
  const allowed = await accessToConversation(prisma, viewer.oid, id);
  if (allowed === undefined || allowed.access === "none" || !canReadVideo(allowed.access)) {
    return undefined;
  }
  return allowed.access;
}

/** The conversation's video and a read URL for it, for anyone `canReadVideo` lets watch it; `undefined` for everyone else, when there is none and when the hub has no video storage. */
export async function readableVideo(viewer: Identity, id: string): Promise<ReadableVideo | undefined> {
  const blobs = videoBlobs();
  if (blobs === undefined || (await videoAccess(viewer, id)) === undefined) {
    return undefined;
  }
  const video = await readyVideo(prisma, id);
  if (video === null || !(await videoIntact(prisma, blobs, id, video.video_id))) {
    return undefined;
  }
  return { ...video, play_url: await blobs.readUrl(videoPath(id, video.video_id), VIDEO_READ_TTL_MS), expires_in: VIDEO_READ_TTL_MS / 1000 };
}

/** The video's WebVTT captions under the same rule; `undefined` when there are none. */
export async function readableCaptions(viewer: Identity, id: string): Promise<string | undefined> {
  if ((await videoAccess(viewer, id)) === undefined) {
    return undefined;
  }
  return (await readyCaptions(prisma, id)) ?? undefined;
}

/** Who one of the viewer's own conversations is shared with, or `undefined` when it is not theirs to share. */
export async function chatShares(viewer: Identity, id: string): Promise<SharePerson[] | undefined> {
  const conversation = await conversationRef(prisma, id);
  if (conversation === undefined || !isOwner(viewer.oid, conversation)) {
    return undefined;
  }
  return await shareRecipients(prisma, id);
}

/** Who one of the viewer's own conversations is offered to fork, or `undefined` when it is not theirs to offer. */
export async function chatForks(viewer: Identity, id: string): Promise<SharePerson[] | undefined> {
  const conversation = await conversationRef(prisma, id);
  if (conversation === undefined || !isOwner(viewer.oid, conversation)) {
    return undefined;
  }
  return await forkRecipients(prisma, id);
}

/**
 * Both sides of the viewer's shares and fork offers: their own chats they have shared or offered, and the chats
 * shared with or offered to them.
 */
export interface SharedChats {
  given: SharedChatLink[];
  received: SharedChatLink[];
  offered: SharedChatLink[];
  forkable: SharedChatLink[];
}

export async function sharedChats(viewer: Identity): Promise<SharedChats> {
  const [given, received, offered, forkable] = await Promise.all([
    conversationsSharedBy(prisma, viewer.oid),
    conversationsSharedWith(prisma, viewer.oid),
    conversationsOfferedBy(prisma, viewer.oid),
    conversationsForkableBy(prisma, viewer.oid)
  ]);
  return { given, received, offered, forkable };
}

/** The viewer's own Bulk Scan form specs, newest first. */
export async function bulkScanSpecs(viewer: Identity): Promise<SpecSummary[]> {
  return await listSpecs(prisma, { actorOid: viewer.oid, ownerOid: viewer.oid });
}

/** The chat the viewer's Bulk Scan pod jobs run in, or `null` when they have none on their assistant. */
export async function bulkScanPodConversation(viewer: Identity): Promise<string | null> {
  return await podConversationId(prisma, viewer.oid);
}

/** One of the viewer's specs at a version, or its latest, with everything the editor draws from it; `undefined` when it is not theirs. */
export async function bulkScanEditor(viewer: Identity, id: string, version?: number): Promise<BulkScanEditorView | undefined> {
  const record = await readSpec(prisma, { actorOid: viewer.oid, ownerOid: viewer.oid }, id, version);
  return record ? bulkScanEditorView(record) : undefined;
}
