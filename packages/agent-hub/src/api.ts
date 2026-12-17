// The HTTP client for the hub, over the shapes in `wire.ts`. Like them it carries no dependencies, because the hook
// path must not pay for loading a validation library.
import { createTokenProvider, DEFAULT_SCOPE } from "./az-token.ts";
import type { Env } from "./env.ts";
import { claimedFeatures } from "./features.ts";
import type { PortsReport } from "./ports.ts";
import type { QuestionBody } from "./questions.ts";
import { virtualAgent } from "./virtual-agent.ts";
import type {
  ActionsBody,
  ActionsResponse,
  AgentsResponse,
  ApiErrorBody,
  Artefact,
  ArtefactBody,
  ArtefactById,
  ArtefactCreateBody,
  ArtefactCreated,
  ArtefactList,
  ArtefactResponse,
  ConfluenceExportReport,
  ConversationsResponse,
  CredentialKind,
  CredentialResponse,
  Deck,
  DeckAssetResponse,
  DeckBody,
  DeckBuild,
  DeckList,
  DeckResponse,
  DirectBody,
  DocmosisAssetResponse,
  DocmosisBody,
  DocmosisIndexAnswer,
  DocmosisList,
  DocmosisResponse,
  DocmosisWritten,
  FeedbackDemoImagePut,
  FeedbackScenariosPut,
  FeedbackScenariosResponse,
  FeedbackScenarioTest,
  FeedResponse,
  GithubExportReport,
  HeartbeatBody,
  HeartbeatResponse,
  JiraExportReport,
  LoginCodeResponse,
  LoginCompleteBody,
  LoginFailedBody,
  LoginPromptBody,
  LookupAnswer,
  MemoryReportBody,
  MessageResponse,
  MessagesResponse,
  MicrosoftTokenResponse,
  NotifyBody,
  NotifyCreated,
  NotifyList,
  NotifyResponse,
  NotifyWritten,
  PodJobAnswer,
  PostBody,
  RegisterBody,
  RegisterResponse,
  SessionsBody,
  SignInRequestResponse,
  TopicListResponse,
  TopicsResponse,
  TranscriptBody,
  TranscriptResponse,
  UploadsReportBody,
  VideoBeginBody,
  VideoBegun,
  VideoResponse,
  VirtualPhase,
  WelshAnswer
} from "./wire.ts";

export const DEFAULT_URL = "https://agent-hub.aat.platform.hmcts.net";
const REQUEST_TIMEOUT_MS = 15000;
/** A scenario replace rewrites every row of the project in one transaction. */
const SCENARIO_PUT_TIMEOUT_MS = 60_000;
/** The runner bounds a run at 120 seconds; the call waits a little longer for its answer. */
const SCENARIO_TEST_TIMEOUT_MS = 150_000;
/** One attachment part is up to 4 MiB, which a slow pod connection will not pull inside the JSON timeout. */
const PART_TIMEOUT_MS = 60000;
/** How much of a body that is not the contract's `{ error }` object is worth keeping, and saying. */
const BODY_TEXT_MAX = 200;

/**
 * How every call in this module reads a response body: the service's JSON when it sent a JSON object, and
 * otherwise the first `BODY_TEXT_MAX` characters of whatever it did send, under `error`. A number, a string or an
 * array is text as far as this is concerned — only an object can be the `{ error }` the contract promises, and
 * typing a bare `404` as one would be a lie the callers below would carry.
 *
 * Streams read theirs this way too, rather than discarding a body they cannot parse, because a client talking to
 * a service older than itself meets an unmatched path on a stream as readily as anywhere else and
 * `isMissingRoute` has to be able to tell.
 *
 * `request` also reads its successful responses through this, so the rule above is what a 2xx payload gets as
 * well: every route answering one sends a JSON object, and the ones that send nothing answer `204`, whose empty
 * body gives `null`. A route that started answering 2xx with a top-level array, number or string would arrive at
 * its caller as `{ error: "<the text>" }` cast to the expected type, so give it its own read rather than this one.
 */
const readBody = (text: string): ApiErrorBody | null => {
  if (!text) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as ApiErrorBody;
    }
  } catch {}
  return { error: text.slice(0, BODY_TEXT_MAX) };
};

// A body that came back as a page rather than this service's JSON: whatever a route of its own answers with, it
// is never markup. Kept off the message, because a Next.js error document says nothing the status does not and
// any slice of one is markup in a log; the body is still on the error for a caller that wants it.
const isErrorPage = (body: ApiErrorBody | null): boolean => typeof body?.error === "string" && body.error.trimStart().startsWith("<");

/** Why no request could be signed: no credential, or the token provider failed. Nothing reached the hub. */
export class CredentialError extends Error {}

