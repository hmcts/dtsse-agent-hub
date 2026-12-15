// A spool file's payload as the hub's action record. Pure but for the host name and the workspace lookup, which
// reads the file system and, for a cwd outside any workspace, runs one `git rev-parse` (agent.ts's workspaceRoot).
// Both are remembered per cwd, so neither is repeated for the next action in the same directory.
import os from "node:os";
import path from "node:path";
import { workspacePlace, workspaceRoot } from "../agent.ts";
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

// One entry per directory a session has worked in; cleared when it grows past what any machine's work would fill.
const repos = new Map<string, string | null>();
const REPO_CACHE_MAX = 2000;

/** The clone a working directory is in, spelled as the agent's metadata spells it, or null outside one. */
export function repoOf(cwd: string | null): string | null {
  if (!cwd || !path.isAbsolute(cwd)) {
    return null;
  }
  if (repos.has(cwd)) {
    return repos.get(cwd) ?? null;
  }
  const repo = workspacePlace(cwd, workspaceRoot(cwd))?.repo ?? null;
  if (repos.size >= REPO_CACHE_MAX) {
    repos.clear();
  }
  repos.set(cwd, repo);
  return repo;
}

// A clone's path as a command names it, `apps/<product>/<repo>`, `libs/<repo>` or `platops/<repo>`, alone or at the
// end of an absolute path: what `git -C`, `cd … &&` and `./gradlew -p` are given.
const CLONE_IN_COMMAND = /(?:^|[\s'"=(:])((?:\/[^\s'"]*?\/)?(?:apps\/[\w.-]+\/[\w.-]+|libs\/[\w.-]+|platops\/[\w.-]+))/;

/** The path the call worked on, where its input names one: the file, the searched directory, or a clone in a command. */
function targetOf(tool: string, input: Record<string, unknown>): string {
  switch (tool) {
    case "Read":
    case "Edit":
    case "Write":
      return str(input.file_path);
    case "NotebookEdit":
      return str(input.notebook_path);
    case "Grep":
    case "Glob":
      return str(input.path);
    case "Bash":
      return CLONE_IN_COMMAND.exec(str(input.command))?.[1] ?? "";
    default:
      return "";
  }
}

/**
 * The clone the call was about. Sessions here mostly stay at the workspace root and reach a clone through a file's
 * path or a command's `git -C`/`cd`, so what the call names comes first and the working directory only after it.
 */
export function repoOfCall(tool: string, input: Record<string, unknown>, cwd: string | null): string | null {
  const target = targetOf(tool, input);
  if (target && cwd && path.isAbsolute(cwd)) {
    const absolute = path.isAbsolute(target) ? target : path.resolve(cwd, target);
    const named = repoOf(absolute);
    if (named) {
      return named;
    }
  }
  return repoOf(cwd);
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
  const summary = sendable(summarise(tool, asRecord(rawInput) ?? {}));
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
    repo: cut(repoOfCall(tool, asRecord(rawInput) ?? {}, cwd || null) ?? "", REPO_MAX) || null,
    host: clip(host, HOST_MAX) || null,
    occurred_at: new Date(occurredAt).toISOString()
  };
}
