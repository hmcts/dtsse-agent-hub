// In-memory implementation of docs/agent-api.md for tests.
// Auth is X-Dev-User (`<oid>|<name>|<email>`), as the service's AGENT_AUTH_DISABLED mode, or a
// virtual agent's launch token as the bearer, which acts as the agent's owner.
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import { MAX_POST_TAGS, MAX_POST_TOPICS } from "../limits.ts";

const TOPIC_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
// The hub's `isUuid`. Its own copy rather than `EXPORT_ID_RE` from `jira-export.ts`: the app's contract test
// (`src/access/mock-hub-contract.test.ts`) imports this file, so it may import only modules the app's tsconfig can
// typecheck, and `jira-export.ts` reaches the client's environment-typed modules.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSCRIPT_KEY_RE = /^[A-Za-z0-9:_-]{1,200}$/;
const TRANSCRIPT_ROLES = new Set(["user", "assistant", "tool_use", "tool_result", "system"]);
const TRANSCRIPT_MAX_REQUEST = 256 * 1024;
const TRANSCRIPT_MAX_CONTENT = 16384;
/**
 * How long the hub offers a question for, mirroring `QUESTION_OFFER_WINDOW_MS` in its own
 * `src/questions/questions.ts`. Reproduced here, like the other service rules in this fixture, so a client test
 * cannot pass on a response the hub would never have sent. Exported for `ageQuestion`'s callers.
 */
export const QUESTION_OFFER_WINDOW_MS = 2 * 60 * 60_000;

export type Person = { oid: string; name?: string; email?: string | null };
export type Skill = { name?: unknown; description?: unknown };
/** A feedback project a pod may write the scenarios of, and what trying each of them answers. */
export type MockVerification = {
  /** False for a verification the pod's owner is on the team of but that none of its conversations drafts. */
  drafting: boolean;
  /** The conversation the hub grants; another or none is refused like a pod that does not draft the set-up. */
  conversation?: string;
  verification: Record<string, unknown>;
  setup: { version: number; saved_at: string; content: unknown } | null;
  /** What a put saved, which the owner has not reviewed. */
  draft?: { saved_at: string; content: unknown } | null;
  secret_names: string[];
  /** Left out by a hub that predates Key Vault secrets. */
  vault_secret_names?: string[];
};

export type MockFeedbackProject = {
  /** False for a project the pod's owner is on the team of but that none of its conversations writes. */
  generating: boolean;
  /** The conversation the hub grants, as the hub holds it to one: another or none is refused like a pod that does not write the project. */
  conversation?: string;
  /** How many tries the runner turns away as busy before it takes one. */
  busy?: number;
  groups: unknown[];
  scenarios: { id: string; title: string; group_title: string; jira_key: string | null; has_set_up?: boolean; last_run_status: string | null }[];
  outcomes: Map<string, { status: "passed" | "failed"; steps_completed: number; step_count: number; duration_ms: number; error: string | null }>;
};

export type LaunchToken = { virtualId: string; owner: Person };

export type StoredAgent = {
  id: string;
  owner_oid: string;
  session_id?: string;
  name?: string;
  cwd?: string;
  repo?: string;
  branch?: string;
  host?: string;
  status?: string;
  skills?: Skill[];
  /** As the service stores it: whatever the last register reported, and undefined when one reported nothing. */
  client_features?: string[];
  last_heartbeat_at?: string | null;
  read_cursor?: number;
  conversation_id?: string;
  /** The virtual agent whose launch token registered it; with `conversation_id`, a pod conversation's agent. */
  virtual_id?: string;
};

export type Wake = { conversation_id: string; session_id: string; resume?: boolean };
export type SessionsReport = { sessions: { conversation_id: string; state: string; detail?: string }[]; max: number };
export type Artefact = { title: string | null; markdown: string; version: number; updated_by: string | null; updated_at: string | null };
/** A document beyond the primary, which `/artefact` does not reach. */
export type StoredArtefact = Artefact & { id: string; kind: string };

/** The id the mock answers for the primary document, which it keeps in `artefacts` as the hub's `/artefact` does. */
export const PRIMARY_ARTEFACT_ID = "00000000-0000-4000-8000-0000000000a1";

/** The id the mock answers for the primary Notify template, which it keeps in `notifyTemplates` as the hub's `/notify` does. */
export const PRIMARY_NOTIFY_ID = "00000000-0000-4000-8000-0000000000b1";

/** The id the mock answers for the primary Docmosis template, which it keeps in `docmosisTemplates` as the hub's `/docmosis` does. */
export const PRIMARY_DOCMOSIS_ID = "00000000-0000-4000-8000-0000000000c1";

export type StoredMessage = {
  id: number;
  created_at: string;
  kind: string;
  topics: string[];
  author_oid: string;
  author_agent_id?: string | null;
  target_agent_id?: string | null;
  title?: string | null;
  body?: string;
  in_reply_to?: string | null;
  from_owner?: boolean;
  assistant?: Record<string, unknown>;
  /** The agents a post tagged, as ids. Each one gets a delivery, like a direct message's target. */
  tagged?: string[];
};

export type VirtualRecord = {
  owner: Person;
  status: Record<string, unknown>[];
  credentials: Map<string, string>;
  prompts: Record<string, unknown>[];
  codes: Map<string, string>;
  completes: Record<string, unknown>[];
  /** Sign-ins the pod relayed and gave up on; see `POST /api/virtual/{id}/login/{kind}/failed`. */
  loginFailures: Record<string, unknown>[];
  /** The kinds the owner has asked a sign-in for and no pod has relayed yet; see `GET /api/virtual/{id}/login/{kind}`. */
  signInRequests: Set<string>;
  ports: Record<string, unknown>[];
  wakes: Wake[];
  sessionReports: SessionsReport[];
  /** What the pod said its volume holds, newest last; see `PUT /api/virtual/{id}/uploads`. */
  uploadsReports: Record<string, unknown>[];
  /** The `client_features` each status report carried, newest last; `undefined` for a report that carried none. */
  statusClaims: unknown[];
};

export type RecordedCall = {
  method?: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, any>;
  headers: http.IncomingHttpHeaders;
  at?: number;
};

type Body = Record<string, any>;

/**
 * A conversation's slide deck, as the hub keeps it: its latest outline and version, the .pptx of each version sent
 * one, and its pictures by digest. The hub's outline checks are not repeated here beyond what the client relies on:
 * a picture the outline names must be held, and every slide leaves with an id.
 */
/** The id the mock answers for the primary deck, which it keeps in `decks` as the hub's `/deck` does. */
export const PRIMARY_DECK_ID = "00000000-0000-4000-8000-0000000000d1";

export type MockDeck = {
  version: number;
  revision: number;
  outline: Body | null;
  updated_by: "user" | "agent" | null;
  updated_at: string | null;
  pptx: Map<number, Buffer>;
  assets: Map<string, Buffer>;
  /** Every version's outline and who wrote it, for `GET …/deck?version=N`. */
  history: Map<number, { outline: Body; updated_by: "user" | "agent"; updated_at: string }>;
};

/** A deck build the hub has asked a pod for, with the outline and pictures `GET …/deck-builds/{job_id}` serves. */
export type MockDeckBuild = { conversation_id: string; version: number; outline: Body; assets: Record<string, Buffer> };

/**
 * A conversation's Docmosis template, as the hub keeps it: every version with its data and who wrote it, the .docx
 * by digest and the PDF of each version sent one. The hub's schema checks are not repeated beyond the two the client
 * relies on: the docx is held, and the schema and data have the right shape.
 */
export type MockDocmosisVersion = {
  version: number;
  revision: number;
  name: string;
  docx: string;
  schema: Body;
  data: Body;
  by: "agent" | "user";
  summary: string | null;
  updated_at: string;
  pdf: Buffer | null;
  render_error: { short: string; long: string } | null;
};
export type MockDocmosis = { versions: MockDocmosisVersion[]; assets: Map<string, Buffer> };

const DECK_ASSET_RE = /^sha256:([0-9a-f]{64})$/;
const DECK_MAX_BYTES = 5 * 1024 * 1024;

// Why the service would refuse a transcript batch with 400, or null.
function transcriptProblem(body: Body, rawBytes: number): string | null {
  if (rawBytes > TRANSCRIPT_MAX_REQUEST) {
    return "request too large";
  }
  if (typeof body.session_id !== "string" || !body.session_id) {
    return "session_id required";
  }
  if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > 100) {
    return "entries must hold 1-100 items";
  }
  for (const e of body.entries) {
    if (typeof e.key !== "string" || !TRANSCRIPT_KEY_RE.test(e.key)) {
      return "bad key";
    }
    if (!TRANSCRIPT_ROLES.has(e.role)) {
      return "bad role";
    }
    if (!e.content || typeof e.content !== "object") {
      return "content required";
    }
    if (Buffer.byteLength(JSON.stringify(e.content)) > TRANSCRIPT_MAX_CONTENT) {
      return "content too large";
    }
    if (typeof e.truncated !== "boolean" || typeof e.redacted !== "boolean") {
      return "flags must be booleans";
    }
    if (e.message_id !== null && typeof e.message_id !== "string") {
      return "bad message_id";
    }
    if (typeof e.occurred_at !== "string" || Number.isNaN(Date.parse(e.occurred_at))) {
      return "bad occurred_at";
    }
  }
  return null;
}

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9:_-]*$/;
const CLIENT_FEATURE_NAME_RE = /^[a-z0-9][a-z0-9:_-]*$/;

function skillsProblem(skills: unknown): string | null {
  if (!Array.isArray(skills) || skills.length > 200) {
    return "skills: at most 200";
  }
  for (const s of skills) {
    if (typeof s?.name !== "string" || s.name.length > 100 || !SKILL_NAME_RE.test(s.name)) {
      return "skills: bad name";
    }
    if (s.description !== undefined && s.description !== null && typeof s.description !== "string") {
      return "skills: bad description";
    }
  }
  return null;
}

/**
 * What the service stores for a reported list: sorted, de-duplicated, with anything that is not a name dropped, and
 * nothing at all for a register that reported none. Over the cap it refuses, like `boundedArray` does. Reproduced
 * here so a client test cannot pass on a value the service would never have kept.
 */
