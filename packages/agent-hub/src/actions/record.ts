// A spool file's payload as the hub's action record. Pure but for the host name and the clone lookup, which asks the
// file system whether a directory holds a workspace.yaml or exists, and remembers each answer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { workspacePlace } from "../agent.ts";
import { findSecret } from "../secret-scan.ts";
import { cut, fit, secretIn } from "../transcript-sync.ts";
import type { ActionRecord } from "../wire.ts";
import { parseSpoolName } from "./spool.ts";

export const SUMMARY_MAX = 500;
export const INPUT_MAX_BYTES = 4096;
const MCP_ARG_MAX = 200;
const ID_MAX = 200;
const TOOL_NAME_MAX = 200;
const CWD_MAX = 1024;
const REPO_MAX = 200;
const HOST_MAX = 255;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const TOOL_USE_ID_RE = /^[A-Za-z0-9:_-]+$/;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

// What Postgres refuses in text and jsonb, and what no JSON consumer can round-trip: NUL, and a surrogate half with
// no partner. One of these in a batch would have the hub refuse all of it.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export const sendable = (text: string): string => text.split("\0").join("").replace(LONE_SURROGATE, "");

function sendableDeep(value: unknown): unknown {
  if (typeof value === "string") {
    return sendable(value);
  }
  if (Array.isArray(value)) {
    return value.map(sendableDeep);
  }
  const record = asRecord(value);
  return record ? Object.fromEntries(Object.entries(record).map(([key, item]) => [sendable(key), sendableDeep(item)])) : value;
}

const clip = (text: string, max: number): string => cut(sendable(text), max);

function firstShortString(input: Record<string, unknown>): string {
  for (const value of Object.values(input)) {
    if (typeof value === "string" && value && value.length <= MCP_ARG_MAX) {
      return value;
    }
  }
  return "";
}

/** What the call was about, in a line: the command, the file, the pattern or the address. */
export function summarise(tool: string, input: Record<string, unknown>): string {
  switch (tool) {
    case "Bash":
      return str(input.command);
    case "Read":
    case "Edit":
    case "Write":
      return str(input.file_path);
    case "NotebookEdit":
      return str(input.notebook_path);
    case "Grep":
    case "Glob":
      return [str(input.pattern), str(input.path)].filter(Boolean).join(" ");
    case "WebFetch":
      return str(input.url);
    case "Task":
    case "Agent":
      return str(input.description);
    default:
      return tool.startsWith("mcp__") ? firstShortString(input) : "";
  }
}

/** The input as it may be sent: a secret-shaped one is replaced, and one over the limit is cut. */
export function sendableInput(raw: unknown, patterns?: RegExp[]): unknown {
  const input = sendableDeep(raw);
  const pattern = secretIn(input, patterns);
  if (pattern) {
    return { redacted: pattern };
  }
  const json = JSON.stringify(input ?? {});
  if (Buffer.byteLength(json, "utf8") <= INPUT_MAX_BYTES) {
    return input ?? {};
  }
  return fit(json, (s) => ({ truncated: s }), INPUT_MAX_BYTES);
}

// What the file system said about a directory, remembered and cleared when it grows past what any machine's work
// would fill.
function remembered(look: (dir: string) => boolean): (dir: string) => boolean {
  const seen = new Map<string, boolean>();
  return (dir) => {
    const known = seen.get(dir);
    if (known !== undefined) {
      return known;
    }
    const answer = look(dir);
    if (seen.size >= 2000) {
      seen.clear();
    }
    seen.set(dir, answer);
    return answer;
  };
}

const isWorkspace = remembered((dir) => fs.existsSync(path.join(dir, "workspace.yaml")));
const isDirectory = remembered((dir) => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
});

// Where a clone can sit below a cft-workspace's root: `apps/<product>/<repo>`, `libs/<repo>` or `platops/<repo>`.
// A lookahead, so each segment is tried in turn: a root that itself sits under an `apps/` directory still places.
const CLONE_AT = /\/(?=(?:apps\/([^/]+)\/([^/]+)|(libs|platops)\/([^/]+)))/g;
const GLOB_CHARACTERS = /[*?[\]{}]/;

/**
 * The clone an absolute path is in, spelled as the agent's metadata spells it: the first `apps/`, `libs/` or
 * `platops/` segment whose parent holds a workspace.yaml places it, and the clone's directory must exist, so neither a
 * glob nor a path into a checkout without its clones names a repo.
 */
export function cloneOf(p: string): string | null {
  for (const match of p.matchAll(CLONE_AT)) {
    const root = p.slice(0, match.index);
    if (!root || !isWorkspace(root)) {
      continue;
    }
    const [, product, appRepo, container, libRepo] = match;
    const dir = product !== undefined && appRepo !== undefined ? path.join(root, "apps", product, appRepo) : path.join(root, container ?? "", libRepo ?? "");
    if (GLOB_CHARACTERS.test(dir.slice(root.length)) || !isDirectory(dir)) {
      return null;
    }
    return workspacePlace(dir, root)?.repo ?? null;
  }
  return null;
}

