// Where tool calls wait to be shipped. `bin/agent-hub` writes the spool files in bash, with builtins only, so the
// name it builds and the one parsed here are one format: `<microseconds since the epoch, 16 digits>-<pid>.<event>.json`.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../env.ts";
import { appendLog, cliCommand, hubHome, readPidFile, readText, rotateLogFile } from "../session.ts";

export const ACTION_EVENTS = ["PostToolUse", "PostToolUseFailure"] as const;
export type ActionEvent = (typeof ACTION_EVENTS)[number];

export const isActionEvent = (event: unknown): event is ActionEvent => ACTION_EVENTS.includes(event as ActionEvent);

// One directory per hub target, so a shipper started by a session aimed at one hub never carries another's calls.
// bin/agent-hub spells the same name with `${var//[^A-Za-z0-9]/_}` in the C locale, a byte at a time; src/bin.test.ts holds the two in step.
const bytewise = (text: string): string =>
  Array.from(Buffer.from(text, "utf8"), (b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "_")).join("");
export const actionsDir = (env: Env = process.env): string => {
  const base = path.join(hubHome(), "actions");
  const url = env.AGENT_HUB_URL ?? "";
  const user = env.AGENT_HUB_DEV_USER ?? "";
  return url || user ? path.join(base, `${bytewise(url)}-${bytewise(user)}`) : base;
};
export const spoolDir = (env: Env = process.env): string => path.join(actionsDir(env), "spool");
export const outboxDir = (env: Env = process.env): string => path.join(actionsDir(env), "outbox");
export const shipperPidFile = (env: Env = process.env): string => path.join(actionsDir(env), "shipper.pid");
export const actionsLogFile = (env: Env = process.env): string => path.join(actionsDir(env), "log");
export const unsupportedFile = (env: Env = process.env): string => path.join(actionsDir(env), "unsupported");
export const retryFile = (env: Env = process.env): string => path.join(actionsDir(env), "retry-at");
const spawnedFile = (env: Env): string => path.join(actionsDir(env), "spawned");

/** Past this many waiting files, no more are written until a shipper has cleared some. */
export const SPOOL_MAX_FILES = 2000;
/** The least time between two attempts to start a shipper. */
export const SPAWN_GAP_SECONDS = 60;

const NAME_RE = /^(\d{16})-(\d+)\.([A-Za-z]+)\.json$/;

export type SpoolName = { micros: number; pid: number; event: string };

export function parseSpoolName(name: string): SpoolName | null {
  const m = NAME_RE.exec(name);
  return m ? { micros: Number(m[1]), pid: Number(m[2]), event: m[3] as string } : null;
}

export function spoolName(micros: number, pid: number, event: string): string {
  return `${String(micros).padStart(16, "0")}-${pid}.${event}.json`;
}

export function ensureActionDirs(env: Env = process.env): void {
  fs.mkdirSync(spoolDir(env), { recursive: true, mode: 0o700 });
  fs.mkdirSync(outboxDir(env), { recursive: true, mode: 0o700 });
}

/**
 * Whether `pid` is a live shipper of ours. A pid file outlives its process across a pod or container restart, and
 * its number may then be anyone's, so where /proc says what the process is, it has to be running `ship-actions`.
 * A process of another user (EPERM) is not ours, which is how the bash gate reads `kill -0` too.
 */
export function shipperAlive(pid: number | null): boolean {
  if (!Number.isInteger(pid) || Number(pid) <= 0) {
    return false;
  }
  try {
    process.kill(Number(pid), 0);
  } catch {
    return false;
  }
  let cmdline: string;
  try {
    cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch {
    return true;
  }
  return cmdline.split("\0").includes("ship-actions");
}

/** The node-side twin of what the bash gate does, for a call that reached node anyway. */
export function spoolPayload(event: ActionEvent, payload: unknown, now: number = Date.now(), env: Env = process.env): boolean {
  ensureActionDirs(env);
  if (fs.readdirSync(spoolDir(env)).length >= SPOOL_MAX_FILES) {
    return false;
  }
  const file = path.join(spoolDir(env), spoolName(now * 1000, process.pid, event));
  fs.writeFileSync(file, JSON.stringify(payload), { mode: 0o600 });
  return true;
}

/** How long the gate leaves a shipper alone after it could not run here. */
export const HOLD_OFF_SECONDS = 30 * 60;
/** How long the gate spools nothing after the shipper was refused for its Node version. */
export const UNSUPPORTED_SECONDS = 24 * 60 * 60;

/** Moves the gate's next start out to `seconds` from now, by writing the marker it reads as the last start forward. */
export function holdOffSpawn(seconds: number = HOLD_OFF_SECONDS, env: Env = process.env, nowSeconds: number = Math.floor(Date.now() / 1000)): void {
  try {
    ensureActionDirs(env);
    fs.writeFileSync(spawnedFile(env), String(nowSeconds + seconds - SPAWN_GAP_SECONDS), { mode: 0o600 });
  } catch {}
}

/** Tells the gate to spool nothing until `UNSUPPORTED_SECONDS` from now, with the time written as seconds since the epoch. */
export function markUnsupported(env: Env = process.env, nowSeconds: number = Math.floor(Date.now() / 1000)): void {
  try {
    ensureActionDirs(env);
    fs.writeFileSync(unsupportedFile(env), String(nowSeconds + UNSUPPORTED_SECONDS), { mode: 0o600 });
  } catch {}
}

/**
 * Starts the shipper unless one is alive, and at most once per `SPAWN_GAP_SECONDS`, so a shipper that cannot run
 * (no node it accepts, no dist/) costs one start a minute rather than one per tool call. It exits quietly when it
 * loses the race for its pid file.
 */
export function ensureShipper(env: Env = process.env, nowSeconds: number = Math.floor(Date.now() / 1000)): boolean {
  if (shipperAlive(readPidFile(shipperPidFile(env)))) {
    return false;
  }
  const last = Number(readText(spawnedFile(env)));
  if (Number.isFinite(last) && nowSeconds - last < SPAWN_GAP_SECONDS) {
    return false;
  }
  ensureActionDirs(env);
  try {
    fs.writeFileSync(spawnedFile(env), String(nowSeconds), { mode: 0o600 });
  } catch {}
  rotateLogFile(actionsLogFile(env));
  const [node, cli] = cliCommand(env) as [string, string];
  try {
    const out = fs.openSync(actionsLogFile(env), "a", 0o600);
    const child = spawn(node, [cli, "ship-actions"], { detached: true, stdio: ["ignore", out, out], env });
    // A node that cannot be run is reported on the child, and an unhandled one would end this hook with a stack.
    child.on("error", (e) => appendLog(actionsLogFile(env), `could not start the shipper: ${e.message}`));
    child.unref();
    fs.closeSync(out);
    return true;
  } catch (e) {
    appendLog(actionsLogFile(env), `could not start the shipper: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