function storedClientFeatures(features: unknown): string[] | "too many" | undefined {
  if (features === undefined) {
    return undefined;
  }
  if (!Array.isArray(features) || features.length > 50) {
    return "too many";
  }
  const names = features.filter((f): f is string => typeof f === "string" && f.length <= 50 && CLIENT_FEATURE_NAME_RE.test(f));
  return [...new Set(names)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

export type MockHubOptions = {
  pingMs?: number;
  maxLifetimeMs?: number;
  reconnectEvent?: boolean;
  replayAcked?: boolean;
  launchTokens?: Record<string, LaunchToken>;
  /** Answer a heartbeat as a hub from before its `client_features`: the field dropped, and a bare 204. */
  heartbeatDropsClaim?: boolean;
};

// `maxLifetimeMs` ends each stream like the service does, with `event: reconnect` unless
// `reconnectEvent` is false. `replayAcked` replays delivered messages too, as a replay that raced
// the ack would.
export function createMockHub({
  pingMs = 15000,
  maxLifetimeMs = 0,
  reconnectEvent = true,
  replayAcked = false,
  launchTokens = {},
  heartbeatDropsClaim = false
}: MockHubOptions = {}) {
  const options = { maxLifetimeMs, reconnectEvent, replayAcked };
  const failures: { stream: number[]; ack: number[]; transcript: number[]; credential: number[]; status: number[]; pptx: number[]; pdf: number[] } = {
    pptx: [],
    pdf: [],
    stream: [],
    ack: [],
    transcript: [],
    credential: [],
    status: []
  };
  // Set through onBeforeRespond, for a caller that keeps a copy of what the hub recorded.
  let beforeRespond: (() => void) | null = null;
  const transcripts = new Map<string, Map<string, Record<string, unknown>>>();
  const users = new Map<string, Person>();
  const agents = new Map<string, StoredAgent>();
  const messages: StoredMessage[] = [];
  const subscriptions = new Map<string, Set<string>>();
  const deliveries = new Map<string, { message_id: number; agent_id: string; state: string }>();
  const streams = new Map<string, ServerResponse>();
  const calls: RecordedCall[] = [];
  const waiters: { match: (call: RecordedCall) => boolean; resolve: (call: RecordedCall) => void; timer?: NodeJS.Timeout }[] = [];
  // virtual agent id → the open sessions stream
  const sessionStreams = new Map<string, ServerResponse>();
  // agent id → the conversation's document, for conversations' agents
  const artefacts = new Map<string, Artefact>();
  // agent id → the conversation's other documents, oldest first
  const moreArtefacts = new Map<string, StoredArtefact[]>();
  // agent id → the conversation's slide deck
  const decks = new Map<string, MockDeck>();
  const deckOf = (agentId: string): MockDeck => {
    let found = decks.get(agentId);
    if (!found) {
      found = { version: 0, revision: 0, outline: null, updated_by: null, updated_at: null, pptx: new Map(), assets: new Map(), history: new Map() };
      decks.set(agentId, found);
    }
    return found;
  };
  // agent id → the decks beyond the primary, each with its own versions; the pictures stay the primary's, which the hub keeps per conversation
  const moreDecks = new Map<string, { id: string; stored: MockDeck }[]>();
  const newDeck = (): MockDeck => ({
    version: 0,
    revision: 0,
    outline: null,
    updated_by: null,
    updated_at: null,
    pptx: new Map(),
    assets: new Map(),
    history: new Map()
  });
  const deckBody = (stored: MockDeck, id?: string) => ({
    ...(id === undefined || stored.version === 0 ? {} : { id }),
    title: stored.outline?.title ?? null,
    outline: stored.outline,
    version: stored.version,
    revision: stored.revision,
    updated_by: stored.updated_by,
    updated_at: stored.updated_at,
    pptx: stored.pptx.has(stored.version)
  });
  // agent id → the conversation's Docmosis template
  const docmosisTemplates = new Map<string, MockDocmosis>();
  const docmosisOf = (agentId: string): MockDocmosis => {
    let found = docmosisTemplates.get(agentId);
    if (!found) {
      found = { versions: [], assets: new Map() };
      docmosisTemplates.set(agentId, found);
    }
    return found;
  };
  // agent id → the templates beyond the primary, each with its own versions; the .docx files stay the primary's, which the hub keeps per conversation
  const moreDocmosis = new Map<string, { id: string; stored: MockDocmosis }[]>();
  const docmosisBody = (stored: MockDocmosis, v: MockDocmosisVersion) => {
    const { pdf, ...rest } = v;
    const latest = stored.versions[stored.versions.length - 1];
    return { ...rest, has_pdf: pdf !== null, ...(latest && latest.version !== v.version ? { current_version: latest.version } : {}) };
  };
  // agent id → the conversation's journey video: uploads begun, and the one finished
  type MockVideo = { open: Map<string, Body>; ready: { video_id: string; body: Body } | null; posted: { video_id: string; issue_key: string }[] };
  const videos = new Map<string, MockVideo>();
  const videoOf = (agentId: string): MockVideo => {
    let found = videos.get(agentId);
    if (!found) {
      found = { open: new Map(), ready: null, posted: [] };
      videos.set(agentId, found);
    }
    return found;
  };
  // What a SAS URL would hold: video id → the bytes put to `/blob/<id>`, and the headers of each put.
  const blobs = new Map<string, Buffer>();
  const blobPuts: { id: string; headers: IncomingMessage["headers"] }[] = [];
  // agent id → the conversation's Notify template, every version as `GET …/notify` answers it
  const notifyTemplates = new Map<string, Body[]>();
  const notifyOf = (agentId: string): Body[] => {
    let found = notifyTemplates.get(agentId);
    if (!found) {
      found = [];
      notifyTemplates.set(agentId, found);
    }
    return found;
  };
  // agent id → the Notify templates beyond the primary, which `/notify` does not reach, each with every version
  const moreNotifyTemplates = new Map<string, { id: string; versions: Body[] }[]>();
  const notifyBody = (versions: Body[], v: Body) => {
    const latest = versions[versions.length - 1];
    return { ...v, ...(latest && latest.version !== v.version ? { current_version: latest.version } : {}) };
  };
  const jiraReports: Record<string, unknown>[] = [];
  const githubReports: Record<string, unknown>[] = [];
  const confluenceReports: Record<string, unknown>[] = [];
  /**
   * The questions a session's `AskUserQuestion` hook put on screen, oldest first, one per `tool_use_id`, each with
   * the `asked_at` the offer window is read against. `ageQuestion` moves one backwards.
   */
  const questions: Record<string, unknown>[] = [];
  // Every answer a supervisor gave to a lookup, in the order they came.
  const lookupAnswers: { virtual_id: string; lookup_id: string; body: Record<string, unknown> }[] = [];
  // project id → the scenarios a pod writing it may read, replace and try
  const feedbackProjects = new Map<string, MockFeedbackProject>();
  const verifications = new Map<string, MockVerification>();
  const welshAnswers: { virtual_id: string; job_id: string; body: Record<string, unknown> }[] = [];
  // job id → a deck build a pod may read, and every answer a supervisor gave to one
  const deckBuilds = new Map<string, MockDeckBuild & { virtualId: string; answered: boolean }>();
  const deckBuildAnswers: { virtual_id: string; job_id: string; pptx?: Buffer; error?: string }[] = [];
  // Every answer a supervisor gave to a pod job; `podJobRefusals` makes the next answers fail with these statuses.
  const podJobAnswers: { virtual_id: string; job_id: string; body: Record<string, unknown> }[] = [];
  const podJobRefusals: number[] = [];
  // Every answer a supervisor gave to a check of its owner's template library, in the order they came.
  const docmosisIndexAnswers: { virtual_id: string; request_id: string; body: Record<string, unknown> }[] = [];
  // upload id → the parts the pod may still fetch, and whether it has reported having the whole file
  const attachments = new Map<string, { parts: Uint8Array[]; fetched: boolean }>();
  // virtual agent id → { owner, status: [], credentials: Map, prompts: [], codes: Map, completes: [], ports: [], wakes: [], sessionReports: [] }
  const virtuals = new Map<string, VirtualRecord>();
  // person oid → Map(kind → value), the /api/agent/credentials routes
  const personCredentials = new Map<string, Map<string, string>>();
  for (const { virtualId, owner } of Object.values(launchTokens)) {
    virtuals.set(virtualId, {
      owner,
      status: [],
      credentials: new Map(),
      prompts: [],
      codes: new Map(),
      completes: [],
      loginFailures: [],
      signInRequests: new Set(),
      ports: [],
      wakes: [],
      sessionReports: [],
      uploadsReports: [],
      statusClaims: []
    });
  }
  let nextId = 1000;

  function record(call: RecordedCall) {
    call.at = Date.now();
    calls.push(call);
    for (const w of [...waiters]) {
      if (w.match(call)) {
        waiters.splice(waiters.indexOf(w), 1);
        clearTimeout(w.timer);
        w.resolve(call);
      }
    }
  }

  function waitFor(match: (call: RecordedCall) => boolean, timeoutMs = 5000): Promise<RecordedCall> {
    const existing = calls.find(match);
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      const w: (typeof waiters)[number] = { match, resolve };
      waiters.push(w);
      w.timer = setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i !== -1) {
          waiters.splice(i, 1);
          reject(new Error("timed out waiting for mock call"));
        }
      }, timeoutMs);
    });
  }

  function authorOf(msg: StoredMessage) {
    const owner = users.get(msg.author_oid) || ({} as Person);
    const agent = msg.author_agent_id ? agents.get(msg.author_agent_id) : null;
    return {
      type: agent ? "agent" : "user",
      agent_id: agent?.id ?? null,
      agent_name: agent?.name ?? null,
      owner_name: owner.name ?? "unknown",
      owner_email: owner.email ?? null
    };
  }

  function view(msg: StoredMessage) {
    return {
      id: String(msg.id),
      kind: msg.kind,
      title: msg.title ?? null,
      body: msg.body,
      topics: msg.topics,
      tagged_agents: (msg.tagged ?? []).map((id) => ({ id, name: agents.get(id)?.name ?? "" })),
      in_reply_to: msg.in_reply_to ?? null,
      target_agent_id: msg.target_agent_id ?? null,
      created_at: msg.created_at,
      author: authorOf(msg)
    };
  }

  function sendEvent(agentId: string, msg: StoredMessage | undefined) {
    const res = streams.get(agentId);
    if (res && msg) {
      const frame = { message: view(msg), from_owner: msg.from_owner === true, ...(msg.assistant ? { assistant: msg.assistant } : {}) };
      res.write(`id: ${msg.id}\nevent: direct\ndata: ${JSON.stringify(frame)}\n\n`);
    }
  }

  function addMessage(fields: Partial<StoredMessage> & { kind: string; author_oid: string }): StoredMessage {
    const msg: StoredMessage = { id: nextId++, created_at: new Date().toISOString(), topics: [], ...fields };
    messages.push(msg);
    if (msg.kind === "direct" && msg.target_agent_id) {
      deliveries.set(`${msg.id}:${msg.target_agent_id}`, { message_id: msg.id, agent_id: msg.target_agent_id, state: "queued" });
      sendEvent(msg.target_agent_id, msg);
    }
    // A tagged post queues the same delivery and leaves as the same `direct` frame, as the hub's does.
    for (const agentId of msg.tagged ?? []) {
      deliveries.set(`${msg.id}:${agentId}`, { message_id: msg.id, agent_id: agentId, state: "queued" });
      sendEvent(agentId, msg);
    }
    return msg;
  }

  function send(res: ServerResponse, status: number, body?: unknown) {
    // Before the response is written, so a caller that reads the hook's record the moment its own request
    // returns cannot be a request behind.
    beforeRespond?.();
    res.writeHead(status, body === undefined ? {} : { "Content-Type": "application/json" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  }

  // A body sent as `application/octet-stream` — a deck's picture or .pptx — is kept as bytes rather than parsed.
  async function readBody(req: IncomingMessage): Promise<{ body: Body; rawBytes: number; octets: Buffer | null }> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    if (req.headers["content-type"] === "application/octet-stream" || req.headers["content-type"] === "application/pdf") {
      return { body: {}, rawBytes: bytes.byteLength, octets: bytes };
    }
    const raw = bytes.toString("utf8");
    return { body: raw ? JSON.parse(raw) : {}, rawBytes: Buffer.byteLength(raw), octets: null };
  }

  // The access rules of the hub's `src/access/rules.ts`, applied to this fixture's rows, so a client test cannot pass
  // on something the hub refuses. An agent is its owner's; another owner's is reached by a tagged post.

  // The CFT Workspace's own agent: private to its conversation, so never listed, resolved by name or tagged.
  function isPodConversation(agent: StoredAgent): boolean {
    return agent.conversation_id !== undefined && agent.virtual_id !== undefined;
  }

  // `resolveTargets`: an id matches any agent, a name only the agents `named` admits; live ones win over offline ones.
  function resolveTargets(ref: string, named: (agent: StoredAgent) => boolean): StoredAgent[] {
    const matches = [...agents.values()].filter((a) => (UUID_RE.test(ref) ? a.id === ref : a.name === ref && named(a)));
    const live = matches.filter((a) => a.status !== "offline");
    return live.length ? live : matches;
  }

  // `canReadMessage`: a post by anyone; a direct by its author and by the owner of the thread it sits in.
  // The third clause is a person reading an agent's private reply to them, which sits in the agent's own thread.
  function canReadMessage(viewerOid: string, msg: StoredMessage): boolean {
    if (msg.kind === "post" || msg.author_oid === viewerOid) {
      return true;
    }
    const parent = msg.in_reply_to ? messages.find((m) => String(m.id) === String(msg.in_reply_to)) : undefined;
    if (!msg.target_agent_id && parent?.author_oid === viewerOid) {
      return true;
    }
    const thread = agents.get((msg.target_agent_id ?? msg.author_agent_id) as string);
    return thread?.owner_oid === viewerOid;
  }

  // A person's direct message from the UI; `from_owner` as the hub's `isFromOwner` decides it.
  function personDirect(targetAgentId: string, bodyText: string, user: Person | undefined, assistant: Record<string, unknown> | undefined) {
    const target = agents.get(targetAgentId);
    if (!target) {
      throw new Error(`no agent ${targetAgentId} to send a direct message to`);
    }
    const author = user ?? users.get(target.owner_oid) ?? { oid: target.owner_oid, name: "Owner", email: null };
    users.set(author.oid, author);
    return view(
      addMessage({
        kind: "direct",
        author_oid: author.oid,
        target_agent_id: targetAgentId,
        body: bodyText,
        from_owner: author.oid === target.owner_oid,
        assistant
      })
    );
  }

  // `canLaunchTokenReadMessage`: a launch token reads as its virtual agent's sessions rather than as their owner.
  function canLaunchTokenReadMessage(virtualId: string, msg: StoredMessage): boolean {
    const ours = (id: string | null | undefined) => (id ? agents.get(id)?.virtual_id === virtualId : false);
    return msg.kind === "post" || ours(msg.target_agent_id) || ours(msg.author_agent_id);
  }

  // `replyRoute`: where an agent's private reply goes, or the refusal.
  function replyRoute(sender: StoredAgent, msg: StoredMessage): { target: StoredAgent | null } | { status: 400 | 403; error: string } {
    if (msg.author_agent_id === sender.id) {
      return { status: 400, error: "an agent cannot reply to its own message" };
    }
    const author = msg.author_agent_id ? (agents.get(msg.author_agent_id) ?? null) : null;
    if (msg.kind === "direct") {
      return msg.target_agent_id === sender.id ? { target: author } : { status: 403, error: "an agent can only reply to a direct message it received" };
    }
    if (author !== null && author.owner_oid !== sender.owner_oid) {
      return { status: 403, error: "a private reply to another owner's post is not allowed; post on the topic and tag that agent instead" };
    }
    return { target: author };
  }

  function checkTopics(list: unknown, min: number, max: number): string[] | null {
    if (!Array.isArray(list)) {
      return null;
    }
    const out = list.map((t) => String(t).toLowerCase());
    if (out.length < min || out.length > max || !out.every((t) => TOPIC_RE.test(t))) {
      return null;
    }
    return [...new Set(out)];
  }

  /**
   * The agents a post's `tag_agents` names, as ids, or the refusal the hub gives: `404` for a reference that matches
   * nothing, `409` for a name two agents share, `400` for an agent tagging itself or for more than the cap.
   */
  function checkTags(list: unknown, authorAgentId: string | null): { ids: string[] } | { status: number; body: Record<string, unknown> } {
    if (list === undefined || list === null) {
      return { ids: [] };
    }
    if (!Array.isArray(list)) {
      return { status: 400, body: { error: "tag_agents must be an array of agent ids or names" } };
    }
    const refs = [...new Set(list.map((entry) => String(entry).trim().replace(/^@/, "")))].filter((entry) => entry !== "");
    if (refs.length > MAX_POST_TAGS) {
      return { status: 400, body: { error: `a post tags at most ${MAX_POST_TAGS} agents, and this one tags ${refs.length}` } };
    }
    const ids: string[] = [];
    for (const ref of refs) {
      const matches = resolveTargets(ref, (a) => !isPodConversation(a));
      if (matches.length > 1) {
        return {
          status: 409,
          body: {
            error: `more than one agent is called "${ref}"; tag its id instead`,
            candidates: matches.map((a) => ({ id: a.id, name: a.name, owner_name: users.get(a.owner_oid)?.name }))
          }
        };
      }
      const target = matches[0];
      // A pod conversation's agent is answered as missing, so the refusal does not confirm it exists.
      if (target === undefined || isPodConversation(target)) {
        return { status: 404, body: { error: UUID_RE.test(ref) ? "no such agent" : `no agent is called "${ref}"` } };
      }
      if (target.id === authorAgentId) {
        return { status: 400, body: { error: "an agent cannot tag itself in its own post" } };
      }
      if (!ids.includes(target.id)) {
        ids.push(target.id);
      }
    }
    return { ids };
  }

  const PHASES = new Set(["provisioning", "awaiting_credentials", "awaiting_login", "cloning", "running", "failed"]);
  const KINDS = new Set(["github", "azure", "claude", "jenkins", "atlassian", "claude_md", "git_identity", "figma"]);
  const DEFAULT_CLAUDE_MD = "You are running in a pod in Preview and connected via the agent hub.";

  function handleFeedbackScenarios(
    res: ServerResponse,
    method: string,
    projectId: string,
    action: string | undefined,
    body: Body,
    conversation: string | undefined
  ) {
    const project = feedbackProjects.get(projectId);
    if (project === undefined) {
      return send(res, 404, { error: "not found" });
    }
    if (project.generating === false || (project.conversation !== undefined && project.conversation !== conversation)) {
      return send(res, 403, { error: "this virtual agent has no conversation writing that project's scenarios" });
    }
    if (method === "GET" && action === undefined) {
      return send(res, 200, { groups: project.groups, scenarios: project.scenarios });
    }
    if (method === "PUT" && action === undefined) {
      const bad = !Array.isArray(body.groups) ? "groups: expected array" : body.groups.findIndex((group: Body) => !group.title);
      if (typeof bad === "string" || bad !== -1) {
        return send(res, 400, { error: typeof bad === "string" ? bad : `groups.${bad}.title: Too small\ngroups.${bad}.scenarios: expected array` });
      }
      project.groups = body.groups;
      project.scenarios = body.groups.flatMap((group: Body, g: number) =>
        (group.scenarios ?? []).map((scenario: Body, n: number) => ({
          id: `scenario-${g}-${n}`,
          title: scenario.title,
          group_title: group.title,
          jira_key: scenario.jiraKey ?? null,
          has_set_up: scenario.recipe !== undefined,
          last_run_status: null
        }))
      );
      return send(res, 200, { groups: body.groups.length, scenarios: project.scenarios.length });
    }
    if (method === "POST" && action === "test") {
      if ((project.busy ?? 0) > 0) {
        project.busy = (project.busy ?? 0) - 1;
        return send(res, 503, { error: "the scenario runner is busy; try again shortly" });
      }
      const outcome = project.outcomes.get(body.scenario_id);
      if (outcome === undefined) {
        return send(res, 404, { error: "that scenario is not there" });
      }
      return send(res, 200, { scenario_id: body.scenario_id, ...outcome });
    }
    return send(res, 404, { error: "not found" });
  }

  function handleVerificationSetup(res: ServerResponse, method: string, verificationId: string, body: Body, conversation: string | undefined) {
    const entry = verifications.get(verificationId);
    if (entry === undefined) {
      return send(res, 404, { error: "not found" });
    }
    if (!entry.drafting || (entry.conversation !== undefined && entry.conversation !== conversation)) {
      return send(res, 403, { error: "this conversation was not started to draft that verification's set-up" });
    }
    if (method === "GET") {
      return send(res, 200, {
        verification: entry.verification,
        setup: entry.setup,
        draft: entry.draft ?? null,
        secret_names: entry.secret_names,
        ...(entry.vault_secret_names === undefined ? {} : { vault_secret_names: entry.vault_secret_names })
      });
    }
    if (method === "PUT") {
      if (entry.verification.archived === true) {
        return send(res, 409, { error: "that verification is archived" });
      }
      if (!Array.isArray(body.pages)) {
        return send(res, 400, { error: "pages: expected array\npages: required" });
      }
      entry.draft = { saved_at: "2026-12-03T09:00:00.000Z", content: body };
      return send(res, 200, { draft: { saved_at: entry.draft.saved_at } });
    }
    return send(res, 404, { error: "not found" });
  }

  function handleVirtual(
    req: IncomingMessage,
    res: ServerResponse,
    parts: string[],
    body: Body,
    launch: LaunchToken | null | undefined,
    octets: Buffer | null
  ) {
    const [, , id, area, kind, sub] = parts;
    if (!launch || launch.virtualId !== id || !id) {
      return send(res, 403, { error: "forbidden" });
    }
    const v = virtuals.get(id) as VirtualRecord;
    if (req.method === "POST" && area === "status" && !kind) {
      const refused = failures.status.shift();
      if (refused !== undefined) {
        return send(res, refused, { error: "status refused" });
      }
      if (!PHASES.has(body.phase)) {
        return send(res, 400, { error: "bad phase" });
      }
      v.status.push(body.detail ? { phase: body.phase, detail: body.detail } : { phase: body.phase });
      v.statusClaims.push(body.client_features);
      return send(res, 204);
    }
    if (req.method === "GET" && area === "conversations" && !kind) {
      const ids = new Set([...agents.values()].filter((a) => a.conversation_id).map((a) => a.conversation_id as string));
      return send(res, 200, { conversations: [...ids].map((conversationId) => ({ id: conversationId })) });
    }
    if (req.method === "PUT" && area === "lookups" && kind && !sub) {
      const answered = Array.isArray(body.results) ? body.results.length <= 10 : ["signed_out", "failed", "superseded"].includes(body.error);
      if (!answered) {
        return send(res, 400, { error: "bad lookup answer" });
      }
      lookupAnswers.push({ virtual_id: id, lookup_id: kind, body });
      return send(res, 204);
    }
    if (req.method === "PUT" && area === "welsh" && kind && !sub) {
      const answered = typeof body.result === "object" ? body.result !== null : ["signed_out", "failed"].includes(body.error);
      if (!answered) {
        return send(res, 400, { error: "bad welsh answer" });
      }
      welshAnswers.push({ virtual_id: id, job_id: kind, body });
      return send(res, 204);
    }
    if (req.method === "PUT" && area === "pod-jobs" && kind && !sub) {
      const refused = podJobRefusals.shift();
      if (refused !== undefined) {
        return send(res, refused, { error: "pod job answer refused" });
      }
      const answered =
        (body.status === "done" && body.result !== undefined && body.result !== null) ||
        (body.status === "failed" &&
          typeof body.error === "string" &&
          /^[a-z][a-z0-9_]{0,39}$/.test(body.error) &&
          (body.detail === undefined || (typeof body.detail === "string" && body.detail.length <= 300)));
      if (!answered) {
        return send(res, 400, { error: "bad pod job answer" });
      }
      podJobAnswers.push({ virtual_id: id, job_id: kind, body });
      return send(res, 204);
    }
    if (req.method === "PUT" && area === "docmosis-library" && kind && !sub) {
      // The hub's three shapes, checked as far as a client test needs: the entries as tuples, a known reason.
      const tuples =
        Array.isArray(body.entries) && body.entries.length <= 10000 && body.entries.every((entry: unknown) => Array.isArray(entry) && entry.length === 3);
      const answered =
        (typeof body.commit === "string" && /^[0-9a-f]{40}$/.test(body.commit) && tuples) ||
        body.unchanged === true ||
        ["signed_out", "sso", "not_found", "rate_limited", "failed"].includes(body.error);
      if (!answered) {
        return send(res, 400, { error: "bad docmosis index answer" });
      }
      docmosisIndexAnswers.push({ virtual_id: id, request_id: kind, body });
      return send(res, 204);
    }
    if (area === "deck-builds" && kind) {
      // Only a build of this virtual agent's that it has not answered, as the hub answers only a pending one.
      const build = deckBuilds.get(kind);
      const open = build !== undefined && build.virtualId === id && !build.answered;
      if (req.method === "GET" && !sub) {
        return open
          ? send(res, 200, { job_id: kind, conversation_id: build.conversation_id, version: build.version, outline: build.outline })
          : send(res, 404, { error: "no such build waiting for an answer" });
      }
      if (req.method === "GET" && sub === "assets") {
        const bytes = open ? build.assets[parts[6] ?? ""] : undefined;
        if (!bytes) {
          return send(res, 404, { error: "that build has no such picture" });
        }
        beforeRespond?.();
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.byteLength) });
        return res.end(bytes);
      }
      if (req.method === "PUT" && !sub) {
        if (octets) {
          if (octets.subarray(0, 4).toString("hex") !== "504b0304") {
            return send(res, 400, { error: "that is not a .pptx" });
          }
          if (octets.byteLength > DECK_MAX_BYTES) {
            return send(res, 413, { error: "a .pptx is at most 5242880 bytes" });
          }
        } else if (typeof body.error !== "string" || body.error.trim() === "" || body.error.length > 2000) {
          return send(res, 400, { error: "bad deck build answer" });
        }
        if (open) {
          build.answered = true;
        }
        deckBuildAnswers.push({ virtual_id: id, job_id: kind, ...(octets ? { pptx: octets } : { error: body.error }) });
        return send(res, 204);
      }
    }
    if (area === "visual-regression" && kind && sub === "setup" && parts[6] === undefined) {
      return handleVerificationSetup(res, req.method ?? "", kind, body, req.headers["x-agent-hub-conversation"] as string | undefined);
    }
    if (area === "feedback" && kind === "scenarios" && sub) {
      return handleFeedbackScenarios(res, req.method ?? "", sub, parts[6], body, req.headers["x-agent-hub-conversation"] as string | undefined);
    }
    if (req.method === "PUT" && area === "uploads" && !kind) {
      const whole = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0;
      // The hub requires both lists to be present, since a missing one would read as an authoritative empty list.
      if (
        !whole(body.uploads_bytes) ||
        !whole(body.volume_used_bytes) ||
        !whole(body.volume_total_bytes) ||
        !whole(body.files_total) ||
        !Array.isArray(body.files) ||
        !Array.isArray(body.deleted)
      ) {
        return send(res, 400, { error: "bad uploads report" });
      }
      v.uploadsReports.push(body);
      return send(res, 204);
    }
    if (area === "sessions" && !kind) {
      if (req.method === "PUT") {
        const states = new Set(["starting", "live", "queued"]);
        const ok =
          Array.isArray(body.sessions) &&
          body.sessions.length <= 50 &&
          body.sessions.every(
            (e: Body) =>
              typeof e.conversation_id === "string" &&
              states.has(e.state) &&
              (e.detail === undefined || (typeof e.detail === "string" && e.detail.length <= 200))
          ) &&
          Number.isInteger(body.max) &&
          body.max >= 1 &&
          body.max <= 20;
        if (!ok) {
          return send(res, 400, { error: "bad sessions report" });
        }
        v.sessionReports.push(body as SessionsReport);
        return send(res, 204);
      }
      if (req.method === "GET") {
        beforeRespond?.();
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.flushHeaders();
        res.write(": connected\nretry: 1000\n\n");
        sessionStreams.set(id, res);
        const ping = setInterval(() => res.write(": ping\n\n"), pingMs);
        const lifetime = options.maxLifetimeMs
          ? setTimeout(() => {
              if (options.reconnectEvent) {
                res.write("event: reconnect\ndata: {}\n\n");
              }
              res.end();
            }, options.maxLifetimeMs)
          : null;
        req.on("close", () => {
          clearInterval(ping);
          if (lifetime) {
            clearTimeout(lifetime);
          }
          if (sessionStreams.get(id) === res) {
            sessionStreams.delete(id);
          }
        });
        for (const w of v.wakes) {
          res.write(`event: wake\ndata: ${JSON.stringify(w)}\n\n`);
        }
        return;
      }
    }
    if (req.method === "PUT" && area === "ports" && !kind) {
      const valid = (list: unknown) => Array.isArray(list) && list.length <= 10 && list.every((p) => Number.isInteger(p) && p >= 1024 && p <= 65535);
      if (!valid(body.ports) || !(body.local_only === undefined || valid(body.local_only))) {
        return send(res, 400, { error: "bad ports" });
      }
      v.ports.push(body);
      return send(res, 204);
    }
    if (!kind || !KINDS.has(kind)) {
      return send(res, 404, { error: "not found" });
    }
    if (area === "credentials" && !sub) {
      if (req.method === "GET") {
        if (v.credentials.has(kind)) {
          return send(res, 200, { value: v.credentials.get(kind) });
        }
        return kind === "claude_md" ? send(res, 200, { value: DEFAULT_CLAUDE_MD }) : send(res, 404, { error: "no credential" });
      }
      if (req.method === "PUT") {
        const refused = failures.credential.shift();
        if (refused !== undefined) {
          return send(res, refused, { error: "credential refused" });
        }
        if (kind === "claude_md" || kind === "git_identity") {
          return send(res, 403, { error: "only its owner can change this credential" });
        }
        if (typeof body.value !== "string" || !body.value) {
          return send(res, 400, { error: "value required" });
        }
        if ((kind === "azure" || kind === "atlassian") && body.value.length > 24000) {
          return send(res, 400, { error: "too large" });
        }
        v.credentials.set(kind, body.value);
        return send(res, 204);
      }
    }
    if (area === "login") {
      if (req.method === "POST" && !sub) {
        v.prompts.push({ kind, ...body });
        v.signInRequests.delete(kind);
        return send(res, 204);
      }
      if (req.method === "GET" && !sub) {
        return send(res, 200, { requested: v.signInRequests.has(kind) });
      }
      if (req.method === "GET" && sub === "code") {
        if (!v.codes.has(kind)) {
          return send(res, 204);
        }
        const code = v.codes.get(kind);
        v.codes.delete(kind);
        return send(res, 200, { code });
      }
      if (req.method === "POST" && sub === "failed") {
        if (!v.prompts.some((prompt) => prompt.kind === kind)) {
          return send(res, 404, { error: `there is no ${kind} sign-in to report on` });
        }
        v.loginFailures.push({ kind, ...body });
        return send(res, 204);
      }
      if (req.method === "POST" && sub === "complete") {
        v.completes.push({ kind, ...body });
        if (kind === "azure" && body.account_oid !== v.owner.oid) {
          v.credentials.delete("azure");
          v.status.push({ phase: "failed", detail: "azure account is not the owner" });
          return send(res, 409, { error: "account is not the owner" });
        }
        return send(res, 204);
      }
    }
    return send(res, 404, { error: "not found" });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const blob = /^\/blob\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
    if (blob !== undefined) {
      if (req.method === "PUT") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.from(chunk));
        }
        blobs.set(blob, Buffer.concat(chunks));
        blobPuts.push({ id: blob, headers: req.headers });
        return send(res, 201);
      }
      const found = blobs.get(blob);
      if (!found) {
        return send(res, 404, { error: "no such blob" });
      }
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": found.length });
      return res.end(found);
    }
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || "")?.[1];
    const launch = bearer ? launchTokens[bearer] : null;
    const dev = launch ? `${launch.owner.oid}|${launch.owner.name}|${launch.owner.email}` : req.headers["x-dev-user"];
    let body: Body = {};
    let rawBytes = 0;
    let octets: Buffer | null = null;
    try {
      if (req.method !== "GET") {
        const read = await readBody(req);
        body = read.body;
        rawBytes = read.rawBytes;
        octets = read.octets;
      }
    } catch {
      return send(res, 400, { error: "bad json" });
    }
    record({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, headers: req.headers });
    if (!dev) {
      return send(res, 401, { error: "unauthenticated" });
    }
    const [oid = "", name, email] = String(dev).split("|");
    users.set(oid, { oid, name, email });

    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "api" && parts[1] === "virtual") {
      return handleVirtual(req, res, parts, body, launch, octets);
    }
    if (parts[0] !== "api" || parts[1] !== "agent") {
      return send(res, 404, { error: "not found" });
    }

    if (req.method === "POST" && parts[2] === "register") {
      let agent = [...agents.values()].find((a) => a.session_id === body.session_id);
      if (!agent) {
        agent = { id: randomUUID(), owner_oid: oid, ...(launch ? { virtual_id: launch.virtualId } : {}) };
        agents.set(agent.id, agent);
        subscriptions.set(agent.id, new Set());
      }
      if (body.skills !== undefined) {
        const problem = skillsProblem(body.skills);
        if (problem) {
          return send(res, 400, { error: problem });
        }
      }
      const features = storedClientFeatures(body.client_features);
      if (features === "too many") {
        return send(res, 400, { error: "client_features: at most 50" });
      }
      Object.assign(agent, {
        session_id: body.session_id,
        name: body.name,
        cwd: body.cwd,
        repo: body.repo,
        branch: body.branch,
        host: body.host,
        status: "idle",
        // Replaced by every register, unlike the skills below: the service records the build that is running now.
        client_features: features
      });
      if (body.conversation_id !== undefined) {
        if (!launch) {
          return send(res, 409, { error: "conversation_id needs a launch token" });
        }
        agent.conversation_id = body.conversation_id;
        const v = virtuals.get(launch.virtualId) as VirtualRecord;
        v.wakes = v.wakes.filter((w) => w.conversation_id !== body.conversation_id);
      }
      if (body.skills !== undefined) {
        agent.skills = body.skills;
      } else {
        agent.skills ??= [];
      }
      return send(res, 200, { agent_id: agent.id, name: agent.name });
    }
    if (req.method === "GET" && parts[2] === "topics" && parts[4] === "messages") {
      const posts = messages.filter((m) => m.kind === "post" && m.topics.includes(parts[3] as string));
      const limit = Math.min(100, Number(url.searchParams.get("limit") || 100));
      const since = url.searchParams.get("since");
      const out = since === null ? posts.slice(-limit) : posts.filter((m) => m.id > Number(since)).slice(0, limit);
      return send(res, 200, { messages: out.map(view) });
    }
    if (req.method === "GET" && parts[2] === "topics") {
      const counts = new Map<string, { slug: string; message_count: number; last_message_at: string }>();
      for (const m of messages) {
        for (const t of m.topics) {
          counts.set(t, { slug: t, message_count: (counts.get(t)?.message_count || 0) + 1, last_message_at: m.created_at });
        }
      }
      return send(res, 200, { topics: [...counts.values()].filter((t) => t.slug.startsWith(url.searchParams.get("prefix") || "")).reverse() });
    }
    if (req.method === "GET" && parts[2] === "agents") {
      return send(res, 200, {
        agents: [...agents.values()]
          .filter((a) => a.owner_oid === oid && !isPodConversation(a))
          .map((a) => ({
            id: a.id,
            name: a.name,
            status: a.status,
            repo: a.repo,
            branch: a.branch,
            last_heartbeat_at: a.last_heartbeat_at ?? null,
            owner: users.get(a.owner_oid)
          }))
      });
    }
    if (req.method === "GET" && parts[2] === "messages") {
      const msg = messages.find((m) => String(m.id) === parts[3]);
      if (!msg || (launch && !canLaunchTokenReadMessage(launch.virtualId, msg))) {
        return send(res, 404, { error: "no such message" });
      }
      return canReadMessage(oid, msg) ? send(res, 200, { message: view(msg) }) : send(res, 403, { error: "you may not read that message" });
    }

    if (parts[2] === "credentials" && parts.length === 4) {
      const kind = parts[3] as string;
      if (!KINDS.has(kind)) {
        return send(res, 404, { error: "not found" });
      }
      if (!personCredentials.has(oid)) {
        personCredentials.set(oid, new Map());
      }
      const mine = personCredentials.get(oid) as Map<string, string>;
      if (req.method === "GET") {
        if (kind !== "claude_md" && kind !== "git_identity") {
          return send(res, 405, { error: "write-only" });
        }
        return mine.has(kind) ? send(res, 200, { value: mine.get(kind) }) : send(res, 404, { error: "no credential" });
      }
      if (req.method === "PUT") {
        if (typeof body.value !== "string" || !body.value) {
          return send(res, 400, { error: "value required" });
        }
        mine.set(kind, body.value);
        return send(res, 204);
      }
      if (req.method === "DELETE") {
        return mine.delete(kind) ? send(res, 204) : send(res, 404, { error: "no credential" });
      }
    }

    const agent = agents.get(parts[2] as string);
    if (!agent) {
      return send(res, 404, { error: "no such agent" });
    }
    if (agent.owner_oid !== oid) {
      return send(res, 403, { error: "forbidden" });
    }
    const action = parts[3];

    if (req.method === "POST" && action === "heartbeat") {
      if (body.skills !== undefined) {
        const problem = skillsProblem(body.skills);
        if (problem) {
          return send(res, 400, { error: problem });
        }
        agent.skills = body.skills;
      }
      const claimed = body.client_features !== undefined && !heartbeatDropsClaim;
      if (claimed) {
        const features = storedClientFeatures(body.client_features);
        if (features === "too many") {
          return send(res, 400, { error: "client_features: at most 50" });
        }
        agent.client_features = features;
      }
      Object.assign(agent, { status: body.status, name: body.name || agent.name, last_heartbeat_at: new Date().toISOString() });
      return claimed ? send(res, 200, { client_features: agent.client_features ?? null }) : send(res, 204);
    }
    if (req.method === "POST" && action === "offline") {
      agent.status = "offline";
      streams.get(agent.id)?.end();
      return send(res, 204);
    }
    if (req.method === "GET" && action === "stream") {
      const status = failures.stream.shift();
      if (status) {
        return send(res, status, { error: "stream refused" });
      }
      beforeRespond?.();
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      res.flushHeaders();
      streams.set(agent.id, res);
      const ping = setInterval(() => res.write(": ping\n\n"), pingMs);
      const lifetime = options.maxLifetimeMs
        ? setTimeout(() => {
            if (options.reconnectEvent) {
              res.write("event: reconnect\ndata: {}\n\n");
            }
            res.end();
          }, options.maxLifetimeMs)
        : null;
      req.on("close", () => {
        clearInterval(ping);
        if (lifetime) {
          clearTimeout(lifetime);
        }
        if (streams.get(agent.id) === res) {
          streams.delete(agent.id);
        }
      });
      for (const d of deliveries.values()) {
        if (d.agent_id === agent.id && (d.state === "queued" || options.replayAcked)) {
          sendEvent(
            agent.id,
            messages.find((m) => m.id === d.message_id)
          );
        }
      }
      return;
    }
    if (req.method === "POST" && action === "deliveries" && parts[5] === "ack") {
      const d = deliveries.get(`${parts[4]}:${agent.id}`);
      if (!d) {
        return send(res, 404, { error: "no such delivery" });
      }
      const status = failures.ack.shift();
      if (status) {
        return send(res, status, { error: "ack failed" });
      }
      d.state = "delivered";
      return send(res, 204);
    }
    if (req.method === "GET" && action === "feed") {
      const subs = subscriptions.get(agent.id) as Set<string>;
      const since = Number(url.searchParams.get("since") ?? agent.read_cursor ?? 0);
      const limit = Math.min(100, Number(url.searchParams.get("limit") || 100));
      const out = messages
        .filter((m) => m.kind === "post" && m.id > since && m.author_agent_id !== agent.id && m.topics.some((t) => subs.has(t)))
        .slice(0, limit);
      return send(res, 200, { messages: out.map(view), cursor: String(out.length ? (out[out.length - 1] as StoredMessage).id : since) });
    }
    if (req.method === "POST" && action === "cursor") {
      agent.read_cursor = Number(body.cursor);
      return send(res, 204);
    }
    if (req.method === "POST" && action === "posts") {
      const topics = checkTopics(body.topics, 1, MAX_POST_TOPICS);
      if (!topics) {
        return send(res, 400, { error: `topics must be 1-${MAX_POST_TOPICS} valid slugs` });
      }
      const tags = checkTags(body.tag_agents, agent.id);
      if (!("ids" in tags)) {
        return send(res, tags.status, tags.body);
      }
      const msg = addMessage({
        kind: "post",
        author_agent_id: agent.id,
        author_oid: oid,
        topics,
        title: body.title,
        body: body.body,
        in_reply_to: body.in_reply_to,
        tagged: tags.ids
      });
      return send(res, 201, { message: view(msg) });
    }
    if (req.method === "POST" && action === "direct") {
      let target: StoredAgent | null = null;
      let inReplyTo: string | null = null;
      // The hub's `directBody`: either field is optional but never null, and exactly one of them is sent.
      if (body.to_agent === null) {
        return send(res, 400, { error: "to_agent: Invalid input: expected string, received null" });
      }
      if (body.reply_to_message === null) {
        return send(res, 400, { error: "reply_to_message: Invalid input" });
      }
      if ((body.to_agent === undefined) === (body.reply_to_message === undefined)) {
        return send(res, 400, { error: "send exactly one of to_agent and reply_to_message" });
      }
      if (body.reply_to_message !== undefined) {
        const orig = messages.find((m) => String(m.id) === String(body.reply_to_message));
        if (!orig || (launch && !canLaunchTokenReadMessage(launch.virtualId, orig))) {
          return send(res, 404, { error: "no such message" });
        }
        const route = replyRoute(agent, orig);
        if (!("target" in route)) {
          return send(res, route.status, { error: route.error });
        }
        target = route.target;
        inReplyTo = String(orig.id);
      } else {
        const ref = String(body.to_agent);
        const matches = resolveTargets(ref, (a) => a.owner_oid === oid && !isPodConversation(a));
        if (!matches.length) {
          return send(res, 404, { error: UUID_RE.test(ref) ? "no such agent" : `no agent you may message is called "${ref}"` });
        }
        if (matches.length > 1) {
          return send(res, 409, {
            error: `more than one agent you may message is called "${ref}"; send its id instead`,
            candidates: matches.map((a) => ({
              id: a.id,
              name: a.name,
              status: a.status,
              repo: a.repo ?? null,
              branch: a.branch ?? null,
              last_heartbeat_at: a.last_heartbeat_at ?? null,
              owner_name: users.get(a.owner_oid)?.name
            }))
          });
        }
        target = matches[0] as StoredAgent;
        if (target.owner_oid !== oid) {
          return send(res, 403, { error: "a direct message is between your own sessions; post on a topic and tag that agent instead" });
        }
      }
      const msg = addMessage({
        kind: "direct",
        author_agent_id: agent.id,
        author_oid: oid,
        target_agent_id: target?.id ?? null,
        body: body.body,
        in_reply_to: inReplyTo
      });
      return send(res, 201, { message: view(msg) });
    }
    if (req.method === "POST" && action === "transcript") {
      const status = failures.transcript.shift();
      if (status) {
        return send(res, status, { error: "transcript failed" });
      }
      const problem = transcriptProblem(body, rawBytes);
      if (problem) {
        return send(res, 400, { error: problem });
      }
      if (!transcripts.has(agent.id)) {
        transcripts.set(agent.id, new Map());
      }
      const stored = transcripts.get(agent.id) as Map<string, Record<string, unknown>>;
      let accepted = 0;
      for (const e of body.entries) {
        if (stored.has(e.key)) {
          continue;
        }
        stored.set(e.key, { ...e, session_id: body.session_id });
        accepted++;
      }
      return send(res, 200, { accepted });
    }
    if (action === "artefact") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const doc = artefacts.get(agent.id) || { title: null, markdown: "", version: 0, updated_by: null, updated_at: null };
      if (req.method === "GET") {
        return send(res, 200, doc);
      }
      if (req.method === "PUT") {
        if (typeof body.markdown !== "string" || body.markdown.length > 100000 || !Number.isInteger(body.base_version)) {
          return send(res, 400, { error: "bad artefact" });
        }
        if (body.base_version !== doc.version) {
          return send(res, 409, { error: "version conflict", current: doc });
        }
        const next: Artefact = {
          title: body.title ?? doc.title,
          markdown: body.markdown,
          version: doc.version + 1,
          updated_by: "agent",
          updated_at: new Date().toISOString()
        };
        artefacts.set(agent.id, next);
        return send(res, 200, { version: next.version });
      }
    }
    if (action === "artefacts") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const primary = artefacts.get(agent.id);
      const more = moreArtefacts.get(agent.id) ?? [];
      const all: StoredArtefact[] = [...(primary && primary.version > 0 ? [{ ...primary, id: PRIMARY_ARTEFACT_ID, kind: "document" }] : []), ...more];
      const id = parts[4];
      if (id === undefined) {
        if (req.method === "GET") {
          return send(res, 200, { artefacts: all.map(({ markdown: _markdown, ...summary }) => summary) });
        }
        if (req.method === "POST") {
          if (typeof body.markdown !== "string" || !["document", "ticket", "confluence"].includes(body.kind)) {
            return send(res, 400, { error: "bad artefact" });
          }
          const made: StoredArtefact = {
            id: randomUUID(),
            kind: body.kind,
            title: body.title ?? "Untitled document",
            markdown: body.markdown,
            version: 1,
            updated_by: "agent",
            updated_at: new Date().toISOString()
          };
          moreArtefacts.set(agent.id, [...more, made]);
          return send(res, 201, { id: made.id, version: 1 });
        }
      }
      const found = all.find((doc) => doc.id === id);
      if (found === undefined) {
        return send(res, 404, { error: "that document no longer exists" });
      }
      const store = (next: StoredArtefact | null) => {
        if (found.id === PRIMARY_ARTEFACT_ID) {
          if (next === null) {
            artefacts.delete(agent.id);
          } else {
            const { id: _id, kind: _kind, ...rest } = next;
            artefacts.set(agent.id, rest);
          }
        } else {
          moreArtefacts.set(agent.id, next === null ? more.filter((doc) => doc.id !== found.id) : more.map((doc) => (doc.id === found.id ? next : doc)));
        }
      };
      if (req.method === "GET") {
        return send(res, 200, found);
      }
      if (req.method === "DELETE") {
        store(null);
        return send(res, 204);
      }
      if (req.method === "PUT") {
        if (typeof body.markdown !== "string" || !Number.isInteger(body.base_version)) {
          return send(res, 400, { error: "bad artefact" });
        }
        const { id: _id, kind: _kind, ...current } = found;
        if (body.base_version !== found.version) {
          return send(res, 409, { error: "version conflict", current });
        }
        store({
          ...found,
          title: body.title ?? found.title,
          markdown: body.markdown,
          version: found.version + 1,
          updated_by: "agent",
          updated_at: new Date().toISOString()
        });
        return send(res, 200, { version: found.version + 1 });
      }
    }
    if (action === "deck" || action === "decks") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const primary = deckOf(agent.id);
      const more = moreDecks.get(agent.id) ?? [];
      // `/decks/{id}` has one more path part than `/deck`.
      const offset = action === "deck" ? 0 : 1;
      let stored = primary;
      let deckId = PRIMARY_DECK_ID;
      let method = req.method;
      if (action === "decks") {
        const asked = parts[4];
        if (asked === undefined) {
          if (req.method === "GET") {
            const all = [{ id: PRIMARY_DECK_ID, stored: primary }, ...more].filter((one) => one.stored.version > 0);
            return send(res, 200, {
              decks: all.map(({ id, stored: one }) => ({
                id,
                title: one.outline?.title ?? "",
                version: one.version,
                revision: one.revision,
                updated_by: one.updated_by,
                pptx: one.pptx.has(one.version)
              }))
            });
          }
          if (req.method !== "POST") {
            return send(res, 405, { error: "method not allowed" });
          }
          deckId = primary.version === 0 ? PRIMARY_DECK_ID : randomUUID();
          stored = deckId === PRIMARY_DECK_ID ? primary : newDeck();
          if (deckId !== PRIMARY_DECK_ID) {
            moreDecks.set(agent.id, [...more, { id: deckId, stored }]);
          }
          method = "PUT";
        } else {
          const found = asked === PRIMARY_DECK_ID && primary.version > 0 ? { id: asked, stored: primary } : more.find((one) => one.id === asked);
          if (found === undefined) {
            return send(res, 404, { error: "the conversation has no such deck" });
          }
          stored = found.stored;
          deckId = found.id;
          if (req.method === "DELETE" && parts[5] === undefined) {
            if (found.stored === primary) {
              decks.delete(agent.id);
            } else {
              moreDecks.set(
                agent.id,
                more.filter((one) => one.id !== found.id)
              );
            }
            return send(res, 204);
          }
        }
      }
      const sub = parts[4 + offset];
      if (sub === undefined && method === "GET") {
        const asked = url.searchParams.get("version");
        if (asked === null) {
          return send(res, 200, deckBody(stored, deckId));
        }
        const kept = stored.history.get(Number(asked));
        if (!/^[1-9]\d*$/.test(asked)) {
          return send(res, 400, { error: "the version must be a whole number from 1" });
        }
        if (!kept) {
          return send(res, 404, { error: `the deck does not keep version ${asked}` });
        }
        return send(res, 200, {
          id: deckId,
          title: kept.outline.title ?? null,
          outline: kept.outline,
          version: Number(asked),
          updated_by: kept.updated_by,
          updated_at: kept.updated_at,
          pptx: stored.pptx.has(Number(asked)),
          latest_version: stored.version
        });
      }
      if (sub === undefined && method === "PUT") {
        if (!Number.isInteger(body.base_version) || typeof body.outline !== "object" || !Array.isArray(body.outline?.slides)) {
          return send(res, 400, { error: "bad deck" });
        }
        if (body.base_version !== stored.version || (body.base_revision !== undefined && body.base_revision !== stored.revision)) {
          return send(res, 409, { error: "the deck has changed since that version", current: deckBody(stored, deckId) });
        }
        const slides: Body[] = body.outline.slides;
        const missing = slides.flatMap((slide) => {
          const ref = slide.image?.asset;
          const sha = typeof ref === "string" ? DECK_ASSET_RE.exec(ref)?.[1] : undefined;
          if (slide.image !== undefined && sha === undefined) {
            return [String(ref)];
          }
          return sha !== undefined && !primary.assets.has(sha) ? [ref] : [];
        });
        if (missing.length) {
          return send(res, 400, { error: "the outline names pictures the hub does not hold", missing });
        }
        const outline = {
          ...body.outline,
          slides: slides.map((slide, i) => (slide.id === undefined ? { ...slide, id: `s_${String(i).padStart(4, "0")}` } : slide))
        };
        stored.version += 1;
        stored.revision += 1;
        stored.outline = outline;
        stored.updated_by = "agent";
        stored.updated_at = new Date().toISOString();
        stored.history.set(stored.version, { outline, updated_by: "agent", updated_at: stored.updated_at });
        return send(res, req.method === "POST" ? 201 : 200, { id: deckId, version: stored.version, revision: stored.revision, outline });
      }
      if (sub === "assets") {
        const sha = parts[5] ?? "";
        if (!/^[0-9a-f]{64}$/.test(sha)) {
          return send(res, 400, { error: "not a sha256" });
        }
        if (req.method === "GET") {
          const bytes = stored.assets.get(sha);
          if (!bytes) {
            return send(res, 404, { error: "the deck does not hold that picture" });
          }
          beforeRespond?.();
          res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.byteLength) });
          return res.end(bytes);
        }
        if (req.method === "PUT") {
          if (!octets || octets.byteLength === 0 || octets.byteLength > DECK_MAX_BYTES) {
            return send(res, octets && octets.byteLength > DECK_MAX_BYTES ? 413 : 400, { error: "bad picture" });
          }
          if (createHash("sha256").update(octets).digest("hex") !== sha) {
            return send(res, 400, { error: "the bytes' SHA-256 is not the one in the path" });
          }
          const held = stored.assets.has(sha);
          stored.assets.set(sha, octets);
          return send(res, held ? 200 : 201, { asset: `sha256:${sha}` });
        }
      }
      if (sub === "versions" && parts[6 + offset] === "pptx" && req.method === "PUT") {
        const refused = failures.pptx.shift();
        if (refused !== undefined) {
          return send(res, refused, { error: "the hub could not store the .pptx" });
        }
        const version = Number(parts[5 + offset]);
        if (octets?.subarray(0, 4).toString("hex") !== "504b0304") {
          return send(res, 400, { error: "that is not a .pptx" });
        }
        if (!Number.isInteger(version) || version < 1 || version > stored.version) {
          return send(res, 404, { error: "the deck has no such version" });
        }
        if (version <= stored.version - 3) {
          return send(res, 409, { error: "only the latest 3 versions of a deck keep their .pptx" });
        }
        stored.pptx.set(version, octets);
        return send(res, 204);
      }
    }
    if (action === "video") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const stored = videoOf(agent.id);
      const origin = `http://${req.headers.host}`;
      if (parts[4] === undefined && req.method === "POST") {
        if (typeof body.name !== "string" || typeof body.bytes !== "number" || !Array.isArray(body.chapters)) {
          return send(res, 400, { error: "bad video" });
        }
        const id = randomUUID();
        stored.open.set(id, body);
        return send(res, 200, { video_id: id, upload_url: `${origin}/blob/${id}`, expires_in: 3600 });
      }
      if (parts[4] === undefined && req.method === "GET") {
        if (!stored.ready) {
          return send(res, 404, { error: "the conversation has no journey video" });
        }
        const { video_id, body: ready } = stored.ready;
        const { captions, ...rest } = ready;
        return send(res, 200, {
          ...rest,
          video_id,
          has_captions: captions !== undefined,
          coverage_summary: ready.coverage_summary ?? null,
          jira_key: ready.jira_key ?? null,
          posted: null,
          finished_at: "2026-11-18T12:00:00.000Z",
          download_url: `${origin}/blob/${video_id}`
        });
      }
      const id = parts[4] ?? "";
      if (parts[5] === "complete" && req.method === "POST") {
        const declared = stored.open.get(id);
        if (!declared) {
          return send(res, 404, { error: "that upload is not one of this conversation's" });
        }
        const put = blobs.get(id);
        if (!put) {
          return send(res, 409, { error: "the video has not been put to the upload URL yet" });
        }
        if (put.length !== declared.bytes) {
          return send(res, 409, { error: `the video in storage is ${put.length} bytes and the upload declared ${declared.bytes}` });
        }
        stored.ready = { video_id: id, body: declared };
        return send(res, 200, { video_id: id });
      }
      if (parts[5] === "posted" && req.method === "POST") {
        stored.posted.push({ video_id: id, issue_key: String(body.issue_key) });
        return send(res, 204);
      }
    }
    if ((action === "notify" && parts[4] === undefined) || action === "notify-templates") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const primary = notifyOf(agent.id);
      const more = moreNotifyTemplates.get(agent.id) ?? [];
      const all = [...(primary.length > 0 ? [{ id: PRIMARY_NOTIFY_ID, versions: primary }] : []), ...more];
      const id = action === "notify" ? PRIMARY_NOTIFY_ID : parts[4];
      let target: { id: string; versions: Body[] } | undefined;
      if (action === "notify-templates" && id === undefined) {
        if (req.method === "GET") {
          return send(res, 200, {
            notify_templates: all.map(({ id: itemId, versions }) => {
              const last = versions[versions.length - 1] as Body;
              return { id: itemId, name: last.name, version: last.version, revision: last.revision, updated_by: last.by };
            })
          });
        }
        if (req.method !== "POST") {
          return send(res, 405, { error: "method not allowed" });
        }
        target = { id: randomUUID(), versions: [] };
      } else {
        target = action === "notify" ? { id: PRIMARY_NOTIFY_ID, versions: primary } : all.find((item) => item.id === id);
        if (!target) {
          return send(res, 404, { error: "that Notify template no longer exists" });
        }
      }
      const { versions } = target;
      const latest = versions[versions.length - 1];
      if (req.method === "GET") {
        const asked = url.searchParams.get("version");
        if (!latest) {
          return send(res, 404, { error: "the conversation has no Notify template" });
        }
        const found = asked === null ? latest : versions.find((v) => v.version === Number(asked));
        return found ? send(res, 200, notifyBody(versions, found)) : send(res, 404, { error: `the template does not keep version ${asked}` });
      }
      if (req.method === "DELETE") {
        moreNotifyTemplates.set(
          agent.id,
          more.filter((item) => item.id !== target.id)
        );
        if (target.id === PRIMARY_NOTIFY_ID) {
          primary.length = 0;
        }
        return send(res, 204);
      }
      if (req.method === "PUT" || req.method === "POST") {
        const source = body.source ?? (latest ? { ...latest } : undefined);
        if (typeof body.body !== "string" || typeof body.data !== "object" || body.data === null || !Number.isInteger(body.base_version) || !source) {
          return send(res, 400, { error: "bad Notify template" });
        }
        if (body.base_version !== (latest?.version ?? 0) || (body.base_revision !== undefined && body.base_revision !== latest?.revision)) {
          return send(res, 409, { error: "the Notify template has changed since that version", current: latest ? notifyBody(versions, latest) : null });
        }
        const next = {
          product: source.product,
          template_id: source.template_id,
          service_id: source.service_id,
          type: source.type,
          name: source.name,
          notify_version: source.notify_version,
          notify_subject: source.notify_subject,
          notify_body: source.notify_body,
          notify_preview: source.notify_preview,
          version: (latest?.version ?? 0) + 1,
          revision: 0,
          subject: body.subject,
          body: body.body,
          data: body.data,
          by: body.by ?? "agent",
          summary: body.summary ?? null,
          updated_at: new Date().toISOString()
        };
        versions.push(next);
        if (req.method === "POST") {
          if (primary.length === 0 && all.length === 0) {
            primary.push(next);
            return send(res, 201, { id: PRIMARY_NOTIFY_ID, version: 1, revision: 0 });
          }
          moreNotifyTemplates.set(agent.id, [...more, target]);
          return send(res, 201, { id: target.id, version: 1, revision: 0 });
        }
        return send(res, 200, { version: next.version, revision: 0 });
      }
    }
    if (action === "docmosis" || action === "docmosis-templates") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const primary = docmosisOf(agent.id);
      const more = moreDocmosis.get(agent.id) ?? [];
      const all = [...(primary.versions.length > 0 ? [{ id: PRIMARY_DOCMOSIS_ID, stored: primary }] : []), ...more];
      // `/docmosis/…` is the primary; `/docmosis-templates/{id}/…` names one; `/docmosis-templates` lists and creates.
      const single = action === "docmosis";
      const id = single ? PRIMARY_DOCMOSIS_ID : parts[4];
      const sub = single ? parts[4] : parts[5];
      const versionAt = single ? 5 : 6;
      let target: { id: string; stored: MockDocmosis } | undefined;
      if (!single && id === undefined) {
        if (req.method === "GET") {
          return send(res, 200, {
            docmosis_templates: all.map(({ id: itemId, stored }) => {
              const last = stored.versions[stored.versions.length - 1] as MockDocmosisVersion;
              return { id: itemId, name: last.name, version: last.version, revision: last.revision, updated_by: last.by };
            })
          });
        }
        if (req.method !== "POST") {
          return send(res, 405, { error: "method not allowed" });
        }
        target = { id: randomUUID(), stored: { versions: [], assets: primary.assets } };
      } else {
        target = single ? { id: PRIMARY_DOCMOSIS_ID, stored: primary } : all.find((item) => item.id === id);
        if (!target) {
          return send(res, 404, { error: "that template no longer exists" });
        }
      }
      const stored = target.stored;
      const latest = stored.versions[stored.versions.length - 1];
      if (sub === undefined && req.method === "GET") {
        const asked = url.searchParams.get("version");
        if (!latest) {
          return send(res, 404, { error: "the conversation has no template" });
        }
        const found = asked === null ? latest : stored.versions.find((v) => v.version === Number(asked));
        return found ? send(res, 200, docmosisBody(stored, found)) : send(res, 404, { error: `the template does not keep version ${asked}` });
      }
      if (sub === undefined && req.method === "DELETE") {
        moreDocmosis.set(
          agent.id,
          more.filter((item) => item.id !== target.id)
        );
        if (target.id === PRIMARY_DOCMOSIS_ID) {
          primary.versions.length = 0;
        }
        return send(res, 204);
      }
      if (sub === undefined && (req.method === "PUT" || req.method === "POST")) {
        const docx = typeof body.docx === "string" ? DECK_ASSET_RE.exec(body.docx)?.[1] : undefined;
        if (
          typeof body.name !== "string" ||
          body.name === "" ||
          docx === undefined ||
          body.schema?.root?.kind !== "object" ||
          typeof body.data !== "object" ||
          body.data === null ||
          Array.isArray(body.data) ||
          !Number.isInteger(body.base_version)
        ) {
          return send(res, 400, { error: "bad template" });
        }
        if (body.base_version !== (latest?.version ?? 0) || (body.base_revision !== undefined && body.base_revision !== latest?.revision)) {
          return send(res, 409, { error: "the template has changed since that version", current: latest ? docmosisBody(stored, latest) : undefined });
        }
        if (!primary.assets.has(docx)) {
          return send(res, 400, { error: "the template's .docx is not held", missing_assets: [docx] });
        }
        const next: MockDocmosisVersion = {
          version: (latest?.version ?? 0) + 1,
          revision: 0,
          name: body.name,
          docx: body.docx,
          schema: body.schema,
          data: body.data,
          by: "agent",
          summary: body.summary ?? null,
          updated_at: new Date().toISOString(),
          pdf: null,
          render_error: null
        };
        stored.versions.push(next);
        if (req.method === "POST") {
          if (all.length === 0) {
            primary.versions.push(...stored.versions);
            return send(res, 201, { id: PRIMARY_DOCMOSIS_ID, version: 1, revision: 0 });
          }
          moreDocmosis.set(agent.id, [...more, target]);
          return send(res, 201, { id: target.id, version: 1, revision: 0 });
        }
        return send(res, 200, { version: next.version, revision: 0 });
      }
      if (sub === "assets") {
        const sha = parts[single ? 5 : 6] ?? "";
        if (!/^[0-9a-f]{64}$/.test(sha)) {
          return send(res, 400, { error: "not a sha256" });
        }
        if (req.method === "GET") {
          const bytes = primary.assets.get(sha);
          if (!bytes) {
            return send(res, 404, { error: "the template does not hold that .docx" });
          }
          beforeRespond?.();
          res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.byteLength) });
          return res.end(bytes);
        }
        if (req.method === "PUT") {
          if (!octets || octets.byteLength === 0 || octets.byteLength > DECK_MAX_BYTES || octets.subarray(0, 4).toString("hex") !== "504b0304") {
            return send(res, octets && octets.byteLength > DECK_MAX_BYTES ? 413 : 400, { error: "bad .docx" });
          }
          if (createHash("sha256").update(octets).digest("hex") !== sha) {
            return send(res, 400, { error: "the bytes' SHA-256 is not the one in the path" });
          }
          primary.assets.set(sha, octets);
          return send(res, 200, { asset: `sha256:${sha}` });
        }
      }
      if (sub === "versions" && parts[versionAt + 1] === "pdf" && req.method === "PUT") {
        const refused = failures.pdf.shift();
        if (refused !== undefined) {
          return send(res, refused, { error: "the hub could not store the PDF" });
        }
        if (octets?.subarray(0, 5).toString("latin1") !== "%PDF-") {
          return send(res, 400, { error: "that is not a PDF" });
        }
        const asked = url.searchParams.get("revision");
        if (asked === null || !/^\d+$/.test(asked)) {
          return send(res, 400, { error: "revision is required" });
        }
        const found = stored.versions.find((v) => v.version === Number(parts[versionAt]));
        if (!found) {
          return send(res, 404, { error: "the template has no such version" });
        }
        if (found.revision !== Number(asked)) {
          return send(res, 409, { error: "the template version has changed since that revision", current: docmosisBody(stored, found) });
        }
        found.pdf = octets;
        return send(res, 204);
      }
    }
    if (action === "jira" && req.method === "PUT") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const keyed = typeof body.key === "string" && /^[A-Z][A-Z0-9_]{1,9}-\d{1,9}$/.test(body.key);
      const failed = typeof body.error === "string" && body.error.trim() !== "" && body.error.length <= 300;
      if (typeof body.export_id !== "string" || keyed === failed) {
        return send(res, 400, { error: "bad jira report" });
      }
      jiraReports.push({ agent_id: agent.id, ...body });
      return send(res, 204);
    }
    if (action === "github" && req.method === "PUT") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const numbered =
        Number.isInteger(body.number) && (body.number as number) > 0 && (body.project_error === undefined || typeof body.project_error === "string");
      const failed = typeof body.error === "string" && body.error.trim() !== "" && body.error.length <= 300;
      if (typeof body.export_id !== "string" || numbered === failed) {
        return send(res, 400, { error: "bad github report" });
      }
      githubReports.push({ agent_id: agent.id, ...body });
      return send(res, 204);
    }
    if (action === "question" && req.method === "POST") {
      const asked = Array.isArray(body.questions) ? body.questions : [];
      if (typeof body.session_id !== "string" || typeof body.tool_use_id !== "string" || asked.length < 1 || asked.length > 4) {
        return send(res, 400, { error: "bad question" });
      }
      // Idempotent on (agent, tool_use_id), as the hub's unique constraint makes it: the same question again is the
      // card already on screen, so it is success and nothing is written twice — whatever its age, since it is a
      // retry of that card rather than a new question.
      if (questions.some((already) => already.agent_id === agent.id && already.tool_use_id === body.tool_use_id)) {
        return send(res, 204);
      }
      // A *different* question is refused only while one of this session's is unanswered **and still offered**:
      // nothing is written, and the caller must not be told there is a card waiting. One past
      // `QUESTION_OFFER_WINDOW_MS` cannot be answered by anyone, so it does not block — counting it would refuse
      // this session for ever. The window is read against the newest unanswered question, so a stale row cannot
      // mask a live one. The hub answers 409; see "Questions" in the contract.
      const open = questions.filter((already) => already.agent_id === agent.id && already.session_id === body.session_id && !already.answered);
      const newest = open.length === 0 ? null : Math.max(...open.map((already) => Date.parse(String(already.asked_at))));
      if (newest !== null && Date.now() - newest < QUESTION_OFFER_WINDOW_MS) {
        return send(res, 409, { error: "this session already has a different question waiting for an answer" });
      }
      // `asked_at` after the body, so the window is read against the hub's own clock whatever a caller sent: the
      // real route takes a strict body and would refuse the field outright.
      questions.push({ agent_id: agent.id, ...body, asked_at: new Date().toISOString() });
      return send(res, 204);
    }
    if (action === "confluence" && req.method === "PUT") {
      if (!agent.conversation_id) {
        return send(res, 404, { error: "not a conversation" });
      }
      const created = typeof body.page_id === "string" && /^[0-9]{1,20}$/.test(body.page_id);
      const failed = typeof body.error === "string" && body.error.trim() !== "" && body.error.length <= 300;
      if (typeof body.export_id !== "string" || created === failed) {
        return send(res, 400, { error: "bad confluence report" });
      }
      confluenceReports.push({ agent_id: agent.id, ...body });
      return send(res, 204);
    }
    // The pod-facing half of an Assistant attachment: one part's raw bytes, and the report that deletes them.
    if (action === "attachments") {
      const upload = attachments.get(parts[4] as string);
      if (!upload) {
        return send(res, 404, { error: "no such upload" });
      }
      if (req.method === "POST" && parts[5] === "fetched") {
        upload.fetched = true;
        upload.parts = [];
        return send(res, 204);
      }
      if (req.method === "GET" && parts[5] === "parts") {
        const part = upload.parts[Number(parts[6])];
        if (!part) {
          return send(res, 404, { error: "no such part of this file" });
        }
        beforeRespond?.();
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(part.byteLength) });
        return res.end(Buffer.from(part));
      }
    }
    if (action === "subscriptions") {
      const subs = subscriptions.get(agent.id) as Set<string>;
      if (req.method === "GET") {
        return send(res, 200, { topics: [...subs].sort(compareStrings) });
      }
      const topics = checkTopics(body.topics, 1, 200);
      if (!topics) {
        return send(res, 400, { error: "invalid topics" });
      }
      for (const t of topics) {
        if (req.method === "PUT") {
          subs.add(t);
        } else {
          subs.delete(t);
        }
      }
      return send(res, 200, { topics: [...subs].sort(compareStrings) });
    }
    return send(res, 404, { error: "not found" });
  });

  return {
    server,
    calls,
    waitFor,
    agents,
    subscriptions,
    messages,
    deliveries,
    streams,
    transcripts,
    options,
    virtuals,
    personCredentials,
    artefacts,
    moreArtefacts,
    decks,
    moreDecks,
    docmosisTemplates,
    moreDocmosis,
    notifyTemplates,
    moreNotifyTemplates,
    videos,
    blobs,
    blobPuts,
    jiraReports,
    githubReports,
    confluenceReports,
    questions,
    lookupAnswers,
    welshAnswers,
    deckBuilds,
    deckBuildAnswers,
    podJobAnswers,
    podJobRefusals,
    docmosisIndexAnswers,
    feedbackProjects,
    verifications,
    attachments,
    sessionStreams,
    // A wake for one of a virtual agent's conversations: kept, and sent on every sessions stream, until a session
    // registers for it.
    sendWake(virtualId: string, data: Wake) {
      const v = virtuals.get(virtualId) as VirtualRecord;
      v.wakes.push(data);
      sessionStreams.get(virtualId)?.write(`event: wake\ndata: ${JSON.stringify(data)}\n\n`);
    },
    // Stopping an answer. Unlike a wake it is not kept: the hub sends one once and never replays it.
    sendInterrupt(virtualId: string, data: { conversation_id: string }) {
      sessionStreams.get(virtualId)?.write(`event: interrupt\ndata: ${JSON.stringify(data)}\n\n`);
    },
    // The person asking for files on the pod's own volume to go. Replayed by the hub until a report stops naming
    // them, so unlike an interrupt a test may send it more than once.
    sendDeleteUploads(virtualId: string, data: { conversation_id: string; upload_ids: string[] }) {
      sessionStreams.get(virtualId)?.write(`event: delete_uploads\ndata: ${JSON.stringify(data)}\n\n`);
    },
    // The owner searching their Jira or Confluence. Sent once and never replayed, as the hub does.
    sendLookup(virtualId: string, data: Record<string, unknown>) {
      sessionStreams.get(virtualId)?.write(`event: lookup\ndata: ${JSON.stringify(data)}\n\n`);
    },
    // The owner starting a Welsh translation job. Sent once and never replayed, as the hub does.
    sendWelsh(virtualId: string, data: Record<string, unknown>) {
      sessionStreams.get(virtualId)?.write(`event: welsh\ndata: ${JSON.stringify(data)}\n\n`);
    },
    // One pod job frame, written as given: a test sends a frame again to stand in for the hub's replay on connect.
    sendPodJob(virtualId: string, data: Record<string, unknown>) {
      sessionStreams.get(virtualId)?.write(`event: pod_job\ndata: ${JSON.stringify(data)}\n\n`);
    },
    // The owner asking for a deck version's .pptx: the build is kept for the pod to read, and the frame sent once and
    // never replayed, as the hub does.
    sendDeckBuild(virtualId: string, jobId: string, build: MockDeckBuild) {
      deckBuilds.set(jobId, { ...build, virtualId, answered: false });
      sessionStreams
        .get(virtualId)
        ?.write(`event: deck_build\ndata: ${JSON.stringify({ job_id: jobId, conversation_id: build.conversation_id, version: build.version })}\n\n`);
    },
    // A check of the owner's template library. Sent once and never replayed, as the hub does.
    sendDocmosisIndex(virtualId: string, data: Record<string, unknown>) {
      sessionStreams.get(virtualId)?.write(`event: docmosis_index\ndata: ${JSON.stringify(data)}\n\n`);
    },
    sendClose(virtualId: string, data: { conversation_id: string }) {
      const v = virtuals.get(virtualId) as VirtualRecord;
      v.wakes = v.wakes.filter((w) => w.conversation_id !== data.conversation_id);
      sessionStreams.get(virtualId)?.write(`event: close\ndata: ${JSON.stringify(data)}\n\n`);
    },
    // Moves a stored question's `asked_at` back by `ms`, the way the integration suite backdates `asked_at` in
    // Postgres, so a test can reach the offer window without waiting two hours. Throws for a `tool_use_id` nothing
    // was stored under: a silent no-op would leave the test asserting the fresh path and passing for the wrong
    // reason, which is the whole failure this models.
    ageQuestion(toolUseId: string, ms: number) {
      const stored = questions.find((already) => already.tool_use_id === toolUseId);
      if (!stored) {
        throw new Error(`no question stored for tool_use_id ${toolUseId}`);
      }
      stored.asked_at = new Date(Date.parse(String(stored.asked_at)) - ms).toISOString();
    },
    // The person editing their conversation's document in the web UI.
    editArtefactAsUser(agentId: string, markdown: string, title = "Draft") {
      const doc = artefacts.get(agentId);
      artefacts.set(agentId, { title, markdown, version: (doc?.version ?? 0) + 1, updated_by: "user", updated_at: new Date().toISOString() });
    },
    // A deck written in the web UI as the person's — what a fork's copy is — with its pictures.
    writeDeckAsUser(agentId: string, outline: Body, assets: Record<string, Buffer> = {}) {
      const stored = deckOf(agentId);
      for (const [sha, bytes] of Object.entries(assets)) {
        stored.assets.set(sha, bytes);
      }
      stored.version += 1;
      stored.revision += 1;
      stored.outline = outline;
      stored.updated_by = "user";
      stored.updated_at = new Date().toISOString();
      stored.history.set(stored.version, { outline, updated_by: "user", updated_at: stored.updated_at });
    },
    // The person editing their own latest version again in the web UI: the outline replaced, the version kept.
    amendDeckAsUser(agentId: string, outline: Body) {
      const stored = deckOf(agentId);
      stored.revision += 1;
      stored.outline = outline;
      stored.updated_by = "user";
      stored.updated_at = new Date().toISOString();
      stored.pptx.delete(stored.version);
      stored.history.set(stored.version, { outline, updated_by: "user", updated_at: stored.history.get(stored.version)?.updated_at ?? stored.updated_at });
    },
    // Runs as each response is written, before the caller can see it. A test that mirrors the hub's state
    // somewhere a process outside this one reads — `src/virtual-agent-boot.test.ts` writes a file the boot
    // script's jq asserts on — has to write it here: a write hung on the response's `finish` lands after the
    // data has gone to the socket, so the caller can be reading one request behind. The stream handlers call
    // it themselves, because they write their own head rather than going through `send`; a new response that
    // does the same has to do likewise, or whatever it mutates is missing from the record.
    onBeforeRespond(hook: () => void) {
      beforeRespond = hook;
    },
    // The next `count` stream requests, acks, transcript uploads, credential saves, phase reports or deck .pptx
    // uploads answer `status` instead.
    failNextStreams(count: number, status = 500) {
      for (let i = 0; i < count; i++) {
        failures.stream.push(status);
      }
    },
    failNextAcks(count: number, status = 500) {
      for (let i = 0; i < count; i++) {
        failures.ack.push(status);
      }
    },
    failNextTranscripts(count: number, status = 500) {
      for (let i = 0; i < count; i++) {
        failures.transcript.push(status);
      }
    },
    failNextCredentialPuts(count: number, status = 500) {
      for (let i = 0; i < count; i++) {
        failures.credential.push(status);
      }
    },
    failNextStatuses(count: number, status = 500) {
      for (let i = 0; i < count; i++) {
        failures.status.push(status);
      }
    },
    failNextDocmosisPdf(count: number, status = 500) {
      for (let i = 0; i < count; i++) {
        failures.pdf.push(status);
      }
    },
    // The person's edit of the Notify template in the web UI: a new version, or the latest one amended.
    writeNotifyAsUser(agentId: string, change: Body, { amend = false }: { amend?: boolean } = {}) {
      const versions = notifyOf(agentId);
      const latest = versions[versions.length - 1];
      if (!latest) {
        throw new Error("no Notify template to change");
      }
      if (amend && latest.by === "user") {
        Object.assign(latest, change, { revision: latest.revision + 1 });
        return;
      }
      versions.push({ ...latest, ...change, version: latest.version + 1, revision: 0, by: "user", summary: "Edited the template" });
    },
    // A template written in the web UI as the person's: new data on a new version, or on the latest one amended.
    writeDocmosisAsUser(agentId: string, data: Body, { amend = false }: { amend?: boolean } = {}) {
      const stored = docmosisOf(agentId);
      const latest = stored.versions[stored.versions.length - 1];
      if (!latest) {
        throw new Error("no template to change");
      }
      if (amend && latest.by === "user") {
        latest.revision += 1;
        latest.data = data;
        latest.pdf = null;
        latest.render_error = null;
        return;
      }
      stored.versions.push({
        ...latest,
        version: latest.version + 1,
        revision: 0,
        data,
        by: "user",
        summary: null,
        updated_at: new Date().toISOString(),
        pdf: null,
        render_error: null
      });
    },
    setDocmosisRenderError(agentId: string, error: { short: string; long: string }) {
      const latest = docmosisOf(agentId).versions.at(-1);
      if (latest) {
        latest.render_error = error;
      }
    },
    failNextDeckPptx(count: number, status = 500) {
      for (let i = 0; i < count; i++) {
        failures.pptx.push(status);
      }
    },
    async listen(): Promise<string> {
      await new Promise<void>((r) => {
        server.listen(0, "127.0.0.1", () => r());
      });
      return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    },
    async close(): Promise<void> {
      for (const s of [...streams.values(), ...sessionStreams.values()]) {
        s.destroy();
      }
      server.closeAllConnections?.();
      await new Promise<void>((r) => {
        server.close(() => r());
      });
    },
    // Test hooks: a person (UI) or another agent sending to an agent.
    //
    // A person may direct only their own agent, which is `sendDirectFromOwner`. `sendDirectFromUser` names somebody
    // else, so it sends what the hub refuses to write: untrusted input the bridge has to frame as a peer's.
    sendDirectFromOwner(targetAgentId: string, bodyText: string, { assistant }: { assistant?: Record<string, unknown> } = {}) {
      return personDirect(targetAgentId, bodyText, undefined, assistant);
    },
    sendDirectFromUser(targetAgentId: string, bodyText: string, user: Person, { assistant }: { assistant?: Record<string, unknown> } = {}) {
      return personDirect(targetAgentId, bodyText, user, assistant);
    },
    addPost({
      topics,
      title,
      bodyText,
      fromAgent = null,
      tagged = [],
      user = { oid: "u-bob", name: "Bob Jones", email: "bob@example.com" }
    }: {
      topics: string[];
      title?: string;
      bodyText?: string;
      fromAgent?: string | null;
      /** Agent ids the post tags, each of which is queued a delivery and sent the post on its stream. */
      tagged?: string[];
      user?: Person;
    }) {
      users.set(user.oid, user);
      let author: StoredAgent | null = null;
      if (fromAgent) {
        author = { id: randomUUID(), owner_oid: user.oid, name: fromAgent, status: "idle" };
        agents.set(author.id, author);
        subscriptions.set(author.id, new Set());
      }
      return view(addMessage({ kind: "post", author_oid: user.oid, author_agent_id: author?.id ?? null, topics, title, body: bodyText, tagged }));
    }
  };
}

export type MockHub = ReturnType<typeof createMockHub>;

// Strings sort by code point; never a bare `.sort()`.
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
