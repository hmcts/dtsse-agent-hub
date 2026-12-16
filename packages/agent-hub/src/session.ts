// Where a Claude Code session's agent-hub state lives, what Claude Code records about the session, and how a
// detached worker is started. Everything here tolerates unreadable or garbage state and reports it as absent: a
// hook must never fail the session, and these files may have been written by an older version of this client
// installed on the same machine.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Env } from "./env.ts";

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export type Config = {
  publish_interval_minutes: number;
  notify_interval_minutes: number;
};

export const DEFAULT_CONFIG: Config = {
  publish_interval_minutes: 1,
  notify_interval_minutes: 1
};

export function claudeHome(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
}

export function hubHome(): string {
  return path.join(claudeHome(), "agent-hub");
}

// The repository the session is working in. Hooks always receive `CLAUDE_PROJECT_DIR`; for every other
// invocation the working directory is the only thing that can stand in, since this package's own location is
// somewhere under `node_modules` and says nothing about the checkout.
export function projectDir(): string {
  return process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

// The compiled CLI beside this module, as an argv prefix. `./cli.js` is a URL string rather than an import
// specifier, so `rewriteRelativeImportExtensions` leaves it alone and it resolves in `dist/` as written. The
// environment is a parameter because a detached worker must run whichever CLI its own environment names.
export function cliCommand(env: Env = process.env): string[] {
  return [process.execPath, env.AGENT_HUB_CLI_JS || fileURLToPath(new URL("./cli.js", import.meta.url))];
}

export function validSessionId(sid: unknown): sid is string {
  return typeof sid === "string" && SESSION_ID_RE.test(sid);
}

export function stateDir(sid: string): string {
  if (!validSessionId(sid)) {
    throw new Error(`invalid session id: ${JSON.stringify(sid)}`);
  }
  return path.join(hubHome(), sid);
}

export function statePath(sid: string, name: string): string {
  return path.join(stateDir(sid), name);
}

export function ensureStateDir(sid: string): string {
  const dir = stateDir(sid);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function isEnabled(sid: unknown): boolean {
  return validSessionId(sid) && fs.existsSync(statePath(sid, "enabled"));
}

// Unknown on purpose: the shape of each state file belongs to the module that writes it, which narrows what it
// reads back. Returns null for a file that is missing, unreadable or not JSON.
export function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** `compact` is for files only machines read, where the indentation is just size. */
export function writeJson(file: string, value: unknown, { compact = false }: { compact?: boolean } = {}): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, compact ? JSON.stringify(value) : `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

export function removeFile(file: string): void {
  try {
    fs.unlinkSync(file);
  } catch {}
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

const LOG_MAX_BYTES = 1024 * 1024;

export function logPath(sid: string): string {
  return statePath(sid, "log");
}

export function rotateLogFile(file: string): void {
  try {
    if (fs.statSync(file).size > LOG_MAX_BYTES) {
      fs.renameSync(file, `${file}.1`);
    }
  } catch {}
}

export function rotateLog(sid: string): void {
  rotateLogFile(logPath(sid));
}

export function appendLog(file: string, message: string): void {
  try {
    fs.appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${message}\n`);
  } catch {}
}

export function log(sid: string, message: string): void {
  try {
    ensureStateDir(sid);
    appendLog(logPath(sid), message);
  } catch {}
}

// ~/.claude/sessions/<pid>.json is undocumented (peerProtocol 1); treat every field as optional.
export type SessionEntry = {
  sessionId?: string;
  pid?: number;
  cwd?: string;
  kind?: string;
  name?: string;
  nameSource?: string;
  messagingSocketPath?: string;
  startedAt?: number;
  updatedAt?: number;
};

export function parseSessionEntry(value: unknown): SessionEntry | null {
  const raw = asRecord(value);
  if (!raw) {
    return null;
  }
  return {
    sessionId: asNonEmptyString(raw.sessionId),
    pid: Number.isInteger(raw.pid) ? (raw.pid as number) : undefined,
    cwd: asNonEmptyString(raw.cwd),
    kind: asNonEmptyString(raw.kind),
    name: asNonEmptyString(raw.name),
    nameSource: asNonEmptyString(raw.nameSource),
    messagingSocketPath: asNonEmptyString(raw.messagingSocketPath),
    startedAt: typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt) ? raw.startedAt : undefined,
    updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : undefined
  };
}

function entryRecency(entry: SessionEntry): number {
  return Math.max(entry.updatedAt ?? 0, entry.startedAt ?? 0);
}

