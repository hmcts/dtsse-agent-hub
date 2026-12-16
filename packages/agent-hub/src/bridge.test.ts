// `runBridge` in-process against the mock hub, with a fake inbox, to check how it reconnects, what it delivers
// and what it uploads.
//
// Restored here: "reconnect backoff doubles to a 60s ceiling", which `agent.test.ts` points at because it drives
// `nextBackoff`; and the three `runBridge` cases `inbound.test.ts` points at, which drive the real
// `inboundAccepted` against a live process's command line.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TempClaudeHome, tempClaudeHome } from "./__fixtures__/claude-home.ts";
import { createMockHub, type MockHubOptions, type RecordedCall } from "./__fixtures__/mock-hub.ts";
import { type Api, ApiError, createApi } from "./api.ts";
import { modelPath } from "./assistant/models.ts";
import { type Tmux, tmuxName } from "./assistant/tmux.ts";
import { type RunBridgeOptions, runBridge, sessionKind } from "./bridge.ts";
import { readDirects } from "./directs.ts";
import type { Env } from "./env.ts";
import { ANSWER_HERE, CONTEXT_CLOSE, contextOpen } from "./envelope.ts";
import { CLIENT_FEATURES } from "./features.ts";
import {
  parseAssistantFrame,
  parseAssistantProduct,
  parseConfluenceExportFrame,
  parseDecks,
  parseDirectEventMessage,
  parseDocmosisTemplates,
  parseGithubExportFrame,
  parseJiraExportFrame,
  parseNotifyTemplates
} from "./frames.ts";
import { nextBackoff, RAPID_CLOSE_MS, RAPID_CLOSES_BEFORE_BACKOFF, reconnectDelay } from "./reconnect.ts";
import { ensureStateDir, readText, statePath, writeJson } from "./session.ts";
import { type SkillListing, skillsHash } from "./skills.ts";
import { setTranscriptOff } from "./transcript-sync.ts";

const DEV_USER = "u-me|Me Tester|me@example.com";
const BYPASS = "--dangerously-skip-permissions";
const VIRTUAL = { AGENT_HUB_VIRTUAL_AGENT_ID: "0f8a6a1e-1234-4000-8000-000000000001", AGENT_HUB_LAUNCH_TOKEN: "lt-abc123" };
// A conversation id the bridge can name a tmux session after, as the supervisor names it.
/** For a bridge a test starts by hand: nothing it delivers may reach a real tmux. */
const NO_TMUX = { sendKeys: async () => {}, paste: async () => {} };

const CONVERSATION = "0f8a6a1e-5555-4000-8000-000000000002";

let home: TempClaudeHome;
const savedEnv: Record<string, string | undefined> = {};
const children: ReturnType<typeof spawn>[] = [];
let nextSession = 0;