export class ApiError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody | null;

  constructor(status: number, body: ApiErrorBody | null, method: string, path: string) {
    // Bounded like the text bodies `readBody` keeps, because a service's own `error` is not length-checked either
    // and this message is what reaches a log.
    const said = body?.error && !isErrorPage(body) ? ` ${String(body.error).slice(0, BODY_TEXT_MAX)}` : "";
    super(`${method} ${path} failed: ${status}${said}`);
    this.status = status;
    this.body = body;
  }
}

/**
 * Whether the service has no such route at all, rather than a route of its own that refused: an unmatched path
 * answers with the app's own not-found page, where a route sends `{ error }` (`docs/agent-api.md`). A client
 * published ahead of the deploy that carries its route sees this from every hub still on the older image, which
 * is a deploy catching up rather than a fault.
 */
export const isMissingRoute = (error: unknown): boolean => error instanceof ApiError && error.status === 404 && isErrorPage(error.body);

/**
 * A URL without the slashes it ends with. Walked back by hand rather than with `/\/+$/`, which retries from every
 * slash in a run that does not reach the end and so takes quadratic time over a long one.
 */
export function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") {
    end--;
  }
  return url.slice(0, end);
}

export type RequestOptions = {
  timeoutMs?: number;
  /** Abandons the request when it aborts, as well as when the timeout passes. */
  signal?: AbortSignal;
  headers?: Record<string, string>;
};

export type FeedParams = { since?: string | number; limit?: number };
export type TopicsParams = { prefix?: string; limit?: number };
export type TopicMessagesParams = { since?: string | number; before?: string | number; limit?: number };
export type StreamOptions = { signal?: AbortSignal; lastEventId?: string };