function newerEntry(a: SessionEntry, b: SessionEntry): boolean {
  const byRecency = entryRecency(a) - entryRecency(b);
  return byRecency !== 0 ? byRecency > 0 : (a.pid ?? 0) > (b.pid ?? 0);
}

/**
 * A resumed session leaves its earlier process's entry in the registry beside the new one, so several can name one
 * session. The entry whose process is alive wins, the most recently written among those (the higher pid when equally
 * recent), and the most recent dead one only when none is alive.
 */
export function findSessionEntry(sid: string): SessionEntry | null {
  const dir = path.join(claudeHome(), "sessions");
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  let best: SessionEntry | null = null;
  let bestAlive = false;
  for (const name of names) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const entry = parseSessionEntry(readJson(path.join(dir, name)));
    if (entry?.sessionId !== sid) {
      continue;
    }
    const alive = pidAlive(entry.pid);
    if (!best || (alive && !bestAlive) || (alive === bestAlive && newerEntry(entry, best))) {
      best = entry;
      bestAlive = alive;
    }
  }
  return best;
}

/**
 * How much of each end of the transcript a title is looked for in.
 *
 * `ai-title` is written once and early: Claude Code names the conversation after its first turn and never revisits
 * it. Measured over the 1,714 transcripts on one machine larger than the tail window, its offset is 133 KiB at the
 * median, 482 KiB at the 99th centile and 675 KiB at the furthest, so 1 MiB of head reaches every one of them —
 * while the tail alone reached 35 of 287, because the file had long outgrown the window by the time it ended.
 *
 * `custom-title` is appended wherever the person ran /rename, which can be at any point in a session, so the last
 * one in the file is the one they chose. Measured over the same transcripts, it is never more than 34 KiB from the
 * end.
 *
 * Both ends and nothing in between: a transcript reaches hundreds of megabytes and this is read on a hook path.
 */
const TITLE_HEAD_BYTES = 1024 * 1024;
const TITLE_TAIL_BYTES = 256 * 1024;

// Where Claude Code keeps the transcript of a session run from `cwd`.
export function projectTranscriptPath(cwd: string, sid: string): string {
  return path.join(claudeHome(), "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${sid}.jsonl`);
}

export function transcriptPath(sid: string, entry: SessionEntry | null = findSessionEntry(sid)): string | null {
  const recorded = readText(statePath(sid, "transcript")).trim();
  if (recorded) {
    return recorded;
  }
  const fromWorker = asRecord(readJson(statePath(sid, "cursors.json")))?.transcript_path;
  if (typeof fromWorker === "string" && fromWorker) {
    return fromWorker;
  }
  if (!entry?.cwd) {
    return null;
  }
  return projectTranscriptPath(entry.cwd, sid);
}

export type ConversationTitles = {
  custom?: string;
  ai?: string;
};

type TitleRange = { start: number; length: number };

/**
 * The parts of the file to read, the end of it first so that a title written late beats the same kind written
 * early. One range for a transcript that fits inside both windows, so a small file's middle is not read twice.
 */
function titleRanges(size: number): TitleRange[] {
  if (size <= TITLE_HEAD_BYTES + TITLE_TAIL_BYTES) {
    return [{ start: 0, length: size }];
  }
  return [
    { start: size - TITLE_TAIL_BYTES, length: TITLE_TAIL_BYTES },
    { start: 0, length: TITLE_HEAD_BYTES }
  ];
}

function readRange(fd: number, range: TitleRange): string {
  const buf = Buffer.alloc(range.length);
  const read = fs.readSync(fd, buf, 0, range.length, range.start);
  return buf.toString("utf8", 0, read);
}

// Fills in whichever titles `titles` is still missing, reading backwards so the latest of each kind in `text` wins.
// A line cut in half by the window boundary does not parse, which is the same as not matching.
function takeTitles(text: string, titles: ConversationTitles): void {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0 && !(titles.custom && titles.ai); i--) {
    const line = lines[i] ?? "";
    if (!line.includes('-title"')) {
      continue;
    }
    const entry = asRecord(parseJsonText(line));
    if (!entry) {
      continue;
    }
    if (entry.type === "custom-title" && !titles.custom && typeof entry.customTitle === "string") {
      titles.custom = entry.customTitle;
    }
    if (entry.type === "ai-title" && !titles.ai && typeof entry.aiTitle === "string") {
      titles.ai = entry.aiTitle;
    }
  }
}