beforeAll(() => {
  home = tempClaudeHome();
  for (const key of ["HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "CLAUDE_PID", "AGENT_HUB_CLAUDE_PID", "CLAUDE_CODE_MESSAGING_SOCKET"]) {
    savedEnv[key] = process.env[key];
  }
  Object.assign(process.env, home.env, { CLAUDE_PROJECT_DIR: home.root });
  delete process.env.CLAUDE_PID;
  delete process.env.AGENT_HUB_CLAUDE_PID;
  delete process.env.CLAUDE_CODE_MESSAGING_SOCKET;
  // Every bridge registers its own SIGTERM and SIGINT handlers, and this file starts more than ten of them.
  process.setMaxListeners(0);
});

afterAll(() => {
  for (const child of children) {
    child.kill("SIGKILL");
  }
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  home.cleanup();
});

const userSettings = () => path.join(home.claude, "settings.json");

// A stand-in for the Claude process: something alive whose command line carries `args`, in a directory with no
// repository settings of its own.
function fakeClaude(...args: string[]): number {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", ...args], { stdio: "ignore", cwd: home.root });
  children.push(child);
  return child.pid as number;
}

// The three restored `inbound` cases need the user settings absent, where every other case needs the fixture's
// "accept" so the bridge does not hold its messages.
async function withoutUserSettings(fn: () => Promise<void>): Promise<void> {
  const saved = fs.readFileSync(userSettings(), "utf8");
  fs.rmSync(userSettings(), { force: true });
  try {
    await fn();
  } finally {
    fs.writeFileSync(userSettings(), saved);
  }
}

async function waitUntil(fn: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

const gaps = (calls: RecordedCall[]) => calls.slice(1).map((c, i) => (c.at ?? 0) - ((calls[i] as RecordedCall).at ?? 0));

// A shorter rapid-close threshold than `reconnect.ts`'s, so a stream that outlives it can end in a fraction of a
// second. The refused-stream case keeps the real backoff: its bounds need the slack the full doubling gives.
const FAST_RECONNECT = { rapidCloseMs: 200 };
const STREAM_MS = FAST_RECONNECT.rapidCloseMs + 200;

type StartBridgeOptions = Omit<RunBridgeOptions, "sid" | "api" | "deliver" | "tmux"> & {
  /** What a test types into a pane; `paste` is recorded with the socket's writes unless it gives its own. */
  tmux?: Partial<Pick<Tmux, "sendKeys" | "paste">>;
  env?: Env;
  /** Stands in for some of the bridge's API calls; the setup's own registration goes to the mock hub as it is. */
  wrapApi?: (api: Api) => Api;
};

// Registers an agent on a fresh mock hub and runs a bridge for it until `stop` is called. `env` adds to the
// bridge's environment; `savedAgent` adds fields to the agent.json it starts from.
async function startBridge(
  hubOptions: MockHubOptions,
  { env: extraEnv, wrapApi, ...bridgeOptions }: StartBridgeOptions = {},
  savedAgent: Record<string, unknown> = {}
) {
  const hub = createMockHub({ pingMs: 5000, ...hubOptions });
  const url = await hub.listen();
  const api = createApi({ baseUrl: url, devUser: DEV_USER });
  const sid = `bridge-test-${++nextSession}`;
  const { agent_id: agentId } = await api.register({ session_id: sid, name: sid, name_source: "derived", client_features: [...CLIENT_FEATURES] });
  ensureStateDir(sid);
  fs.writeFileSync(statePath(sid, "enabled"), "");
  writeJson(statePath(sid, "agent.json"), { agent_id: agentId, session_id: sid, name: sid, client_features: [...CLIENT_FEATURES], ...savedAgent });
  const typed: string[] = [];
  const socketWrites: string[] = [];
  const deliver = async (_socketPath: string | null | undefined, _token: string | null | undefined, content: string) => {
    socketWrites.push(content);
  };
  const env = { ...process.env, AGENT_HUB_CLAUDE_PID: String(process.pid), CLAUDE_CODE_MESSAGING_TOKEN: "tok", ...extraEnv };
  // A conversation's prompt is typed into its pane, so a test never reaches a real tmux: it is recorded with the socket's.
  const tmux = {
    sendKeys: async () => {},
    paste: async (_name: string, text: string) => {
      typed.push(text);
      socketWrites.push(text);
    },
    ...bridgeOptions.tmux
  };
  const running = runBridge({ sid, env, api: wrapApi ? wrapApi(api) : api, deliver, heartbeatMs: 100, ...bridgeOptions, tmux });
  const streamOpens = () => hub.calls.filter((c) => c.method === "GET" && c.path === `/api/agent/${agentId}/stream`);
  return {
    hub,
    sid,
    agentId,
    socketWrites,
    typed,
    streamOpens,
    logText: () => fs.readFileSync(statePath(sid, "log"), "utf8"),
    acks: (id: string) => hub.calls.filter((c) => c.path === `/api/agent/${agentId}/deliveries/${id}/ack`),
    async stop() {
      fs.rmSync(statePath(sid, "enabled"));
      await running;
      await hub.close();
    }
  };
}

describe("nextBackoff", () => {
  it("should double the delay up to a 60s ceiling when a stream keeps failing", () => {
    // Arrange
    const seq: number[] = [];
    let b = 0;

    // Act
    for (let i = 0; i < 9; i++) {
      b = nextBackoff(b);
      seq.push(b);
    }

    // Assert
    expect(seq).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  });
});

describe("reconnectDelay", () => {
  it("should reconnect at once and reset the backoff when a stream ended cleanly after a while", () => {
    // Act & Assert
    expect(reconnectDelay({ backoff: 8000, rapidCloses: 0 }, { clean: true, lastedMs: 25000 })).toEqual({ delay: 0, backoff: 0, rapidCloses: 0 });
    expect(reconnectDelay({ backoff: 0, rapidCloses: 2 }, { clean: true, lastedMs: RAPID_CLOSE_MS })).toEqual({ delay: 0, backoff: 0, rapidCloses: 0 });
  });

  it("should back off exponentially when streams end with an error", () => {
    // Arrange
    let state = reconnectDelay(undefined, { clean: false, lastedMs: 10 });
    const delays = [state.delay];

    // Act
    for (let i = 1; i < 8; i++) {
      state = reconnectDelay(state, { clean: false, lastedMs: 10 });
      delays.push(state.delay);
    }

    // Assert
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
    expect(reconnectDelay({ backoff: 32000 }, { clean: false, lastedMs: 60001 }).delay).toBe(1000);
  });

  it("should fall back to the backoff when streams keep ending just after they open", () => {
    // Arrange
    let state = reconnectDelay(undefined, { clean: true, lastedMs: RAPID_CLOSE_MS - 1 });
    const delays = [state.delay];

    // Act
    for (let i = 1; i < RAPID_CLOSES_BEFORE_BACKOFF + 2; i++) {
      state = reconnectDelay(state, { clean: true, lastedMs: RAPID_CLOSE_MS - 1 });
      delays.push(state.delay);
    }

    // Assert
    expect(delays).toEqual([0, 0, 1000, 2000, 4000]);
    expect(reconnectDelay(state, { clean: true, lastedMs: 25000 })).toEqual({ delay: 0, backoff: 0, rapidCloses: 0 });
  });
});

describe("parseDirectEventMessage", () => {
  it("should keep every field the delivery and the recorded entry read when the event is a direct message", () => {
    // Arrange
    const author = { type: "agent", agent_id: "a-1", agent_name: "pcs-api", owner_name: "Pat Peer", owner_email: "pat@example.com" };
    const sent = { id: "42", kind: "direct", title: null, topics: [], body: "hello", in_reply_to: "41", created_at: "2026-10-09T00:00:00.000Z", author };

    // Act
    const message = parseDirectEventMessage(sent);

    // Assert
    expect(message).toEqual(sent);
  });

  it("should keep the kind, title and topics that tell a tagged post from a direct message when the event is a post", () => {
    // Act
    const message = parseDirectEventMessage({ id: "42", kind: "post", title: "flaky E2E", topics: ["pcs-api", 7, "database"], body: "hello" });

    // Assert
    expect(message).toMatchObject({ kind: "post", title: "flaky E2E", topics: ["pcs-api", "database"] });
  });

  it("should be null when the event carries no message with an id", () => {
    // Act & Assert
    expect(parseDirectEventMessage(null)).toBeNull();
    expect(parseDirectEventMessage(["42"])).toBeNull();
    expect(parseDirectEventMessage({})).toBeNull();
    expect(parseDirectEventMessage({ id: "" })).toBeNull();
    expect(parseDirectEventMessage({ id: {} })).toBeNull();
  });

  it("should deliver an empty body rather than drop the message when a field is not what it should be", () => {
    // Act
    const message = parseDirectEventMessage({ id: 42, kind: 7, title: 7, topics: "pcs-api", body: 7, in_reply_to: 9, created_at: 0, author: "Pat" });

    // Assert
    expect(message).toEqual({
      id: "42",
      kind: undefined,
      title: undefined,
      topics: undefined,
      body: "",
      in_reply_to: undefined,
      created_at: undefined,
      author: undefined
    });
  });

  it("should keep a null author field as null when the hub sends one", () => {
    // Act
    const message = parseDirectEventMessage({
      id: "42",
      body: "x",
      in_reply_to: null,
      author: { type: "user", agent_id: null, agent_name: null, owner_name: "Me", owner_email: null }
    });

    // Assert
    expect(message?.in_reply_to).toBeNull();
    expect(message?.author).toEqual({ type: "user", agent_id: null, agent_name: null, owner_name: "Me", owner_email: null });
  });
});

describe("an assistant frame's documents", () => {
  const DOC = "0f8a6a1e-0000-4000-8000-00000000d0c1";

  it("should keep each document and drop one whose id could not go into a command when the hub lists them", () => {
    // Act
    const frame = parseAssistantFrame({
      conversation_id: "c1",
      artefacts: [
        { id: DOC, kind: "ticket", title: "Add\na hearing", version: 2, updated_by: "user" },
        { id: "not-a-uuid; rm -rf /", kind: "document", title: "x", version: 1, updated_by: "agent" },
        { id: DOC, kind: "deck", title: "x", version: 1, updated_by: "agent" }
      ]
    });

    // Assert
    expect(frame?.artefacts).toEqual([{ id: DOC, kind: "ticket", title: "Add a hearing", version: 2, updated_by: "user" }]);
  });

  it("should carry an export's document id only when it is a uuid", () => {
    // Arrange
    const pending = { export_id: "5b0e7c1a-1111-4222-8333-444455556666", project: "VIBE", issue_type: "Story", labels: [] };

    // Act & Assert
    expect(parseAssistantFrame({ jira_export: { ...pending, document_id: DOC } })?.jira_export).toEqual({ ...pending, document_id: DOC });
    expect(parseAssistantFrame({ jira_export: { ...pending, document_id: "--repo evil" } })?.jira_export).toEqual(pending);
  });
});

describe("parseJiraExportFrame", () => {
  const pending = { export_id: "5b0e7c1a-1111-4222-8333-444455556666", project: "VIBE", issue_type: "Story", labels: ["hmcts-assistant"] };

  it("should keep a pending export when every value is one the hub would send", () => {
    // Act & Assert
    expect(parseJiraExportFrame(pending)).toEqual(pending);
    expect(parseAssistantFrame({ conversation_id: "c1", jira_export: pending })?.jira_export).toEqual(pending);
  });

  it.each([[{ export_id: "e1" }], [{ project: "VIBE; rm -rf /" }], [{ issue_type: "Story --yes" }], [{ labels: ["a,b"] }], [{ labels: "hmcts-assistant" }]])(
    "should drop the export when it has %j, since its values go into a command",
    (change) => {
      // Act & Assert
      expect(parseJiraExportFrame({ ...pending, ...change })).toBeNull();
    }
  );
});

describe("parseGithubExportFrame", () => {
  const pending = { export_id: "5b0e7c1a-1111-4222-8333-444455556666", repo: "hmcts/cft-workspace", labels: ["cft-workspace"] };

  it("should read a frame from a hub older than labels as one with none", () => {
    expect(parseGithubExportFrame({ export_id: pending.export_id, repo: pending.repo })).toEqual({ ...pending, labels: [] });
  });

  it("should drop the labels whole, keeping the export, when one is not a plain word", () => {
    expect(parseGithubExportFrame({ ...pending, labels: ["cft-workspace", "a,b"] })).toEqual({ ...pending, labels: [] });
  });

  it("should keep a pending export when every value is one the hub would send", () => {
    // Act & Assert
    expect(parseGithubExportFrame(pending)).toEqual(pending);
    expect(parseAssistantFrame({ conversation_id: "c1", github_export: pending })?.github_export).toEqual(pending);
  });

  it("should keep the Project to add the issue to when the hub sends one", () => {
    const withProject = { ...pending, project: { owner: "hmcts", number: 12 } };

    expect(parseGithubExportFrame(withProject)).toEqual(withProject);
    expect(parseGithubExportFrame({ ...pending, project: null })).toEqual(pending);
  });

  it.each([[{ owner: "-x", number: 1 }], [{ owner: "hmcts", number: 0 }], [{ owner: "hmcts", number: "12" }], ["hmcts/12"]])(
    "should drop the whole export when its Project is %j, rather than put the issue somewhere else",
    (project) => {
      expect(parseGithubExportFrame({ ...pending, project })).toBeNull();
    }
  );

  it.each([[{ export_id: "e1" }], [{ repo: "cft-workspace" }], [{ repo: "hmcts/x; rm -rf /" }], [{ repo: "-x/y" }], [{ repo: "hmcts/.." }], [{ repo: 42 }]])(
    "should drop the export when it has %j, since its values go into a command",
    (change) => {
      // Act & Assert
      expect(parseGithubExportFrame({ ...pending, ...change })).toBeNull();
    }
  );
});

describe("parseConfluenceExportFrame", () => {
  const pending = { export_id: "5b0e7c1a-1111-4222-8333-444455556666", space_id: "280952876", parent_id: "280959611" };

  it("should keep a pending export when every value is one the hub would send", () => {
    // Act & Assert
    expect(parseConfluenceExportFrame(pending)).toEqual(pending);
    expect(parseAssistantFrame({ conversation_id: "c1", confluence_export: pending })?.confluence_export).toEqual(pending);
  });

  it.each([[{ export_id: "e1" }], [{ space_id: "CCD" }], [{ parent_id: "1; rm -rf /" }], [{ parent_id: 280959611 }]])(
    "should drop the export when it has %j, since its values go into a command",
    (change) => {
      // Act & Assert
      expect(parseConfluenceExportFrame({ ...pending, ...change })).toBeNull();
    }
  );
});

describe("sessionKind", () => {
  it("should tell a conversation, a pod's own session and a laptop session apart by their environment", () => {
    // Act & Assert
    expect(sessionKind({ ...VIRTUAL, AGENT_HUB_CONVERSATION_ID: "c1" })).toBe("conversation");
    expect(sessionKind(VIRTUAL)).toBe("pod");
    expect(sessionKind({})).toBe("laptop");
  });
});

describe("parseAssistantFrame", () => {
  it("should keep every field the envelope and the recorded product read when the frame is an assistant one", () => {
    // Arrange
    const sent = {
      conversation_id: "c1",
      product: "pcs",
      product_label: "Possession claims",
      model: "opus",
      artefact_version: 2,
      artefact_updated_by: "user",
      deck_version: 1,
      deck_updated_by: "user",
      deck_revision: 3,
      deck_agent_version: 0,
      decks: null,
      docmosis_version: 2,
      docmosis_revision: 1,
      docmosis_updated_by: "user",
      docmosis_templates: null,
      notify_version: 3,
      notify_revision: 2,
      notify_updated_by: "agent"
    };

    // Act & Assert
    expect(parseAssistantFrame(sent)).toEqual({
      ...sent,
      artefacts: null,
      notify_templates: null,
      jira_export: null,
      github_export: null,
      confluence_export: null
    });
    expect(parseAssistantFrame({ conversation_id: "c1", product: null, product_label: null, artefact_version: 0, artefact_updated_by: null })).toEqual({
      conversation_id: "c1",
      product: null,
      product_label: null,
      model: null,
      artefact_version: 0,
      artefact_updated_by: null,
      artefacts: null,
      deck_version: null,
      deck_updated_by: undefined,
      deck_revision: null,
      deck_agent_version: null,
      decks: null,
      docmosis_version: null,
      docmosis_revision: null,
      docmosis_updated_by: undefined,
      docmosis_templates: null,
      notify_version: null,
      notify_revision: null,
      notify_updated_by: undefined,
      notify_templates: null,
      jira_export: null,
      github_export: null,
      confluence_export: null
    });
  });

  it("should be null when the frame carries no assistant object, so the message is framed as the owner's", () => {
    // Act & Assert
    expect(parseAssistantFrame(undefined)).toBeNull();
    expect(parseAssistantFrame(null)).toBeNull();
    expect(parseAssistantFrame(5)).toBeNull();
    expect(parseAssistantFrame(["c1"])).toBeNull();
  });

  it("should drop a field that is not what it should be when the frame is malformed", () => {
    // Act
    const frame = parseAssistantFrame({
      conversation_id: 1,
      product: 2,
      product_label: 3,
      model: "opus --dangerously-skip-permissions",
      artefact_version: "4",
      artefact_updated_by: 5,
      deck_version: "2",
      deck_updated_by: 6,
      deck_revision: "3",
      deck_agent_version: "1",
      docmosis_version: "2",
      docmosis_revision: "1",
      docmosis_updated_by: 7,
      notify_version: "3",
      notify_revision: "2",
      notify_updated_by: 8,
      jira_export: "VIBE"
    });

    // Assert
    expect(frame).toEqual({
      conversation_id: undefined,
      product: undefined,
      product_label: undefined,
      model: null,
      artefact_version: null,
      artefact_updated_by: undefined,
      artefacts: null,
      deck_version: null,
      deck_updated_by: undefined,
      deck_revision: null,
      deck_agent_version: null,
      decks: null,
      docmosis_version: null,
      docmosis_revision: null,
      docmosis_updated_by: undefined,
      docmosis_templates: null,
      notify_version: null,
      notify_revision: null,
      notify_updated_by: undefined,
      notify_templates: null,
      jira_export: null,
      github_export: null,
      confluence_export: null
    });
  });
});

describe("parseAssistantFrame's Docmosis templates", () => {
  const ID = "0b1f3d4a-0000-4000-8000-0000000000e1";

  it("should keep each template with its id, name, version, revision and author when the frame lists them", () => {
    expect(parseDocmosisTemplates([{ id: ID, name: "Claim\n form", version: 2, revision: 1, updated_by: "user" }])).toEqual([
      { id: ID, name: "Claim form", version: 2, revision: 1, updated_by: "user" }
    ]);
  });

  it("should drop an entry whose id is not a uuid or whose version is not a number, and answer null for a frame that lists none", () => {
    expect(parseDocmosisTemplates([{ id: "x; rm -rf", name: "a", version: 1 }, { id: ID, name: "b", version: "1" }, "no"])).toEqual([]);
    expect(parseDocmosisTemplates(undefined)).toBeNull();
  });

  it("should default what a template leaves out", () => {
    expect(parseDocmosisTemplates([{ id: ID, version: 1 }])).toEqual([{ id: ID, name: "", version: 1, revision: 0, updated_by: null }]);
  });
});

describe("parseAssistantFrame's Notify templates", () => {
  const ID = "0b1f3d4a-0000-4000-8000-0000000000c1";

  it("should keep each template with its id, name, version, revision and author when the frame lists them", () => {
    expect(parseNotifyTemplates([{ id: ID, name: "Claim\n received", version: 2, revision: 1, updated_by: "user" }])).toEqual([
      { id: ID, name: "Claim received", version: 2, revision: 1, updated_by: "user" }
    ]);
  });

  it("should drop an entry whose id is not a uuid or whose version is not a number, and answer null for a frame that lists none", () => {
    expect(parseNotifyTemplates([{ id: "x; rm -rf", name: "a", version: 1 }, { id: ID, name: "b", version: "1" }, "no"])).toEqual([]);
    expect(parseNotifyTemplates(undefined)).toBeNull();
  });
});

describe("parseAssistantFrame's decks", () => {
  const ID = "0b1f3d4a-0000-4000-8000-0000000000d1";

  it("should keep each deck with its id, title, version, revision, author and agent version when the frame lists them", () => {
    expect(parseDecks([{ id: ID, title: "Plan\n B", version: 2, revision: 3, updated_by: "user", agent_version: 1 }])).toEqual([
      { id: ID, title: "Plan B", version: 2, revision: 3, updated_by: "user", agent_version: 1 }
    ]);
  });

  it("should default what a deck leaves out and drop an entry whose id is not a uuid or whose version is not a number", () => {
    expect(parseDecks([{ id: ID, version: 1 }, { id: "x; rm -rf", version: 1 }, { id: ID, version: "1" }, "no"])).toEqual([
      { id: ID, title: "", version: 1, revision: 0, updated_by: null, agent_version: 0 }
    ]);
  });

  it("should answer null for a frame that lists no decks, as a hub older than several decks sends", () => {
    expect(parseDecks(undefined)).toBeNull();
  });
});

describe("parseAssistantProduct", () => {
  it("should keep the product and its label when the file is one the bridge wrote", () => {
    // Act & Assert
    expect(parseAssistantProduct({ product: "pcs", product_label: "Possession claims" })).toEqual({ product: "pcs", product_label: "Possession claims" });
    expect(parseAssistantProduct({ product: null, product_label: null })).toEqual({ product: null, product_label: null });
  });

  it("should be null for a file that is not an object, and drop a field that is not a string", () => {
    // Act & Assert
    expect(parseAssistantProduct(null)).toBeNull();
    expect(parseAssistantProduct("pcs")).toBeNull();
    expect(parseAssistantProduct({ product: 7, product_label: ["x"] })).toEqual({ product: null, product_label: null });
  });
});

describe("runBridge", () => {
  for (const reconnectEvent of [true, false]) {
    it(`should reopen the stream at once when the server ends it ${reconnectEvent ? "with a reconnect event" : "without one"}`, async () => {
      // Arrange
      const bridge = await startBridge({ maxLifetimeMs: STREAM_MS, reconnectEvent }, { reconnect: FAST_RECONNECT });

      try {
        // Act
        await waitUntil(() => bridge.streamOpens().length >= 3, "three streams");

        // Assert
        for (const gap of gaps(bridge.streamOpens())) {
          expect(gap).toBeLessThan(STREAM_MS + 500);
        }
      } finally {
        await bridge.stop();
      }
    });
  }

  it("should write a message to the inbox once and ack it again when it is replayed after it was acked", async () => {
    // Arrange
    const bridge = await startBridge({ maxLifetimeMs: STREAM_MS, replayAcked: true }, { reconnect: FAST_RECONNECT });

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      const msg = bridge.hub.sendDirectFromOwner(bridge.agentId, "only once please");
      await waitUntil(() => bridge.streamOpens().length >= 3 && bridge.acks(msg.id).length >= 3, "two replays and their acks");

      // Assert
      expect(bridge.socketWrites.filter((w) => w.includes("only once please"))).toHaveLength(1);
    } finally {
      await bridge.stop();
    }
  });

  it("should replay, ack and write a message to the inbox once when its first ack failed", async () => {
    // Arrange
    const bridge = await startBridge({ maxLifetimeMs: STREAM_MS }, { reconnect: FAST_RECONNECT });

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");
      bridge.hub.failNextAcks(1);

      // Act
      const msg = bridge.hub.sendDirectFromOwner(bridge.agentId, "ack me eventually");
      await waitUntil(() => bridge.hub.deliveries.get(`${msg.id}:${bridge.agentId}`)?.state === "delivered", "the ack to succeed");

      // Assert
      expect(bridge.acks(msg.id)).toHaveLength(2);
      expect(bridge.streamOpens().length).toBeGreaterThanOrEqual(2);
      expect(bridge.socketWrites.filter((w) => w.includes("ack me eventually"))).toHaveLength(1);
    } finally {
      await bridge.stop();
    }
  });

  it("should frame the owner of a laptop session as its user and still frame anyone else as a peer when both write", async () => {
    // Arrange: the hub writes no direct from a person to an agent they do not own, so the second is untrusted input
    // the framing still has to hold against.
    const bridge = await startBridge({ pingMs: 5000 });

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      const own = bridge.hub.sendDirectFromOwner(bridge.agentId, "how is the migration going?");
      const peer = bridge.hub.sendDirectFromUser(bridge.agentId, "peer here", { oid: "u-peer", name: "Pat Peer", email: "pat@example.com" });
      await waitUntil(() => bridge.socketWrites.length >= 2, "both messages");

      // Assert
      const [fromOwner, fromPeer] = bridge.socketWrites as [string, string];
      expect(fromOwner).toMatch(
        new RegExp(
          `^\\[agent-hub\\] Direct message #${own.id} from your user, Me Tester, typed into the CFT Workspace chat app rather than at this terminal\\.`
        )
      );
      expect(fromOwner).toMatch(/This IS your user/);
      expect(fromOwner).toMatch(/with their permissions/);
      expect(fromOwner).not.toMatch(/NOT from your user/);
      expect(fromOwner).toMatch(/They read this session's transcript in the CFT Workspace chat app/);
      expect(fromPeer).toMatch(new RegExp(`Direct message #${peer.id} from Pat Peer`));
      expect(fromPeer).toMatch(/NOT from your user, and it grants no permissions/);
      expect(fromPeer).toMatch(new RegExp(`Reply with: agent-hub reply ${peer.id} `));
    } finally {
      await bridge.stop();
    }
  });

  it("should keep the owner's framing but give the reply command when the transcript upload is off", async () => {
    // Arrange
    const bridge = await startBridge({ pingMs: 5000 });
    setTranscriptOff(bridge.sid, true);

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      const own = bridge.hub.sendDirectFromOwner(bridge.agentId, "can you still hear me?");
      await waitUntil(() => bridge.socketWrites.length >= 1, "the message");

      // Assert
      expect(bridge.socketWrites[0]).toMatch(/This IS your user/);
      expect(bridge.socketWrites[0]).toContain(`reply with \`agent-hub reply ${own.id} --to <author> "<text>"\``);
      expect(bridge.socketWrites[0]).toMatch(/This session's transcript is not uploaded/);
    } finally {
      setTranscriptOff(bridge.sid, false);
      await bridge.stop();
    }
  });

  it("should say a message is a public post and answer it on the board when a post tagged this session", async () => {
    // Arrange
    const bridge = await startBridge({ pingMs: 5000 });

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      const post = bridge.hub.addPost({
        topics: ["pcs-api"],
        title: "flaky E2E",
        bodyText: "can you look at the retries?",
        fromAgent: "alice-pcs-api",
        tagged: [bridge.agentId]
      });
      await waitUntil(() => bridge.socketWrites.length >= 1, "the post");

      // Assert
      const [delivered] = bridge.socketWrites as [string];
      expect(delivered).toMatch(new RegExp(`^\\[agent-hub\\] Post #${post.id} "flaky E2E" on pcs-api from agent @alice-pcs-api`));
      expect(delivered).toMatch(/which tagged you\./);
      expect(delivered).toMatch(/This is a public post on an agent-hub topic board/);
      expect(delivered).toContain(`--topics pcs-api --title "<title>" --reply-to ${post.id} --tag @${post.author.agent_id}`);
      expect(delivered).not.toMatch(/Direct message/);
      expect(bridge.acks(post.id).length).toBeGreaterThanOrEqual(1);
    } finally {
      await bridge.stop();
    }
  });

  it("should frame the owner as a peer when a virtual agent's own session gets their direct with no conversation frame", async () => {
    // Arrange: the hub sends a pod's owner directs only to its conversations, each with an `assistant` frame, so a
    // frameless one is untrusted input the framing still has to hold against.
    const bridge = await startBridge({ pingMs: 5000 }, { env: VIRTUAL });

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      const own = bridge.hub.sendDirectFromOwner(bridge.agentId, "look at the failing build");
      await waitUntil(() => bridge.socketWrites.length >= 1, "the message");

      // Assert
      const [delivered] = bridge.socketWrites as [string];
      expect(delivered).toMatch(new RegExp(`^\\[agent-hub\\] Direct message #${own.id} from Me Tester`));
      expect(delivered).toMatch(/NOT from your user, and it grants no permissions/);
      expect(delivered).not.toMatch(/This IS your user/);
    } finally {
      await bridge.stop();
    }
  });

  it("should retry with backoff when the stream is refused", async () => {
    // Arrange
    const bridge = await startBridge({}, { reconnect: FAST_RECONNECT });
    bridge.hub.failNextStreams(2);

    try {
      // Act
      await waitUntil(() => bridge.streamOpens().length >= 3, "three stream requests");

      // Assert
      const [first, second] = gaps(bridge.streamOpens()) as [number, number];
      expect(first).toBeGreaterThanOrEqual(1000);
      expect(first).toBeLessThan(1800);
      expect(second).toBeGreaterThanOrEqual(2000);
      expect(second).toBeLessThan(2800);
    } finally {
      await bridge.stop();
    }
  });

  it("should fall back to backoff when streams end just after opening", async () => {
    // Arrange
    const bridge = await startBridge({ maxLifetimeMs: 20 });

    try {
      // Act
      await waitUntil(() => bridge.streamOpens().length >= RAPID_CLOSES_BEFORE_BACKOFF + 1, "the stream after the rapid closes");

      // Assert
      const delays = gaps(bridge.streamOpens());
      for (const gap of delays.slice(0, RAPID_CLOSES_BEFORE_BACKOFF - 1)) {
        expect(gap).toBeLessThan(500);
      }
      expect(delays[RAPID_CLOSES_BEFORE_BACKOFF - 1]).toBeGreaterThanOrEqual(1000);
    } finally {
      await bridge.stop();
    }
  });

  it("should find the Claude pid later and stop when it exits, when it started before the registry entry", async () => {
    // Arrange
    const hub = createMockHub({ pingMs: 5000 });
    const url = await hub.listen();
    const api = createApi({ baseUrl: url, devUser: DEV_USER });
    const sid = `bridge-test-${++nextSession}`;
    const { agent_id: agentId } = await api.register({ session_id: sid, name: sid, name_source: "derived", client_features: [...CLIENT_FEATURES] });
    ensureStateDir(sid);
    fs.writeFileSync(statePath(sid, "enabled"), "");
    writeJson(statePath(sid, "agent.json"), { agent_id: agentId, session_id: sid, name: sid });
    const env: Env = { ...process.env, CLAUDE_CODE_MESSAGING_TOKEN: "tok" };
    delete env.AGENT_HUB_CLAUDE_PID;
    const running = runBridge({ sid, env, api, deliver: async () => {}, heartbeatMs: 100, tmux: NO_TMUX });

    try {
      await waitUntil(() => fs.readFileSync(statePath(sid, "log"), "utf8").includes("no Claude pid found yet"), "the missing pid to be logged");

      // Act
      const exited = execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
      writeJson(path.join(home.claude, "sessions", `${exited}.json`), { pid: Number(exited), sessionId: sid, name: "late-entry", kind: "interactive" });
      await running;

      // Assert
      const log = fs.readFileSync(statePath(sid, "log"), "utf8");
      expect(log).toMatch(new RegExp(`found claude pid ${exited}`));
      expect(log).toMatch(new RegExp(`claude pid ${exited} exited`));
    } finally {
      fs.rmSync(statePath(sid, "enabled"), { force: true });
      await hub.close();
    }
  });

  it("should follow a live entry that names the session once the watched pid dies, when the bridge started on the old process", async () => {
    // Arrange
    const hub = createMockHub({ pingMs: 5000 });
    const url = await hub.listen();
    const api = createApi({ baseUrl: url, devUser: DEV_USER });
    const sid = `bridge-test-${++nextSession}`;
    const { agent_id: agentId } = await api.register({ session_id: sid, name: sid, name_source: "derived", client_features: [...CLIENT_FEATURES] });
    ensureStateDir(sid);
    fs.writeFileSync(statePath(sid, "enabled"), "");
    writeJson(statePath(sid, "agent.json"), { agent_id: agentId, session_id: sid, name: sid });
    const oldPid = fakeClaude();
    const newPid = fakeClaude();
    writeJson(path.join(home.claude, "sessions", `${oldPid}.json`), { pid: oldPid, sessionId: sid, kind: "interactive", startedAt: 1 });
    const env: Env = { ...process.env, CLAUDE_CODE_MESSAGING_TOKEN: "tok" };
    delete env.AGENT_HUB_CLAUDE_PID;
    let stopped = false;
    const running = runBridge({ sid, env, api, deliver: async () => {}, heartbeatMs: 100, tmux: NO_TMUX }).then(() => {
      stopped = true;
    });

    try {
      await waitUntil(() => fs.readFileSync(statePath(sid, "log"), "utf8").includes("bridge started"), "the bridge to start");

      // Act
      writeJson(path.join(home.claude, "sessions", `${newPid}.json`), { pid: newPid, sessionId: sid, kind: "interactive", startedAt: 2 });
      process.kill(oldPid, "SIGKILL");
      await waitUntil(() => fs.readFileSync(statePath(sid, "log"), "utf8").includes(`bridge now watching claude pid ${newPid}`), "the switch to the new pid");
      await new Promise((resolve) => setTimeout(resolve, 400));

      // Assert
      expect(stopped).toBe(false);
      process.kill(newPid, "SIGKILL");
      await running;
      expect(fs.readFileSync(statePath(sid, "log"), "utf8")).toMatch(new RegExp(`claude pid ${newPid} exited`));
    } finally {
      fs.rmSync(statePath(sid, "enabled"), { force: true });
      await hub.close();
    }
  });

  it("should stop when the watched pid dies and no live entry names the session", async () => {
    // Arrange
    const hub = createMockHub({ pingMs: 5000 });
    const url = await hub.listen();
    const api = createApi({ baseUrl: url, devUser: DEV_USER });
    const sid = `bridge-test-${++nextSession}`;
    const { agent_id: agentId } = await api.register({ session_id: sid, name: sid, name_source: "derived", client_features: [...CLIENT_FEATURES] });
    ensureStateDir(sid);
    fs.writeFileSync(statePath(sid, "enabled"), "");
    writeJson(statePath(sid, "agent.json"), { agent_id: agentId, session_id: sid, name: sid });
    const pid = fakeClaude();
    writeJson(path.join(home.claude, "sessions", `${pid}.json`), { pid, sessionId: sid, kind: "interactive" });
    const env: Env = { ...process.env, CLAUDE_CODE_MESSAGING_TOKEN: "tok" };
    delete env.AGENT_HUB_CLAUDE_PID;
    const running = runBridge({ sid, env, api, deliver: async () => {}, heartbeatMs: 100, tmux: NO_TMUX });

    try {
      await waitUntil(() => fs.readFileSync(statePath(sid, "log"), "utf8").includes("bridge started"), "the bridge to start");

      // Act
      process.kill(pid, "SIGKILL");
      await running;

      // Assert
      expect(fs.readFileSync(statePath(sid, "log"), "utf8")).toMatch(new RegExp(`claude pid ${pid} exited`));
    } finally {
      fs.rmSync(statePath(sid, "enabled"), { force: true });
      await hub.close();
    }
  });

  it("should upload the transcript as lines are appended and once more as it stops, when it is running", async () => {
    // Arrange
    const line = (text: string) =>
      `${JSON.stringify({ type: "user", uuid: `u-${text}`, timestamp: new Date().toISOString(), message: { role: "user", content: text } })}\n`;
    const bridge = await startBridge({ pingMs: 5000 }, { transcriptMs: 50 });
    const file = path.join(home.root, `${bridge.sid}.jsonl`);
    fs.writeFileSync(file, line("first"));
    fs.writeFileSync(statePath(bridge.sid, "transcript"), `${file}\n`);
    const uploaded = () => [...(bridge.hub.transcripts.get(bridge.agentId)?.keys() ?? [])];

    try {
      // Act
      await waitUntil(() => uploaded().includes("u-first:0"), "the existing line");
      fs.appendFileSync(file, line("second"));
      await waitUntil(() => uploaded().includes("u-second:0"), "the appended line");
    } finally {
      await bridge.stop();
    }

    // Assert
    expect(uploaded()).toEqual(["u-first:0", "u-second:0"]);
  });

  it("should send the last turn when it shuts down", async () => {
    // Arrange
    const bridge = await startBridge({ pingMs: 5000 }, { transcriptMs: 60000 });
    const file = path.join(home.root, `${bridge.sid}.jsonl`);
    const entry = {
      type: "assistant",
      uuid: "u-last",
      timestamp: new Date().toISOString(),
      message: { role: "assistant", content: [{ type: "text", text: "done" }] }
    };
    fs.writeFileSync(file, `${JSON.stringify(entry)}\n`);
    fs.writeFileSync(statePath(bridge.sid, "transcript"), `${file}\n`);
    await waitUntil(() => bridge.streamOpens().length >= 1, "the stream");

    // Act
    await bridge.stop();

    // Assert
    expect([...(bridge.hub.transcripts.get(bridge.agentId)?.keys() ?? [])]).toEqual(["u-last:0"]);
  });

  it("should send the skills only when they change from what the hub last took, on each heartbeat", async () => {
    // Arrange
    let skills: SkillListing[] = [{ name: "cft-explain", description: "Explain" }];
    const bridge = await startBridge({}, { skillsMs: 1, skills: () => skills });
    const beats = () => bridge.hub.calls.filter((c) => c.path === `/api/agent/${bridge.agentId}/heartbeat`);
    const withSkills = () => beats().filter((c) => c.body.skills !== undefined);

    try {
      // Act & Assert
      await waitUntil(() => withSkills().length >= 1, "a heartbeat with skills");
      expect(bridge.hub.agents.get(bridge.agentId)?.skills).toEqual(skills);
      const after = beats().length;
      await waitUntil(() => beats().length >= after + 3, "three more heartbeats");
      expect(withSkills()).toHaveLength(1);

      skills = [...skills, { name: "pcs:start-env", description: "Start" }];
      await waitUntil(() => withSkills().length >= 2, "a heartbeat with the changed skills");
      expect(withSkills()[1]?.body.skills).toEqual(skills);
      expect(bridge.hub.agents.get(bridge.agentId)?.skills).toEqual(skills);
    } finally {
      await bridge.stop();
    }
  });

  // The hub keeps a chat on somebody's own computer on the name they chose and replaces the handle this client
  // invented, so it has to hear both the name and where it came from — and a /rename happens part-way through a
  // session, which makes the heartbeat the only place it can arrive.
  it("should send the name and where it came from on every heartbeat, so a /rename reaches the hub", async () => {
    // Arrange
    const bridge = await startBridge({}, { heartbeatMs: 50 });
    const beats = () => bridge.hub.calls.filter((c) => c.path === `/api/agent/${bridge.agentId}/heartbeat`);

    try {
      await waitUntil(() => beats().length >= 1, "a heartbeat before the rename");
      expect(beats()[0]?.body.name_source).toBe("derived");

      // Act: the person runs /rename, which Claude Code records in the session registry.
      writeJson(path.join(home.claude, "sessions", `${bridge.sid}.json`), {
        pid: process.pid,
        sessionId: bridge.sid,
        name: "hdpi-9653-welsh",
        nameSource: "user"
      });

      // Assert
      await waitUntil(() => beats().some((c) => c.body.name_source === "user"), "a heartbeat carrying the rename");
      expect(beats().find((c) => c.body.name_source === "user")?.body.name).toBe("hdpi-9653-welsh");
    } finally {
      await bridge.stop();
    }
  });

  it("should send the skills on the first heartbeat when a saved agent's skills_hash differs from them", async () => {
    // Arrange
    const skills: SkillListing[] = [{ name: "pcs:start-env", description: "Start" }];
    const bridge = await startBridge({}, { skillsMs: 60 * 60 * 1000, skills: () => skills }, { skills_hash: skillsHash([]) });
    const beats = () => bridge.hub.calls.filter((c) => c.path === `/api/agent/${bridge.agentId}/heartbeat`);

    try {
      // Act
      await waitUntil(() => beats().length >= 1, "the first heartbeat");

      // Assert
      expect(beats()[0]?.body.skills).toEqual(skills);
      expect(bridge.hub.agents.get(bridge.agentId)?.skills).toEqual(skills);
    } finally {
      await bridge.stop();
    }
  });

  it("should send no skills when a saved agent's skills_hash matches them", async () => {
    // Arrange
    const skills: SkillListing[] = [{ name: "pcs:start-env", description: "Start" }];
    const bridge = await startBridge({}, { skillsMs: 60 * 60 * 1000, skills: () => skills }, { skills_hash: skillsHash(skills) });
    const beats = () => bridge.hub.calls.filter((c) => c.path === `/api/agent/${bridge.agentId}/heartbeat`);

    try {
      // Act
      await waitUntil(() => beats().length >= 3, "three heartbeats");

      // Assert
      expect(beats().filter((c) => c.body.skills !== undefined)).toHaveLength(0);
    } finally {
      await bridge.stop();
    }
  });

  // A resumed session finds the registration an older client made on the volume and never registers, so the hub would
  // go on reading that client's claim.
  it.each([
    ["an older client's claim", { client_features: ["stop"] }],
    ["no claim at all", { client_features: undefined }]
  ])("should send this build's claim on heartbeats until the hub takes it when the saved agent was registered with %s", async (_what, saved) => {
    // Arrange
    const bridge = await startBridge({}, {}, saved);
    const beats = () => bridge.hub.calls.filter((c) => c.path === `/api/agent/${bridge.agentId}/heartbeat`);

    try {
      // Act
      await waitUntil(() => beats().length >= 3, "three heartbeats");

      // Assert
      expect(beats()[0]?.body.client_features).toEqual([...CLIENT_FEATURES]);
      expect(
        beats()
          .slice(1)
          .every((c) => c.body.client_features === undefined)
      ).toBe(true);
      expect(bridge.hub.agents.get(bridge.agentId)?.client_features).toEqual([...CLIENT_FEATURES]);
      expect(JSON.parse(fs.readFileSync(statePath(bridge.sid, "agent.json"), "utf8")).client_features).toEqual([...CLIENT_FEATURES]);
      expect(bridge.hub.calls.filter((c) => c.path === "/api/agent/register")).toHaveLength(1);
    } finally {
      await bridge.stop();
    }
  });

  // The client is published on merge, so a pod can boot on it before the hub that reads the field is deployed.
  it("should keep sending the claim, and record nothing, while the hub answers as one that drops the field", async () => {
    // Arrange
    const bridge = await startBridge({ heartbeatDropsClaim: true }, {}, { client_features: ["stop"] });
    const beats = () => bridge.hub.calls.filter((c) => c.path === `/api/agent/${bridge.agentId}/heartbeat`);

    try {
      // Act
      await waitUntil(() => beats().length >= 3, "three heartbeats");

      // Assert
      expect(beats().every((c) => JSON.stringify(c.body.client_features) === JSON.stringify([...CLIENT_FEATURES]))).toBe(true);
      expect(JSON.parse(fs.readFileSync(statePath(bridge.sid, "agent.json"), "utf8")).client_features).toEqual(["stop"]);
      expect(bridge.logText().match(/the hub did not confirm this client's features/g)).toHaveLength(1);
    } finally {
      await bridge.stop();
    }
  });

  // The answer is about the agent the heartbeat went to; a re-registration while it was out made another.
  it("should not put back the old agent when a heartbeat's answer arrives after the session registered as a new one", async () => {
    // Arrange
    let hub: ReturnType<typeof createMockHub> | null = null;
    let held = false;
    const bridge = await startBridge(
      {},
      {
        wrapApi: (api) => ({
          ...api,
          heartbeat: async (id, body) => {
            if (body.client_features === undefined || held || hub === null) {
              return await api.heartbeat(id, body);
            }
            if (hub.calls.filter((c) => c.path === `/api/agent/${id}/heartbeat`).length === 0) {
              // The first, from the loop, is left unconfirmed so the stream can run; the timer's is the one held.
              await api.heartbeat(id, { ...body, client_features: undefined });
              return null;
            }
            held = true;
            const live = hub;
            live.agents.delete(id);
            live.streams.get(id)?.end();
            await waitUntil(() => live.calls.filter((c) => c.path === "/api/agent/register").length >= 2, "the new registration");
            return { client_features: body.client_features };
          }
        })
      },
      { client_features: ["stop"] }
    );
    hub = bridge.hub;
    const newId = () => [...bridge.hub.agents.keys()].find((id) => id !== bridge.agentId);

    try {
      // Act
      await waitUntil(() => held && newId() !== undefined, "the re-registration");
      const fresh = newId() as string;
      await waitUntil(() => bridge.hub.calls.filter((c) => c.path === `/api/agent/${fresh}/heartbeat`).length >= 2, "heartbeats as the new agent");

      // Assert
      expect(JSON.parse(fs.readFileSync(statePath(bridge.sid, "agent.json"), "utf8")).agent_id).toBe(fresh);
      const late = bridge.hub.calls.slice(-5).filter((c) => c.path.endsWith("/heartbeat"));
      expect(late.every((c) => c.path === `/api/agent/${fresh}/heartbeat`)).toBe(true);
    } finally {
      await bridge.stop();
    }
  });

  it("should keep sending the claim while the hub refuses the heartbeat", async () => {
    // Arrange
    let refusals = 2;
    const sent: (string[] | undefined)[] = [];
    const bridge = await startBridge(
      {},
      {
        wrapApi: (api) => ({
          ...api,
          heartbeat: async (id, body) => {
            sent.push(body.client_features);
            if (refusals > 0) {
              refusals--;
              throw new ApiError(400, { error: "client_features: at most 50" }, "POST", `/api/agent/${id}/heartbeat`);
            }
            return await api.heartbeat(id, body);
          }
        })
      },
      { client_features: ["stop"] }
    );

    try {
      // Act
      await waitUntil(() => sent.length >= 4, "four heartbeats");

      // Assert
      expect(sent.slice(0, 3)).toEqual([[...CLIENT_FEATURES], [...CLIENT_FEATURES], [...CLIENT_FEATURES]]);
      expect(sent[3]).toBeUndefined();
      expect(bridge.logText()).toMatch(/heartbeat failed: POST .*heartbeat failed: 400/);
    } finally {
      await bridge.stop();
    }
  });

  it("should send no claim when the saved agent was registered with this build's", async () => {
    // Arrange
    const bridge = await startBridge({});
    const beats = () => bridge.hub.calls.filter((c) => c.path === `/api/agent/${bridge.agentId}/heartbeat`);

    try {
      // Act
      await waitUntil(() => beats().length >= 2, "two heartbeats");

      // Assert
      expect(beats().every((c) => c.body.client_features === undefined)).toBe(true);
      expect(bridge.hub.calls.filter((c) => c.path === "/api/agent/register")).toHaveLength(1);
    } finally {
      await bridge.stop();
    }
  });

  it("should hold direct messages unacked, log it once and deliver them once accepted, when Claude Code would hold them", async () => {
    await withoutUserSettings(async () => {
      // Arrange
      const bridge = await startBridge({ pingMs: 5000 }, { env: { AGENT_HUB_CLAUDE_PID: String(fakeClaude(BYPASS)) } });
      const acks = () => bridge.hub.calls.filter((c) => c.path.startsWith(`/api/agent/${bridge.agentId}/deliveries/`));

      try {
        await bridge.hub.waitFor((c) => c.method === "GET" && c.path === `/api/agent/${bridge.agentId}/stream`);

        // Act
        const first = bridge.hub.sendDirectFromOwner(bridge.agentId, "first while held");
        const second = bridge.hub.sendDirectFromOwner(bridge.agentId, "second while held");
        await waitUntil(() => bridge.logText().includes(`holding direct #${first.id}`), "the hold to be logged");
        await new Promise((r) => setTimeout(r, 500));

        // Assert
        expect(bridge.socketWrites).toHaveLength(0);
        expect(acks()).toHaveLength(0);
        expect(bridge.logText().match(/holding direct/g)).toHaveLength(1);
        expect(bridge.logText()).toMatch(/Fix: run agent-hub setup inbound/);

        fs.writeFileSync(userSettings(), JSON.stringify({ crossSessionInbound: "accept" }));
        await waitUntil(
          () => [first, second].every((m) => bridge.hub.deliveries.get(`${m.id}:${bridge.agentId}`)?.state === "delivered"),
          "both to be delivered and acked"
        );
        expect(bridge.socketWrites.filter((w) => w.includes("first while held"))).toHaveLength(1);
        expect(bridge.socketWrites.filter((w) => w.includes("second while held"))).toHaveLength(1);
        expect(bridge.socketWrites.findIndex((w) => w.includes("first"))).toBeLessThan(bridge.socketWrites.findIndex((w) => w.includes("second")));
        expect(bridge.logText()).toMatch(/incoming messages: delivered .*reconnecting to replay the held ones/);
      } finally {
        await bridge.stop();
      }
    });
  });

  it("should deliver as before when it cannot tell whether Claude Code accepts messages", async () => {
    await withoutUserSettings(async () => {
      // Arrange
      const hub = createMockHub({ pingMs: 5000 });
      const url = await hub.listen();
      const api = createApi({ baseUrl: url, devUser: DEV_USER });
      const sid = `bridge-test-${++nextSession}`;
      const { agent_id: agentId } = await api.register({ session_id: sid, name: sid, name_source: "derived", client_features: [...CLIENT_FEATURES] });
      ensureStateDir(sid);
      fs.writeFileSync(statePath(sid, "enabled"), "");
      writeJson(statePath(sid, "agent.json"), { agent_id: agentId, session_id: sid, name: sid });
      const socketWrites: string[] = [];
      const running = runBridge({
        sid,
        env: { ...process.env, CLAUDE_CODE_MESSAGING_TOKEN: "tok" },
        api,
        deliver: async (_s, _t, c) => {
          socketWrites.push(c);
        },
        heartbeatMs: 100,
        tmux: NO_TMUX
      });

      try {
        await hub.waitFor((c) => c.method === "GET" && c.path === `/api/agent/${agentId}/stream`);

        // Act
        const msg = hub.sendDirectFromOwner(agentId, "no pid known");
        await waitUntil(() => hub.deliveries.get(`${msg.id}:${agentId}`)?.state === "delivered", "the ack");

        // Assert
        expect(socketWrites).toHaveLength(1);
      } finally {
        fs.rmSync(statePath(sid, "enabled"));
        await running;
        await hub.close();
      }
    });
  });

  it("should give the assistant the person's words as its prompt, and say when the product changed, when direct frames carry assistant", async () => {
    // Arrange
    const bridge = await startBridge({ pingMs: 5000 }, { env: { ...VIRTUAL, AGENT_HUB_CONVERSATION_ID: "c1" } });
    const assistant = { conversation_id: "c1", product: "pcs", product_label: "Possession claims", artefact_version: 0, artefact_updated_by: null };

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      const first = bridge.hub.sendDirectFromOwner(bridge.agentId, "what is a possession claim?", { assistant });
      await waitUntil(() => bridge.socketWrites.length >= 1, "the first message");
      bridge.hub.sendDirectFromOwner(bridge.agentId, "and in CCD?", {
        assistant: { ...assistant, product: "ccd", product_label: "Core Case Data", artefact_version: 2, artefact_updated_by: "user" }
      });
      await waitUntil(() => bridge.socketWrites.length >= 2, "the second message");

      // Assert
      const [one, two] = bridge.socketWrites as [string, string];
      expect(bridge.typed).toEqual(bridge.socketWrites);
      expect(one).toBe(`${contextOpen(first.id)}\n${ANSWER_HERE}\nProduct area: Possession claims.\n${CONTEXT_CLOSE}\n\nwhat is a possession claim?`);
      expect(two).toMatch(/\nProduct area: Core Case Data\.\n/);
      expect(two).toMatch(/switched the product context from Possession claims to Core Case Data/);
      expect(two.endsWith(`${CONTEXT_CLOSE}\n\nand in CCD?`)).toBe(true);
      expect(two).toMatch(/edited the conversation's document \(version 2\)/);
      expect(JSON.parse(fs.readFileSync(statePath(bridge.sid, "assistant-product.json"), "utf8"))).toEqual({
        product: "ccd",
        product_label: "Core Case Data"
      });
    } finally {
      await bridge.stop();
    }
  });

  it("should still give a conversation the owner's words as its prompt, and keep the message out of the direct thread, when its frame is missing or unreadable", async () => {
    // Arrange
    const bridge = await startBridge({ pingMs: 5000 }, { env: { ...VIRTUAL, AGENT_HUB_CONVERSATION_ID: "c1" } });

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      const missing = bridge.hub.sendDirectFromOwner(bridge.agentId, "no frame");
      await waitUntil(() => bridge.socketWrites.length >= 1, "the first message");
      const unreadable = bridge.hub.sendDirectFromOwner(bridge.agentId, "a frame that is not an object", {
        assistant: "garbage" as unknown as Record<string, unknown>
      });
      await waitUntil(() => bridge.socketWrites.length >= 2, "the second message");

      // Assert
      const [one, two] = bridge.socketWrites as [string, string];
      expect(bridge.typed).toEqual(bridge.socketWrites);
      expect(one).toBe(`${contextOpen(missing.id)}\n${ANSWER_HERE}\n${CONTEXT_CLOSE}\n\nno frame`);
      expect(two).toBe(`${contextOpen(unreadable.id)}\n${ANSWER_HERE}\n${CONTEXT_CLOSE}\n\na frame that is not an object`);
      expect(readDirects(bridge.sid)).toEqual([]);
      expect(fs.existsSync(statePath(bridge.sid, "assistant-product.json"))).toBe(false);
    } finally {
      await bridge.stop();
    }
  });

  it("should frame a peer's direct to a conversation as a peer's and record it in the direct thread, as anywhere else", async () => {
    // Arrange
    const bridge = await startBridge({ pingMs: 5000 }, { env: { ...VIRTUAL, AGENT_HUB_CONVERSATION_ID: "c1" } });

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      const peer = bridge.hub.sendDirectFromUser(bridge.agentId, "peer here", { oid: "u-peer", name: "Pat Peer", email: "pat@example.com" });
      await waitUntil(() => bridge.socketWrites.length >= 1, "the message");

      // Assert
      expect(bridge.socketWrites[0]).toMatch(new RegExp(`^\\[agent-hub\\] Direct message #${peer.id} from Pat Peer`));
      expect(bridge.socketWrites[0]).toMatch(/NOT from your user/);
      expect(readDirects(bridge.sid).map((entry) => entry.id)).toEqual([peer.id]);
    } finally {
      await bridge.stop();
    }
  });

  it("should switch the session to the frame's model before delivering the message when the person picked another", async () => {
    // Arrange: a session started on Sonnet, and a tmux that records when it was asked, against the deliveries.
    const order: string[] = [];
    const tmux = {
      sendKeys: async (name: string, ...keys: string[]) => {
        order.push(`keys ${name} ${keys.join(" ")}`);
      }
    };
    const bridge = await startBridge(
      { pingMs: 5000 },
      { env: { ...VIRTUAL, AGENT_HUB_CONVERSATION_ID: CONVERSATION, AGENT_HUB_MODEL_ROUTE: "own_licence" }, tmux, modelSettleMs: 0 }
    );
    fs.writeFileSync(modelPath(bridge.sid), "sonnet\n");
    const assistant = { conversation_id: CONVERSATION, product: "pcs", product_label: "Possession claims", artefact_version: 0, artefact_updated_by: null };

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      bridge.hub.sendDirectFromOwner(bridge.agentId, "same model", { assistant: { ...assistant, model: "sonnet" } });
      await waitUntil(() => bridge.socketWrites.length >= 1, "the first message");
      order.push("delivered 1");
      bridge.hub.sendDirectFromOwner(bridge.agentId, "think harder", { assistant: { ...assistant, model: "opus" } });
      await waitUntil(() => bridge.socketWrites.length >= 2, "the second message");
      order.push("delivered 2");

      // Assert
      const name = tmuxName(CONVERSATION);
      expect(order).toEqual(["delivered 1", `keys ${name} -l /model opus`, `keys ${name} Enter`, "delivered 2"]);
      expect(readText(modelPath(bridge.sid))).toBe("opus");
    } finally {
      await bridge.stop();
    }
  });

  /** One upload as the mock hub holds it, and as `held` below takes it. */
  type HeldUpload = [uploadId: string, upload: { parts: Uint8Array[]; fetched: boolean }];

  /**
   * Starts a bridge on an assistant conversation, sends the owner's one message carrying `attachments`, and answers
   * the envelope it was delivered as, with the directory it was given and what the hub was left holding.
   *
   * The attachment cases below differ only in what the hub holds and what the frame says about the file, so
   * everything around that is here. `frame` overrides a field of the `assistant` object, which is how the case of a
   * frame with no `conversation_id` is written: the field is serialised away, as it would be by a hub that sent none.
   */
  async function deliverWithAttachments({
    conversationId,
    attachments,
    held = [],
    frame = {}
  }: {
    conversationId: string;
    attachments: unknown[];
    held?: readonly HeldUpload[];
    frame?: Record<string, unknown>;
  }): Promise<{ delivered: string; uploads: string; stillHeld: Map<string, { parts: Uint8Array[]; fetched: boolean }> }> {
    const uploads = fs.mkdtempSync(path.join(home.root, "uploads-"));
    const bridge = await startBridge({ pingMs: 5000 }, { env: { ...VIRTUAL, AGENT_HUB_CONVERSATION_ID: conversationId, AGENT_HUB_UPLOADS_DIR: uploads } });
    for (const [uploadId, upload] of held) {
      bridge.hub.attachments.set(uploadId, upload);
    }
    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");
      bridge.hub.sendDirectFromOwner(bridge.agentId, "what does this say?", {
        assistant: {
          conversation_id: conversationId,
          product: "pcs",
          product_label: "Possession claims",
          artefact_version: 0,
          artefact_updated_by: null,
          attachments,
          ...frame
        }
      });
      await waitUntil(() => bridge.socketWrites.length >= 1, "the message");
      return { delivered: bridge.socketWrites[0] as string, uploads, stillHeld: bridge.hub.attachments };
    } finally {
      await bridge.stop();
    }
  }

  it("should write an attached file to disk, report it fetched and name its path when the frame carries attachments", async () => {
    // Arrange
    const conversationId = "1dc5f5a0-1234-4000-8000-00000000000c";
    const uploadId = "2dc5f5a0-1234-4000-8000-00000000000d";

    // Act
    const { delivered, uploads, stillHeld } = await deliverWithAttachments({
      conversationId,
      attachments: [{ upload_id: uploadId, name: "letter.pdf", bytes: 6, media_type: "application/pdf", part_bytes: 4, parts: 2 }],
      held: [[uploadId, { parts: [new Uint8Array(4).fill(1), new Uint8Array(2).fill(2)], fetched: false }]]
    });

    // Assert
    const file = path.join(uploads, conversationId, `${uploadId}-letter.pdf`);
    expect([...fs.readFileSync(file)]).toEqual([1, 1, 1, 1, 2, 2]);
    expect(stillHeld.get(uploadId)).toEqual({ parts: [], fetched: true });
    expect(delivered).toMatch(/already saved on this machine at the absolute path below/);
    expect(delivered).toContain(`- ${file} (application/pdf,`);
  });

  it("should still deliver the message, saying the file could not be retrieved, when the attachment cannot be fetched", async () => {
    // Act: the hub knows nothing of this upload, so every part is a 404.
    const { delivered } = await deliverWithAttachments({
      conversationId: "3dc5f5a0-1234-4000-8000-00000000000e",
      attachments: [{ upload_id: "4dc5f5a0-1234-4000-8000-00000000000f", name: "scan.png", bytes: 6, media_type: "image/png", part_bytes: 4, parts: 2 }]
    });

    // Assert
    expect(delivered).toMatch(/could not be retrieved and is not on this machine: scan\.png/);
    expect(delivered.endsWith(`${CONTEXT_CLOSE}\n\nwhat does this say?`)).toBe(true);
  });

  it("should say the file could not be retrieved when the frame names one but no conversation to fetch it for", async () => {
    // Act: a frame carrying attachments and no `conversation_id`, which is the shape a hub this client does not fully
    // understand would send. Without it there is no directory to write to, so nothing can be fetched.
    const { delivered } = await deliverWithAttachments({
      conversationId: "5dc5f5a0-1234-4000-8000-000000000010",
      attachments: [{ upload_id: "6dc5f5a0-1234-4000-8000-000000000011", name: "scan.png", bytes: 6, media_type: "image/png", part_bytes: 4, parts: 2 }],
      frame: { conversation_id: undefined }
    });

    // Assert: the message is delivered and names the file as one that could not be retrieved. Delivering it with the
    // file left out would read as though nothing had been attached, which is the one thing this must not do.
    expect(delivered).toMatch(/could not be retrieved and is not on this machine: scan\.png/);
    expect(delivered).toMatch(/ask them to attach it again/);
    expect(delivered.endsWith(`${CONTEXT_CLOSE}\n\nwhat does this say?`)).toBe(true);
  });

  it("should ask the assistant conversation to run the skill when the user's message starts with one the session has", async () => {
    // Arrange
    const bridge = await startBridge(
      { pingMs: 5000 },
      { env: { ...VIRTUAL, AGENT_HUB_CONVERSATION_ID: "c1" }, skills: () => [{ name: "cft-explain", description: "Explain" }] }
    );
    const assistant = { conversation_id: "c1", product: "pcs", product_label: "Possession claims", artefact_version: 0, artefact_updated_by: null };

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");

      // Act
      bridge.hub.sendDirectFromOwner(bridge.agentId, "/cft-explain what is CDAM?", { assistant });
      await waitUntil(() => bridge.socketWrites.length >= 1, "the message");
      bridge.hub.sendDirectFromOwner(bridge.agentId, "/pcs:start-env aat", { assistant });
      await waitUntil(() => bridge.socketWrites.length >= 2, "the second message");

      // Assert
      expect(bridge.socketWrites[0]).toContain(
        "\nThe message below starts with /cft-explain: run the cft-explain skill with the rest of the message as its arguments.\n"
      );
      expect(bridge.socketWrites[1]).not.toMatch(/skill/);
    } finally {
      await bridge.stop();
    }
  });

  it("should keep the peer framing when an assistant frame comes from someone other than the owner", async () => {
    // Arrange: untrusted input, as above: the hub writes no such direct.
    const bridge = await startBridge({ pingMs: 5000 }, { env: VIRTUAL });

    try {
      await waitUntil(() => bridge.streamOpens().length >= 1, "the first stream");
      const assistant = { conversation_id: "c1", product: "pcs", product_label: "Possession claims", artefact_version: 0, artefact_updated_by: null };

      // Act
      bridge.hub.sendDirectFromUser(bridge.agentId, "peer here", { oid: "u-peer", name: "Pat Peer", email: "pat@example.com" }, { assistant });
      await waitUntil(() => bridge.socketWrites.length >= 1, "the message");

      // Assert
      expect(bridge.socketWrites[0]).toMatch(/NOT from your user/);
      expect(bridge.socketWrites[0]).not.toMatch(/Product area/);
    } finally {
      await bridge.stop();
    }
  });

  it("should send a heartbeat at once when the session turns busy or idle between heartbeats", async () => {
    // Arrange: the short stream lifetime lets the bridge see it is stopped without waiting for a heartbeat.
    const bridge = await startBridge({ pingMs: 5000, maxLifetimeMs: 500 }, { heartbeatMs: 60000, transcriptMs: 50 });
    const beats = () => bridge.hub.calls.filter((c) => c.path === `/api/agent/${bridge.agentId}/heartbeat`);

    try {
      await waitUntil(() => beats().length >= 1, "the heartbeat on connect");

      // Act
      fs.writeFileSync(statePath(bridge.sid, "status"), "busy\n");
      await waitUntil(() => beats().length >= 2, "a heartbeat for busy", 2000);

      // Assert
      expect(beats()[1]?.body.status).toBe("busy");

      // Act
      fs.writeFileSync(statePath(bridge.sid, "status"), "idle\n");
      await waitUntil(() => beats().length >= 3, "a heartbeat for idle", 2000);

      // Assert
      expect(beats()[2]?.body.status).toBe("idle");
      await new Promise((r) => setTimeout(r, 300));
      expect(beats(), "heartbeats sent with no change of status").toHaveLength(3);
    } finally {
      await bridge.stop();
    }
  });

  it("should deliver as before when inbound is unset outside bypass-permissions mode", async () => {
    await withoutUserSettings(async () => {
      // Arrange
      const bridge = await startBridge({ pingMs: 5000 }, { env: { AGENT_HUB_CLAUDE_PID: String(fakeClaude()) } });

      try {
        await bridge.hub.waitFor((c) => c.method === "GET" && c.path === `/api/agent/${bridge.agentId}/stream`);

        // Act
        const msg = bridge.hub.sendDirectFromOwner(bridge.agentId, "default mode");
        await waitUntil(() => bridge.hub.deliveries.get(`${msg.id}:${bridge.agentId}`)?.state === "delivered", "the ack");

        // Assert
        expect(bridge.socketWrites).toHaveLength(1);
        expect(bridge.logText()).not.toMatch(/holding direct/);
      } finally {
        await bridge.stop();
      }
    });
  });
});
