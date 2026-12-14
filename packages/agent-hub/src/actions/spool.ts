// Where tool calls wait to be shipped. `bin/agent-hub` writes the spool files in bash, with builtins only, so the
// name it builds and the one parsed here are one format: `<microseconds since the epoch, 16 digits>-<pid>.<event>.json`.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../env.ts";
import { appendLog, cliCommand, hubHome, pidAlive, readPidFile, rotateLogFile } from "../session.ts";

export const ACTION_EVENTS = ["PostToolUse", "PostToolUseFailure"] as const;
export type ActionEvent = (typeof ACTION_EVENTS)[number];

export const isActionEvent = (event: unknown): event is ActionEvent => ACTION_EVENTS.includes(event as ActionEvent);

export const actionsDir = (): string => path.join(hubHome(), "actions");
export const spoolDir = (): string => path.join(actionsDir(), "spool");
export const outboxDir = (): string => path.join(actionsDir(), "outbox");
export const shipperPidFile = (): string => path.join(actionsDir(), "shipper.pid");
export const actionsLogFile = (): string => path.join(actionsDir(), "log");

const NAME_RE = /^(\d{16})-(\d+)\.([A-Za-z]+)\.json$/;

export type SpoolName = { micros: number; pid: number; event: string };

export function parseSpoolName(name: string): SpoolName | null {
  const m = NAME_RE.exec(name);
  return m ? { micros: Number(m[1]), pid: Number(m[2]), event: m[3] as string } : null;
}

export function spoolName(micros: number, pid: number, event: string): string {
  return `${String(micros).padStart(16, "0")}-${pid}.${event}.json`;
}

export function ensureActionDirs(): void {
  fs.mkdirSync(spoolDir(), { recursive: true, mode: 0o700 });
  fs.mkdirSync(outboxDir(), { recursive: true, mode: 0o700 });
}

/** The node-side twin of what the bash gate does, for a call that reached node anyway. */
export function spoolPayload(event: ActionEvent, payload: unknown, now: number = Date.now()): void {
  ensureActionDirs();
  const file = path.join(spoolDir(), spoolName(now * 1000, process.pid, event));
  fs.writeFileSync(file, JSON.stringify(payload), { mode: 0o600 });
}

/** Starts the shipper unless one is alive. It exits quietly when it loses the race for its pid file. */
export function ensureShipper(env: Env = process.env): boolean {
  if (pidAlive(readPidFile(shipperPidFile()))) {
    return false;
  }
  ensureActionDirs();
  rotateLogFile(actionsLogFile());
  const [node, cli] = cliCommand(env) as [string, string];
  try {
    const out = fs.openSync(actionsLogFile(), "a", 0o600);
    const child = spawn(node, [cli, "ship-actions"], { detached: true, stdio: ["ignore", out, out], env });
    // A node that cannot be run is reported on the child, and an unhandled one would end this hook with a stack.
    child.on("error", (e) => appendLog(actionsLogFile(), `could not start the shipper: ${e.message}`));
    child.unref();
    fs.closeSync(out);
    return true;
  } catch (e) {
    appendLog(actionsLogFile(), `could not start the shipper: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