// The latest `custom-title` and `ai-title` entries in the transcript, the title /resume shows. Whatever was found
// before an unreadable file or a failed read, which for a missing file is nothing.
export function conversationTitles(file: string): ConversationTitles {
  const titles: ConversationTitles = {};
  try {
    const { size } = fs.statSync(file);
    const fd = fs.openSync(file, "r");
    try {
      for (const range of titleRanges(size)) {
        takeTitles(readRange(fd, range), titles);
        if (titles.custom && titles.ai) {
          return titles;
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {}
  return titles;
}

export function nameSlug(title: string | null | undefined): string {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

/**
 * Where the name `agentName` answers with came from, which the service is told so that it can keep a name the
 * person chose and replace one this client invented.
 *
 * `user` is a `/rename` and nothing else. Claude Code records `auto` for a name it generated from the conversation
 * itself, and that is `derived` here along with every title this client slugs and every registry handle: automatic
 * is automatic, whoever automated it.
 */
export type NameSource = "user" | "derived";

export function nameSource(entry: SessionEntry | null): NameSource {
  return entry?.nameSource === "user" && entry.name ? "user" : "derived";
}

// A /rename wins, then the conversation's title, then the handle Claude Code derived for the session.
export function agentName(sid: string, entry: SessionEntry | null = findSessionEntry(sid)): string {
  if (nameSource(entry) === "user" && entry?.name) {
    return entry.name;
  }
  const file = transcriptPath(sid, entry);
  const titles = file ? conversationTitles(file) : {};
  return nameSlug(titles.custom) || nameSlug(titles.ai) || entry?.name || sid.slice(0, 8);
}

export type SessionInfo = {
  pid: number | null;
  name: string;
  /** Where `name` came from, reported on every register and heartbeat so the service can tell the two apart. */
  nameSource: NameSource;
  cwd: string | null;
  socketPath: string | null;
};

export function sessionInfo(sid: string, env: Env = process.env): SessionInfo {
  const entry = findSessionEntry(sid);
  const envPid = Number.parseInt(env.AGENT_HUB_CLAUDE_PID || "", 10);
  return {
    pid: Number.isInteger(envPid) ? envPid : (entry?.pid ?? null),
    name: agentName(sid, entry),
    nameSource: nameSource(entry),
    cwd: entry?.cwd || null,
    // The token in the environment belongs to the socket in the environment, so that pair wins; the registry
    // path is the fallback for processes started without it.
    socketPath: env.CLAUDE_CODE_MESSAGING_SOCKET || entry?.messagingSocketPath || null
  };
}

export function pidAlive(pid: number | null | undefined): boolean {
  if (!Number.isInteger(pid) || Number(pid) <= 0) {
    return false;
  }
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export type ProcessLine = {
  ppid: number;
  /** The executable's basename. */
  command: string;
  /** The whole command line, where it could be read. */
  argv?: string[];
  /** The executable's resolved path, where it could be read. */
  exe?: string;
};

const CLAUDE_VERSIONS_DIR = /[\\/]claude[\\/]versions[\\/]/;

/** Claude Code runs as `claude`, as `node` on the npm package's script, or as a versioned binary of the native installer. */
export function isClaudeProcess(line: ProcessLine): boolean {
  return (
    line.command === "claude" ||
    Boolean(line.argv?.some((arg) => arg.includes("@anthropic-ai/claude-code"))) ||
    CLAUDE_VERSIONS_DIR.test(line.exe || "") ||
    CLAUDE_VERSIONS_DIR.test(line.argv?.[0] || "")
  );
}

function readProcLine(pid: number): ProcessLine | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const open = stat.indexOf("(");
    const close = stat.lastIndexOf(")");
    const ppid = Number.parseInt(stat.slice(close + 2).split(" ")[1] || "", 10);
    if (open < 0 || close <= open || !Number.isInteger(ppid)) {
      return null;
    }
    const argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    let exe: string | undefined;
    try {
      exe = fs.readlinkSync(`/proc/${pid}/exe`);
    } catch {}
    return { ppid, command: path.basename(argv[0] || "") || stat.slice(open + 1, close), argv, exe };
  } catch {
    return null;
  }
}

function readPsLine(pid: number): ProcessLine | null {
  const psPath = ["/bin/ps", "/usr/bin/ps"].find((candidate) => fs.existsSync(candidate));
  if (!psPath) {
    return null;
  }
  try {
    const ps = (columns: string) =>
      execFileSync(psPath, ["-o", columns, "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000 }).trim();
    const out = ps("ppid=,comm=");
    const split = out.search(/\s/);
    const ppid = Number(out.slice(0, split));
    const comm = out.slice(split).trim();
    return split > 0 && Number.isInteger(ppid) && comm ? { ppid, command: path.basename(comm), argv: ps("args=").split(/\s+/), exe: comm } : null;
  } catch {
    return null;
  }
}

// Linux reads /proc; elsewhere `ps`.
export function readProcessLine(pid: number): ProcessLine | null {
  return readProcLine(pid) ?? readPsLine(pid);
}

/** The nearest Claude Code process among the process's ancestors: the one whose hook this is. */
export function claudeAncestorPid(start: number = process.ppid, read: (pid: number) => ProcessLine | null = readProcessLine, maxHops = 6): number | null {
  let pid = start;
  for (let hop = 0; hop < maxHops && pid > 1; hop++) {
    const line = read(pid);
    if (!line) {
      return null;
    }
    if (isClaudeProcess(line)) {
      return pid;
    }
    pid = line.ppid;
  }
  return null;
}

/** The Claude process a hook runs under, without the registry: what the launcher exported, else the ancestor. */
export function ownClaudePid(env: Env = process.env, ancestor: () => number | null = claudeAncestorPid): number | null {
  const envPid = Number.parseInt(env.AGENT_HUB_CLAUDE_PID || "", 10);
  return Number.isInteger(envPid) ? envPid : ancestor();
}

/** `ownClaudePid`, then the registry's entry for the session. */
export function hookClaudePid(sid: string, env: Env = process.env, ancestor: () => number | null = claudeAncestorPid): number | null {
  return ownClaudePid(env, ancestor) ?? sessionInfo(sid, env).pid;
}

export function readPidFile(file: string): number | null {
  const pid = Number.parseInt(readText(file), 10);
  return Number.isInteger(pid) ? pid : null;
}

// Exclusive-create pidfile. A file left by a dead process is reclaimed once.
export function acquirePidFile(file: string, alive: (pid: number) => boolean = pidAlive): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
        throw e;
      }
      const owner = readPidFile(file);
      if (owner === process.pid) {
        return true;
      }
      if (owner && alive(owner)) {
        return false;
      }
      removeFile(file);
    }
  }
  return false;
}

export function releasePidFile(file: string): void {
  if (readPidFile(file) === process.pid) {
    removeFile(file);
  }
}

// A virtual agent's conversation supervisor starts each conversation's session with the conversation's id in its
// environment, which is what makes that session one of the CFT Workspace's conversations rather than the pod's own.
export function conversationId(env: Env = process.env): string | null {
  return env.AGENT_HUB_CONVERSATION_ID || null;
}

export function requireSessionId(env: Env = process.env): string {
  const sid = env.CLAUDE_CODE_SESSION_ID;
  if (!validSessionId(sid)) {
    throw new Error("CLAUDE_CODE_SESSION_ID is not set. Run this from inside a Claude Code session (the Bash tool exports it).");
  }
  return sid;
}

// Claude Code kills a hook that outlives its timeout together with every descendant it can find, so a
// worker started straight from the hook dies with it, before it has logged anything. A shell in a new
// session backgrounds the worker and exits, which leaves the worker in that session and nobody's child.
const LAUNCHER = 'log=$1; shift; "$@" </dev/null >>"$log" 2>&1 & echo $!';
const LAUNCH_TIMEOUT_MS = 10000;

// `env` is the child's environment, and is also what selects the CLI: a detached worker is a continuation of
// this process and has to run the same one.
export function spawnDetached(sid: string, args: string[], { env = process.env }: { env?: NodeJS.ProcessEnv } = {}): Promise<number> {
  ensureStateDir(sid);
  rotateLog(sid);
  return new Promise((resolve, reject) => {
    const sh = spawn("/bin/sh", ["-c", LAUNCHER, "sh", logPath(sid), ...cliCommand(env), ...args], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      cwd: projectDir(),
      env
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => sh.kill("SIGKILL"), LAUNCH_TIMEOUT_MS);
    sh.stdout?.on("data", (d) => {
      out += d;
    });
    sh.stderr?.on("data", (d) => {
      err += d;
    });
    sh.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`could not start ${args[0]}: ${e.message}`));
    });
    sh.on("close", (code, signal) => {
      clearTimeout(timer);
      const pid = Number.parseInt(out.trim(), 10);
      if (code === 0 && Number.isInteger(pid)) {
        resolve(pid);
      } else {
        reject(new Error(`could not start ${args[0]}: /bin/sh exited ${signal || code}${err.trim() ? `: ${err.trim()}` : ""}`));
      }
    });
  });
}

export function sha256(text: unknown): string {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}
