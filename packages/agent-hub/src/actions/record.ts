// A spool file's payload as the hub's action record. Pure but for the host name and the workspace lookup, so the
// shipper can build records without a git call or a network one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findSecret } from "../secret-scan.ts";
import { fit, secretIn } from "../transcript-sync.ts";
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

// Where a clone sits under the workspace root, in path segments: apps/<product>/<repo>, libs/<repo>, platops/<repo>.
const CLONE_DEPTH: Record<string, number> = { apps: 3, libs: 2, platops: 2 };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

function clip(text: string, max: number): string {
  const out = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(out) ? out.slice(0, -1) : out;
}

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
export function sendableInput(input: unknown, patterns?: RegExp[]): unknown {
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

const roots = new Map<string, string | null>();

function workspaceRoot(dir: string): string | null {
  const seen: string[] = [];
  let current = dir;
  let found: string | null = null;
  for (;;) {
    const cached = roots.get(current);
    if (cached !== undefined) {
      found = cached;
      break;
    }
    seen.push(current);
    if (fs.existsSync(path.join(current, "workspace.yaml"))) {
      found = current;
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  for (const visited of seen) {
    roots.set(visited, found);
  }
  return found;
}

/** The clone a working directory is in, relative to the workspace root, or null outside one. */
export function repoOf(cwd: string | null): string | null {
  if (!cwd || !path.isAbsolute(cwd)) {
    return null;
  }
  const root = workspaceRoot(cwd);
  if (!root) {
    return null;
  }
  const segments = path.relative(root, cwd).split(path.sep);
  const depth = CLONE_DEPTH[segments[0] ?? ""];
  if (!depth || segments.length < depth) {
    return null;
  }
  return clip(segments.slice(0, depth).join("/"), REPO_MAX);
}

export function clearWorkspaceCache(): void {
  roots.clear();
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
};

/** Null for a payload with no usable session id, which the hub would refuse whole. */
export function toAction(name: string, payload: unknown, { patterns, host = os.hostname() }: ToActionOptions = {}): ActionRecord | null {
  const body = asRecord(payload);
  const parsed = parseSpoolName(name);
  const sessionId = str(body?.session_id);
  if (!body || !parsed || !SESSION_ID_RE.test(sessionId)) {
    return null;
  }
  const event = str(body.hook_event_name) || parsed.event;
  const tool = clip(str(body.tool_name) || "unknown", TOOL_NAME_MAX);
  const rawInput = body.tool_input;
  const summary = summarise(tool, asRecord(rawInput) ?? {});
  const cwd = str(body.cwd);
  return {
    session_id: sessionId,
    tool_use_id: toolUseId(body, name),
    tool_name: tool,
    summary: findSecret(summary, patterns) ? tool : clip(summary, SUMMARY_MAX),
    input: sendableInput(rawInput, patterns),
    is_error: failed(event, body),
    cwd: cwd ? clip(cwd, CWD_MAX) : null,
    repo: repoOf(cwd),
    host: host ? clip(host, HOST_MAX) : null,
    occurred_at: new Date(Math.floor(parsed.micros / 1000)).toISOString()
  };
}