// Each path-like word of a command, which `git -C`, `cd … &&`, `./gradlew -p`, redirections and plain file arguments
// are given.
const COMMAND_WORD = /(?:^|[\s'"=(:<>`,{])((?:\.{0,2}\/|~\/)?[\w.~-]*\/[^\s'"();&|<>`,{}]*)/g;
const CLONE_WORD = /(?:^|\/)(?:apps|libs|platops)\/|^\.\.\//;
const COMMAND_WORDS_MAX = 20;

function commandWords(command: string): string[] {
  const words: string[] = [];
  for (const match of command.matchAll(COMMAND_WORD)) {
    const word = match[1] ?? "";
    if (CLONE_WORD.test(word)) {
      words.push(word);
      if (words.length >= COMMAND_WORDS_MAX) {
        break;
      }
    }
  }
  return words;
}

/** The paths the call names: the file, the searched directory or pattern, or the clone-shaped words of a command. */
function targetsOf(tool: string, input: Record<string, unknown>): string[] {
  switch (tool) {
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
      return [str(input.file_path)].filter(Boolean);
    case "NotebookEdit":
      return [str(input.notebook_path)].filter(Boolean);
    case "Grep":
    case "LS":
      return [str(input.path)].filter(Boolean);
    case "Glob": {
      const where = str(input.path);
      const pattern = str(input.pattern);
      return [where, pattern && !path.isAbsolute(pattern) && where ? path.join(where, pattern) : pattern].filter(Boolean);
    }
    case "Bash":
      return commandWords(str(input.command));
    default:
      return [];
  }
}

/**
 * The clone the call was about: the first path it names that is in a clone, relative ones read against the session's
 * directory (not one a `cd` earlier in the same command moved to). A file tool that names only paths outside every
 * clone was about no clone; a call naming nothing, or a command none of whose words is in a clone, takes the clone the
 * session's directory is in.
 */
export function repoOfCall(tool: string, input: Record<string, unknown>, cwd: string | null): string | null {
  const base = cwd && path.isAbsolute(cwd) ? cwd : null;
  const targets = targetsOf(tool, input);
  for (const target of targets) {
    const expanded = target.startsWith("~/") ? path.join(os.homedir(), target.slice(2)) : target;
    if (!path.isAbsolute(expanded) && base === null) {
      continue;
    }
    const repo = cloneOf(path.resolve(base ?? "/", expanded));
    if (repo) {
      return repo;
    }
  }
  if (targets.length > 0 && tool !== "Bash") {
    return null;
  }
  return base === null ? null : cloneOf(base);
}

function toolUseId(payload: Record<string, unknown>, name: string): string {
  const given = str(payload.tool_use_id);
  if (given && given.length <= ID_MAX && TOOL_USE_ID_RE.test(given)) {
    return given;
  }
  return `spool-${name.replace(/[^A-Za-z0-9:_-]/g, "_")}`.slice(0, ID_MAX);
}

function failed(event: string, payload: Record<string, unknown>): boolean {
  if (event === "PostToolUseFailure") {
    return true;
  }
  const response = asRecord(payload.tool_response);
  return response?.is_error === true || response?.interrupted === true;
}

export type ToActionOptions = {
  patterns?: RegExp[];
  host?: string;
  now?: () => number;
};

// The hub refuses a time before 2000. A machine whose clock was never set stamps 1970, and one such action would have
// it refuse its whole batch. The other end, year 3000, is out of reach of a sixteen-digit microsecond count.
const YEAR_MIN_MS = Date.UTC(2000, 0, 1);

/** Null for a payload with no usable session id, which the hub would refuse whole. */
export function toAction(name: string, payload: unknown, { patterns, host = os.hostname(), now = Date.now }: ToActionOptions = {}): ActionRecord | null {
  const body = asRecord(payload);
  const parsed = parseSpoolName(name);
  const sessionId = str(body?.session_id);
  if (!body || !parsed || !SESSION_ID_RE.test(sessionId)) {
    return null;
  }
  const event = str(body.hook_event_name) || parsed.event;
  const tool = clip(str(body.tool_name), TOOL_NAME_MAX) || "unknown";
  const rawInput = body.tool_input;
  const inputRecord = asRecord(rawInput) ?? {};
  const summary = sendable(summarise(tool, inputRecord));
  const cwd = clip(str(body.cwd), CWD_MAX);
  const spooledAt = Math.floor(parsed.micros / 1000);
  const occurredAt = spooledAt >= YEAR_MIN_MS ? spooledAt : now();
  return {
    session_id: sessionId,
    tool_use_id: toolUseId(body, name),
    tool_name: tool,
    summary: findSecret(summary, patterns) ? tool : clip(summary, SUMMARY_MAX),
    input: sendableInput(rawInput, patterns),
    is_error: failed(event, body),
    cwd: cwd || null,
    repo: cut(repoOfCall(tool, inputRecord, cwd || null) ?? "", REPO_MAX) || null,
    host: clip(host, HOST_MAX) || null,
    occurred_at: new Date(occurredAt).toISOString()
  };
}