export type Api = {
  baseUrl: string;
  headers: (extra?: Record<string, string>) => Promise<Record<string, string>>;
  register: (body: RegisterBody) => Promise<RegisterResponse>;
  heartbeat: (id: string, body: HeartbeatBody) => Promise<HeartbeatResponse | null>;
  offline: (id: string, opts?: RequestOptions) => Promise<null>;
  ack: (id: string, messageId: string) => Promise<null>;
  feed: (id: string, params?: FeedParams) => Promise<FeedResponse>;
  setCursor: (id: string, cursor: string | number) => Promise<null>;
  post: (id: string, body: PostBody) => Promise<MessageResponse>;
  direct: (id: string, body: DirectBody) => Promise<MessageResponse>;
  transcript: (id: string, body: TranscriptBody, opts?: RequestOptions) => Promise<TranscriptResponse>;
  /** Tool calls of any session of this person, enabled or not, so it names no agent. */
  postActions: (body: ActionsBody, opts?: RequestOptions) => Promise<ActionsResponse>;
  subscriptions: (id: string) => Promise<TopicListResponse>;
  subscribe: (id: string, topics: string[]) => Promise<TopicListResponse>;
  unsubscribe: (id: string, topics: string[]) => Promise<TopicListResponse>;
  topics: (params?: TopicsParams) => Promise<TopicsResponse>;
  topicMessages: (slug: string, params?: TopicMessagesParams) => Promise<MessagesResponse>;
  agents: (opts?: RequestOptions) => Promise<AgentsResponse>;
  message: (messageId: string) => Promise<MessageResponse>;
  virtualStatus: (id: string, phase: VirtualPhase, detail?: string) => Promise<null>;
  getCredential: (id: string, kind: CredentialKind) => Promise<string | null>;
  putCredential: (id: string, kind: CredentialKind, value: string) => Promise<null>;
  putPorts: (id: string, body: PortsReport) => Promise<null>;
  myCredential: (kind: CredentialKind) => Promise<string | null>;
  putMyCredential: (kind: CredentialKind, value: string) => Promise<null>;
  deleteMyCredential: (kind: CredentialKind) => Promise<null>;
  /**
   * A Graph access token for the owner (a pod, given its agent id) or for the person calling (`null`), minted by the hub
   * from their Microsoft 365 connection. The connection itself never leaves the hub.
   */
  microsoftToken: (id: string | null) => Promise<MicrosoftTokenResponse>;
  loginPrompt: (id: string, kind: CredentialKind, body: LoginPromptBody) => Promise<null>;
  loginCode: (id: string, kind: CredentialKind) => Promise<string | null>;
  /**
   * Whether the owner has asked for a sign-in of this kind, which a pod checks before relaying one it makes only on
   * request. A hub with no such route answers `false`: nobody can have asked it.
   */
  signInRequested: (id: string, kind: CredentialKind) => Promise<boolean>;
  loginComplete: (id: string, kind: CredentialKind, body?: LoginCompleteBody) => Promise<null>;
  /** The other half of `loginComplete`: the pod owes the hub one of the two for every sign-in it relays. */
  loginFailed: (id: string, kind: CredentialKind, body: LoginFailedBody) => Promise<null>;
  sessionsStream: (id: string, opts?: StreamOptions) => Promise<Response>;
  putSessions: (id: string, body: SessionsBody) => Promise<null>;
  conversations: (virtualId: string) => Promise<ConversationsResponse>;
  /** What the uploads directory and the volume under it come to, which the hub has no way to see for itself. */
  putUploads: (virtualId: string, body: UploadsReportBody) => Promise<null>;
  /** What this container's memory cgroup says, which the hub has no way to see for itself either. */
  putMemory: (virtualId: string, body: MemoryReportBody) => Promise<null>;
  /** A feedback project's scenarios, as the import takes them, for the pod of a conversation writing them. */
  feedbackScenarios: (virtualId: string, projectId: string) => Promise<FeedbackScenariosResponse>;
  /** Replaces the project's scenarios with an import; a body the hub refuses is a `400` listing what is wrong. */
  putFeedbackScenarios: (virtualId: string, projectId: string, body: unknown) => Promise<FeedbackScenariosPut>;
  /** Tries one scenario on the hub's runner, which can take a couple of minutes. */
  testFeedbackScenario: (virtualId: string, projectId: string, scenarioId: string) => Promise<FeedbackScenarioTest>;
  /** One picture for a scenario's demo script, replacing one of the same name. A PNG, JPEG or WebP of at most 2 MB. */
  putFeedbackDemoImage: (
    virtualId: string,
    projectId: string,
    scenarioId: string,
    name: string,
    bytes: Uint8Array,
    contentType: string
  ) => Promise<FeedbackDemoImagePut>;
  getArtefact: (agentId: string) => Promise<Artefact>;
  putArtefact: (agentId: string, body: ArtefactBody) => Promise<ArtefactResponse>;
  /** Every document of the conversation, oldest first, without their markdown. A hub older than several documents answers 404. */
  listArtefacts: (agentId: string) => Promise<ArtefactList>;
  getArtefactById: (agentId: string, id: string) => Promise<ArtefactById>;
  putArtefactById: (agentId: string, id: string, body: ArtefactBody) => Promise<ArtefactResponse>;
  createArtefact: (agentId: string, body: ArtefactCreateBody) => Promise<ArtefactCreated>;
  deleteArtefact: (agentId: string, id: string) => Promise<null>;
  /**
   * The latest version of a deck, or one kept version of it, which then says the version the deck is at now. Without an
   * `id`, the conversation's primary deck, which is the one a hub older than several decks holds.
   */
  getDeck: (agentId: string, version?: number, id?: string) => Promise<Deck>;
  /** Writes the deck `id` names, or the primary without one, which a write at base 0 makes while there is none. */
  putDeck: (agentId: string, body: DeckBody, id?: string) => Promise<DeckResponse>;
  /** Every deck of the conversation, oldest first, without its outline. A hub older than several decks answers 404. */
  listDecks: (agentId: string) => Promise<DeckList>;
  /** A new deck at version 1, whatever the conversation already holds. The body's `base_version` is 0. */
  createDeck: (agentId: string, body: DeckBody) => Promise<DeckResponse>;
  deleteDeck: (agentId: string, id: string) => Promise<null>;
  /** One picture for the deck, under the SHA-256 of its bytes. At most 5 MiB. */
  putDeckAsset: (agentId: string, sha256: string, bytes: Uint8Array) => Promise<DeckAssetResponse>;
  deckAsset: (agentId: string, sha256: string) => Promise<Uint8Array>;
  /** The .pptx built from one version of the deck. At most 5 MiB. */
  putDeckPptx: (agentId: string, version: number, bytes: Uint8Array, id?: string) => Promise<null>;
  /**
   * The latest version of a Docmosis template, or one kept version of it. Without an `id`, the conversation's primary
   * template, which is the one a hub older than several templates holds.
   */
  getDocmosis: (agentId: string, version?: number, id?: string) => Promise<DocmosisResponse>;
  /** Writes the template `id` names, or the primary without one, which a write at base 0 makes while there is none. */
  putDocmosis: (agentId: string, body: DocmosisBody, id?: string) => Promise<DocmosisWritten>;
  /** Every Docmosis template of the conversation, oldest first, without its schema and data. A hub older than several templates answers 404. */
  listDocmosis: (agentId: string) => Promise<DocmosisList>;
  /** A new template at version 1, whatever the conversation already holds. The body's `base_version` is 0. */
  createDocmosis: (agentId: string, body: DocmosisBody) => Promise<DocmosisWritten>;
  deleteDocmosis: (agentId: string, id: string) => Promise<null>;
  /** The .docx a template version names, under the SHA-256 of its bytes. At most 5 MiB. */
  putDocmosisAsset: (agentId: string, sha256: string, bytes: Uint8Array) => Promise<DocmosisAssetResponse>;
  docmosisAsset: (agentId: string, sha256: string) => Promise<Uint8Array>;
  /**
   * The PDF rendered from one version of the template, at the revision it was rendered from. At most 5 MiB. A `409`
   * means the version's revision has moved since.
   */
  putDocmosisPdf: (agentId: string, version: number, revision: number, bytes: Uint8Array, id?: string) => Promise<null>;
  /** The latest version of the conversation's GOV.UK Notify template, or one kept version of it. */
  getNotify: (agentId: string, version?: number) => Promise<NotifyResponse>;
  putNotify: (agentId: string, body: NotifyBody) => Promise<NotifyWritten>;
  /** Every Notify template of the conversation, oldest first, without their text. A hub older than several templates answers 404. */
  listNotify: (agentId: string) => Promise<NotifyList>;
  getNotifyById: (agentId: string, id: string, version?: number) => Promise<NotifyResponse>;
  putNotifyById: (agentId: string, id: string, body: NotifyBody) => Promise<NotifyWritten>;
  /** Makes a template, from a body at `base_version` 0. */
  createNotify: (agentId: string, body: NotifyBody) => Promise<NotifyCreated>;
  deleteNotify: (agentId: string, id: string) => Promise<null>;
  /** The conversation's ready journey video, with a URL to download its MP4 from. */
  getVideo: (agentId: string) => Promise<VideoResponse>;
  /** Records an upload and answers the URL its MP4 is put to. */
  beginVideo: (agentId: string, body: VideoBeginBody) => Promise<VideoBegun>;
  /** Makes the upload the conversation's video, once its MP4 is at the URL; a `409` says it is not there or is the wrong size. */
  finishVideo: (agentId: string, videoId: string) => Promise<{ video_id: string }>;
  /** Records that the video was attached to a Jira issue, for the panel to show. */
  videoPosted: (agentId: string, videoId: string, issueKey: string) => Promise<null>;
  /**
   * A question this session's model asked with `AskUserQuestion`, for the person to answer in the web UI. Idempotent
   * on `tool_use_id`, so a retry after a lost response does not put the question on screen twice.
   */
  postQuestion: (agentId: string, body: QuestionBody, opts?: RequestOptions) => Promise<null>;
  putJiraExport: (agentId: string, body: JiraExportReport) => Promise<null>;
  putGithubExport: (agentId: string, body: GithubExportReport) => Promise<null>;
  putConfluenceExport: (agentId: string, body: ConfluenceExportReport) => Promise<null>;
  /** The supervisor's answer to one of its owner's Jira or Confluence lookups. */
  putLookup: (virtualId: string, lookupId: string, body: LookupAnswer) => Promise<null>;
  /** The supervisor's answer to one of its owner's Welsh translation jobs. */
  putWelsh: (virtualId: string, jobId: string, body: WelshAnswer) => Promise<null>;
  /** A spreadsheet a Welsh job made, for its owner to download; sent before the job's answer. At most 5 MiB. */
  putWelshFile: (virtualId: string, jobId: string, name: string, bytes: Uint8Array) => Promise<{ file_id: string }>;
  /** A spreadsheet the owner uploaded for a Welsh job to read. At most 5 MiB, so read whole. */
  welshFile: (virtualId: string, fileId: string) => Promise<Uint8Array>;
  /** The supervisor's answer to one check of its owner's template library. At most 1 MiB. */
  putDocmosisIndex: (virtualId: string, requestId: string, body: DocmosisIndexAnswer, options?: RequestOptions) => Promise<null>;
  /** The version one of its owner's pending deck builds is of, outline and all. */
  deckBuild: (virtualId: string, jobId: string) => Promise<DeckBuild>;
  /** One picture a pending deck build's outline names. At most 5 MiB, so read whole. */
  deckBuildAsset: (virtualId: string, jobId: string, sha256: string) => Promise<Uint8Array>;
  /** The supervisor's answer to a deck build: the .pptx it built, at most 5 MiB, or why there is none. */
  putDeckBuild: (virtualId: string, jobId: string, answer: { pptx: Uint8Array } | { error: string }) => Promise<null>;
  /** The supervisor's answer to one of its owner's pod jobs. */
  putPodJob: (virtualId: string, jobId: string, answer: PodJobAnswer) => Promise<null>;
  /** One part of a file attached to a message in this agent's conversation. One part, never the whole file. */
  attachmentPart: (agentId: string, uploadId: string, index: number) => Promise<Uint8Array>;
  /** The whole file is on this pod's disk, which is what makes the hub delete its part rows. */
  attachmentFetched: (agentId: string, uploadId: string) => Promise<null>;
  stream: (id: string, opts?: StreamOptions) => Promise<Response>;
};

export type CreateApiOptions = {
  env?: Env;
  baseUrl?: string;
  launchToken?: string;
  devUser?: string;
  getToken?: (() => Promise<string>) | null;
  fetchImpl?: typeof fetch;
};

export function createApi({
  env = process.env,
  baseUrl = env.AGENT_HUB_URL || DEFAULT_URL,
  // A virtual agent's pod has no Azure identity of its own; the hub accepts its launch token instead. The
  // token alone does not make a pod — `virtualAgent` is the one predicate, and it wants the agent id too.
  launchToken = virtualAgent(env)?.launchToken ?? "",
  devUser = launchToken ? "" : env.AGENT_HUB_DEV_USER || "",
  getToken = launchToken ? async () => launchToken : devUser ? null : createTokenProvider({ scope: env.AGENT_HUB_SCOPE || DEFAULT_SCOPE }),
  fetchImpl = globalThis.fetch
}: CreateApiOptions = {}): Api {
  const base = trimTrailingSlashes(baseUrl);
  // The conversation this session is, which the hub's scenario routes grant by: a pod's other conversations get nothing.
  const conversationHeader: Record<string, string> = env.AGENT_HUB_CONVERSATION_ID ? { "X-Agent-Hub-Conversation": env.AGENT_HUB_CONVERSATION_ID } : {};

  async function headers(extra: Record<string, string> = {}): Promise<Record<string, string>> {
    const h: Record<string, string> = { ...extra };
    if (devUser) {
      h["X-Dev-User"] = devUser;
    } else if (getToken) {
      try {
        h.Authorization = `Bearer ${await getToken()}`;
      } catch (e) {
        throw new CredentialError(e instanceof Error ? e.message : String(e), { cause: e });
      }
    } else {
      throw new CredentialError("no agent-hub credential: sign in to Azure, or set AGENT_HUB_DEV_USER against a development hub");
    }
    return h;
  }

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    { timeoutMs = REQUEST_TIMEOUT_MS, headers: extra = {}, signal }: RequestOptions = {}
  ): Promise<T> {
    const init: RequestInit = {
      method,
      headers: await headers({ ...extra, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }),
      signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs)
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }
    const res = await fetchImpl(`${base}${path}`, init);
    const json: unknown = readBody(await res.text());
    if (!res.ok) {
      throw new ApiError(res.status, json as ApiErrorBody | null, method, path);
    }
    // The one unchecked boundary in this module. The hub answers `docs/agent-api.md`, and a response that
    // does not is a service bug the client cannot repair, so it is asserted here and nowhere else.
    return json as T;
  }

  const a = (agentId: string) => `/api/agent/${encodeURIComponent(agentId)}`;
  // The primary deck, or the one `id` names.
  const deckPath = (id?: string) => (id === undefined ? "deck" : `decks/${encodeURIComponent(id)}`);
  const docmosisPath = (id?: string) => (id === undefined ? "docmosis" : `docmosis-templates/${encodeURIComponent(id)}`);
  const v = (virtualId: string, rest: string) => `/api/virtual/${encodeURIComponent(virtualId)}/${rest}`;
  const k = (kind: CredentialKind) => encodeURIComponent(kind);
  const nullOn404 = <T>(promise: Promise<T>): Promise<T | null> =>
    promise.catch((e) => {
      if (e instanceof ApiError && e.status === 404) {
        return null;
      }
      throw e;
    });
  /**
   * A response read as bytes rather than JSON, for one part of an attachment. `arrayBuffer` here is one part — at
   * most `part_bytes` from the frame — and never the file, which is the whole point of fetching it in parts; the
   * caller appends each part to the file on disk and lets it go.
   *
   * Its own timeout, because 4 MiB over a slow connection takes longer than the 15 seconds a JSON call is given.
   */
  async function requestBytes(path: string, timeoutMs = PART_TIMEOUT_MS): Promise<Uint8Array> {
    const res = await fetchImpl(`${base}${path}`, { headers: await headers(), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      let text = "";
      try {
        text = await res.text();
      } catch {}
      throw new ApiError(res.status, readBody(text), "GET", path);
    }
    return new Uint8Array(await res.arrayBuffer());
  }
  /**
   * Raw bytes up to the hub, on the part timeout since they can be 5 MiB: a Welsh spreadsheet with its name in a
   * header, or a deck's picture or .pptx with none.
   */
  async function putBytes<T>(
    path: string,
    name: string | null,
    bytes: Uint8Array,
    timeoutMs = PART_TIMEOUT_MS,
    contentType = "application/octet-stream",
    extra: Record<string, string> = {}
  ): Promise<T> {
    const named: Record<string, string> = name === null ? {} : { "X-File-Name": encodeURIComponent(name) };
    const res = await fetchImpl(`${base}${path}`, {
      method: "PUT",
      headers: await headers({ ...extra, "Content-Type": contentType, ...named }),
      body: bytes,
      signal: AbortSignal.timeout(timeoutMs)
    });
    const json: unknown = readBody(await res.text());
    if (!res.ok) {
      throw new ApiError(res.status, json as ApiErrorBody | null, "PUT", path);
    }
    return json as T;
  }
  // Both streams are framed alike, so the agent stream and a pod's sessions stream open the same way.
  async function openStream(path: string, { signal, lastEventId }: StreamOptions = {}): Promise<Response> {
    const h = await headers({ Accept: "text/event-stream" });
    if (lastEventId) {
      h["Last-Event-ID"] = lastEventId;
    }
    const res = await fetchImpl(`${base}${path}`, { headers: h, signal });
    if (!res.ok) {
      let text = "";
      try {
        text = await res.text();
      } catch {}
      throw new ApiError(res.status, readBody(text), "GET", path);
    }
    return res;
  }
  const qs = (params: Record<string, string | number | undefined | null>) => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== "") {
        q.set(key, String(value));
      }
    }
    const s = q.toString();
    return s ? `?${s}` : "";
  };

  return {
    baseUrl: base,
    headers,
    register: (body) => request<RegisterResponse>("POST", "/api/agent/register", body),
    heartbeat: (id, body) => request<HeartbeatResponse | null>("POST", `${a(id)}/heartbeat`, body),
    offline: (id, opts) => request<null>("POST", `${a(id)}/offline`, undefined, opts),
    ack: (id, messageId) => request<null>("POST", `${a(id)}/deliveries/${encodeURIComponent(messageId)}/ack`),
    feed: (id, { since, limit } = {}) => request<FeedResponse>("GET", `${a(id)}/feed${qs({ since, limit })}`),
    setCursor: (id, cursor) => request<null>("POST", `${a(id)}/cursor`, { cursor: String(cursor) }),
    post: (id, body) => request<MessageResponse>("POST", `${a(id)}/posts`, body),
    direct: (id, body) => request<MessageResponse>("POST", `${a(id)}/direct`, body),
    postActions: (body, opts) => request<ActionsResponse>("POST", "/api/agent/actions", body, opts),
    transcript: (id, body, opts) => request<TranscriptResponse>("POST", `${a(id)}/transcript`, body, opts),
    subscriptions: (id) => request<TopicListResponse>("GET", `${a(id)}/subscriptions`),
    subscribe: (id, topics) => request<TopicListResponse>("PUT", `${a(id)}/subscriptions`, { topics }),
    unsubscribe: (id, topics) => request<TopicListResponse>("DELETE", `${a(id)}/subscriptions`, { topics }),
    topics: ({ prefix, limit } = {}) => request<TopicsResponse>("GET", `/api/agent/topics${qs({ prefix, limit })}`),
    topicMessages: (slug, { since, before, limit } = {}) =>
      request<MessagesResponse>("GET", `/api/agent/topics/${encodeURIComponent(slug)}/messages${qs({ since, before, limit })}`),
    agents: (opts) => request<AgentsResponse>("GET", "/api/agent/agents", undefined, opts),
    message: (messageId) => request<MessageResponse>("GET", `/api/agent/messages/${encodeURIComponent(messageId)}`),
    // Every report carries the claim, so the hub's copy is always the running build's; a hub that predates the field
    // ignores it.
    virtualStatus: (id, phase, detail) => request<null>("POST", v(id, "status"), { phase, ...(detail ? { detail } : {}), client_features: claimedFeatures() }),
    getCredential: async (id, kind) => (await nullOn404(request<CredentialResponse>("GET", v(id, `credentials/${k(kind)}`))))?.value ?? null,
    putCredential: (id, kind, value) => request<null>("PUT", v(id, `credentials/${k(kind)}`), { value }),
    putPorts: (id, body) => request<null>("PUT", v(id, "ports"), body),
    myCredential: async (kind) => (await nullOn404(request<CredentialResponse>("GET", `/api/agent/credentials/${k(kind)}`)))?.value ?? null,
    putMyCredential: (kind, value) => request<null>("PUT", `/api/agent/credentials/${k(kind)}`, { value }),
    deleteMyCredential: (kind) => request<null>("DELETE", `/api/agent/credentials/${k(kind)}`),
    microsoftToken: (id) => request<MicrosoftTokenResponse>("GET", id === null ? "/api/agent/microsoft/token" : v(id, "microsoft/token")),
    loginPrompt: (id, kind, body) => request<null>("POST", v(id, `login/${k(kind)}`), body),
    loginCode: async (id, kind) => (await request<LoginCodeResponse | null>("GET", v(id, `login/${k(kind)}/code`)))?.code ?? null,
    signInRequested: async (id, kind) => {
      try {
        return (await request<SignInRequestResponse | null>("GET", v(id, `login/${k(kind)}`)))?.requested === true;
      } catch (e) {
        // 404 and 405 are a hub older than the route, which has no way to have been asked.
        if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
          return false;
        }
        throw e;
      }
    },
    loginComplete: (id, kind, body = {}) => request<null>("POST", v(id, `login/${k(kind)}/complete`), body),
    loginFailed: (id, kind, body) => request<null>("POST", v(id, `login/${k(kind)}/failed`), body),
    // A virtual agent's CFT Workspace conversations: wakes and closes on the sessions stream, and what its
    // supervisor runs.
    sessionsStream: (id, opts) => openStream(v(id, "sessions"), opts),
    putSessions: (id, body) => request<null>("PUT", v(id, "sessions"), body),
    conversations: (virtualId) => request<ConversationsResponse>("GET", v(virtualId, "conversations")),
    putUploads: (virtualId, body) => request<null>("PUT", v(virtualId, "uploads"), body),
    putMemory: (virtualId, body) => request<null>("PUT", v(virtualId, "memory"), body),
    feedbackScenarios: (virtualId, projectId) =>
      request<FeedbackScenariosResponse>("GET", v(virtualId, `feedback/scenarios/${encodeURIComponent(projectId)}`), undefined, {
        headers: conversationHeader
      }),
    putFeedbackScenarios: (virtualId, projectId, body) =>
      request<FeedbackScenariosPut>("PUT", v(virtualId, `feedback/scenarios/${encodeURIComponent(projectId)}`), body, {
        timeoutMs: SCENARIO_PUT_TIMEOUT_MS,
        headers: conversationHeader
      }),
    testFeedbackScenario: (virtualId, projectId, scenarioId) =>
      request<FeedbackScenarioTest>(
        "POST",
        v(virtualId, `feedback/scenarios/${encodeURIComponent(projectId)}/test`),
        { scenario_id: scenarioId },
        { timeoutMs: SCENARIO_TEST_TIMEOUT_MS, headers: conversationHeader }
      ),
    putFeedbackDemoImage: (virtualId, projectId, scenarioId, name, bytes, contentType) =>
      putBytes<FeedbackDemoImagePut>(
        v(virtualId, `feedback/scenarios/${encodeURIComponent(projectId)}/demo-images/${encodeURIComponent(scenarioId)}/${encodeURIComponent(name)}`),
        null,
        bytes,
        PART_TIMEOUT_MS,
        contentType,
        conversationHeader
      ),
    getArtefact: (agentId) => request<Artefact>("GET", `${a(agentId)}/artefact`),
    putArtefact: (agentId, body) => request<ArtefactResponse>("PUT", `${a(agentId)}/artefact`, body),
    listArtefacts: (agentId) => request<ArtefactList>("GET", `${a(agentId)}/artefacts`),
    getArtefactById: (agentId, id) => request<ArtefactById>("GET", `${a(agentId)}/artefacts/${encodeURIComponent(id)}`),
    putArtefactById: (agentId, id, body) => request<ArtefactResponse>("PUT", `${a(agentId)}/artefacts/${encodeURIComponent(id)}`, body),
    createArtefact: (agentId, body) => request<ArtefactCreated>("POST", `${a(agentId)}/artefacts`, body),
    deleteArtefact: (agentId, id) => request<null>("DELETE", `${a(agentId)}/artefacts/${encodeURIComponent(id)}`),
    getDeck: (agentId, version, id) => request<Deck>("GET", `${a(agentId)}/${deckPath(id)}${qs({ version })}`),
    putDeck: (agentId, body, id) => request<DeckResponse>("PUT", `${a(agentId)}/${deckPath(id)}`, body),
    listDecks: (agentId) => request<DeckList>("GET", `${a(agentId)}/decks`),
    createDeck: (agentId, body) => request<DeckResponse>("POST", `${a(agentId)}/decks`, body),
    deleteDeck: (agentId, id) => request<null>("DELETE", `${a(agentId)}/decks/${encodeURIComponent(id)}`),
    putDeckAsset: (agentId, sha256, bytes) => putBytes<DeckAssetResponse>(`${a(agentId)}/deck/assets/${encodeURIComponent(sha256)}`, null, bytes),
    deckAsset: (agentId, sha256) => requestBytes(`${a(agentId)}/deck/assets/${encodeURIComponent(sha256)}`),
    putDeckPptx: (agentId, version, bytes, id) => putBytes<null>(`${a(agentId)}/${deckPath(id)}/versions/${version}/pptx`, null, bytes),
    getDocmosis: (agentId, version, id) => request<DocmosisResponse>("GET", `${a(agentId)}/${docmosisPath(id)}${qs({ version })}`),
    putDocmosis: (agentId, body, id) => request<DocmosisWritten>("PUT", `${a(agentId)}/${docmosisPath(id)}`, body),
    listDocmosis: (agentId) => request<DocmosisList>("GET", `${a(agentId)}/docmosis-templates`),
    createDocmosis: (agentId, body) => request<DocmosisWritten>("POST", `${a(agentId)}/docmosis-templates`, body),
    deleteDocmosis: (agentId, id) => request<null>("DELETE", `${a(agentId)}/docmosis-templates/${encodeURIComponent(id)}`),
    putDocmosisAsset: (agentId, sha256, bytes) => putBytes<DocmosisAssetResponse>(`${a(agentId)}/docmosis/assets/${encodeURIComponent(sha256)}`, null, bytes),
    docmosisAsset: (agentId, sha256) => requestBytes(`${a(agentId)}/docmosis/assets/${encodeURIComponent(sha256)}`),
    putDocmosisPdf: (agentId, version, revision, bytes, id) =>
      putBytes<null>(`${a(agentId)}/${docmosisPath(id)}/versions/${version}/pdf${qs({ revision })}`, null, bytes, PART_TIMEOUT_MS, "application/pdf"),
    getNotify: (agentId, version) => request<NotifyResponse>("GET", `${a(agentId)}/notify${qs({ version })}`),
    putNotify: (agentId, body) => request<NotifyWritten>("PUT", `${a(agentId)}/notify`, body),
    listNotify: (agentId) => request<NotifyList>("GET", `${a(agentId)}/notify-templates`),
    getNotifyById: (agentId, id, version) => request<NotifyResponse>("GET", `${a(agentId)}/notify-templates/${encodeURIComponent(id)}${qs({ version })}`),
    putNotifyById: (agentId, id, body) => request<NotifyWritten>("PUT", `${a(agentId)}/notify-templates/${encodeURIComponent(id)}`, body),
    createNotify: (agentId, body) => request<NotifyCreated>("POST", `${a(agentId)}/notify-templates`, body),
    deleteNotify: (agentId, id) => request<null>("DELETE", `${a(agentId)}/notify-templates/${encodeURIComponent(id)}`),
    getVideo: (agentId) => request<VideoResponse>("GET", `${a(agentId)}/video`),
    beginVideo: (agentId, body) => request<VideoBegun>("POST", `${a(agentId)}/video`, body),
    finishVideo: (agentId, videoId) => request<{ video_id: string }>("POST", `${a(agentId)}/video/${encodeURIComponent(videoId)}/complete`, {}),
    videoPosted: (agentId, videoId, issueKey) => request<null>("POST", `${a(agentId)}/video/${encodeURIComponent(videoId)}/posted`, { issue_key: issueKey }),
    postQuestion: (agentId, body, opts) => request<null>("POST", `${a(agentId)}/question`, body, opts),
    putJiraExport: (agentId, body) => request<null>("PUT", `${a(agentId)}/jira`, body),
    putGithubExport: (agentId, body) => request<null>("PUT", `${a(agentId)}/github`, body),
    putConfluenceExport: (agentId, body) => request<null>("PUT", `${a(agentId)}/confluence`, body),
    putLookup: (virtualId, lookupId, body) => request<null>("PUT", v(virtualId, `lookups/${encodeURIComponent(lookupId)}`), body),
    putWelsh: (virtualId, jobId, body) => request<null>("PUT", v(virtualId, `welsh/${encodeURIComponent(jobId)}`), body),
    putWelshFile: (virtualId, jobId, name, bytes) => putBytes<{ file_id: string }>(v(virtualId, `welsh/${encodeURIComponent(jobId)}/files`), name, bytes),
    welshFile: (virtualId, fileId) => requestBytes(v(virtualId, `welsh/files/${encodeURIComponent(fileId)}`)),
    putDocmosisIndex: (virtualId, requestId, body, options) =>
      request<null>("PUT", v(virtualId, `docmosis-library/${encodeURIComponent(requestId)}`), body, options),
    deckBuild: (virtualId, jobId) => request<DeckBuild>("GET", v(virtualId, `deck-builds/${encodeURIComponent(jobId)}`)),
    deckBuildAsset: (virtualId, jobId, sha256) => requestBytes(v(virtualId, `deck-builds/${encodeURIComponent(jobId)}/assets/${encodeURIComponent(sha256)}`)),
    putDeckBuild: (virtualId, jobId, answer) =>
      "pptx" in answer
        ? putBytes<null>(v(virtualId, `deck-builds/${encodeURIComponent(jobId)}`), null, answer.pptx)
        : request<null>("PUT", v(virtualId, `deck-builds/${encodeURIComponent(jobId)}`), { error: answer.error }),
    putPodJob: (virtualId, jobId, answer) => request<null>("PUT", v(virtualId, `pod-jobs/${encodeURIComponent(jobId)}`), answer),
    attachmentPart: (agentId, uploadId, index) => requestBytes(`${a(agentId)}/attachments/${encodeURIComponent(uploadId)}/parts/${index}`),
    attachmentFetched: (agentId, uploadId) => request<null>("POST", `${a(agentId)}/attachments/${encodeURIComponent(uploadId)}/fetched`),
    stream: (id, opts) => openStream(`${a(id)}/stream`, opts)
  };
}
