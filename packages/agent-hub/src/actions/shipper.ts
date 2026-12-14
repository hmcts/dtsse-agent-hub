// The daemon behind the action log: one per machine, started by the hook gate when the spool has no live shipper.
// It turns spool files into batches on disk first and uploads from disk second, so the hub being down costs nothing
// but disk, and a batch is only deleted once the hub has answered it.
import fs from "node:fs";
import path from "node:path";
import { type Api, ApiError } from "../api.ts";
import { acquirePidFile, appendLog, readJson, readPidFile, releasePidFile, removeFile, rotateLogFile, writeJsonCompact } from "../session.ts";
import type { ActionRecord } from "../wire.ts";
import { toAction } from "./record.ts";
import { actionsLogFile, ensureActionDirs, outboxDir, shipperAlive, shipperPidFile, spoolDir } from "./spool.ts";

export const MAX_BATCH_ACTIONS = 200;
export const MAX_BATCH_BYTES = 200 * 1000;
export const MAX_BATCHES = 500;
export const POLL_MS = 2000;
export const IDLE_EXIT_MS = 10 * 60 * 1000;
export const UPLOAD_TIMEOUT_MS = 10_000;
export const BACKOFF_START_MS = 5000;
export const BACKOFF_MAX_MS = 5 * 60 * 1000;
export const PARTIAL_GRACE_MS = 30_000;
// How many spool files one pass reads, so a long outage's backlog is worked through rather than held in memory.
const SPOOL_PER_PASS = 500;
const SEQ_WIDTH = 10;
// <seq>-<pid>: two shippers that both think they own the outbox take different names, so neither renames over the other.
const BATCH_RE = /^(\d+)-(\d+)\.json$/;
// What the hub says about a batch it will never take: invalid, or past its size limit.
const REFUSED_FOR_GOOD = new Set([400, 413, 422]);

export type ShipperOptions = {
  api: Pick<Api, "postActions">;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  pollMs?: number;
  idleMs?: number;
  maxBatches?: number;
  host?: string;
  patterns?: RegExp[];
};

function say(message: string): void {
  rotateLogFile(actionsLogFile());
  appendLog(actionsLogFile(), message);
}

const actionBytes = (action: ActionRecord): number => Buffer.byteLength(JSON.stringify(action), "utf8") + 1;

type BatchFile = { seq: number; pid: number; file: string };

function batchFiles(): BatchFile[] {
  let names: string[];
  try {
    names = fs.readdirSync(outboxDir());
  } catch {
    return [];
  }
  const found: BatchFile[] = [];
  for (const name of names) {
    const m = BATCH_RE.exec(name);
    if (m) {
      found.push({ seq: Number(m[1]), pid: Number(m[2]), file: path.join(outboxDir(), name) });
    }
  }
  return found.sort((a, b) => a.seq - b.seq || a.pid - b.pid);
}

const batchPath = (seq: number): string => path.join(outboxDir(), `${String(seq).padStart(SEQ_WIDTH, "0")}-${process.pid}.json`);

function readBatch(file: string): ActionRecord[] | null {
  const parsed = readJson(file);
  const actions = (parsed as { actions?: unknown } | null)?.actions;
  return Array.isArray(actions) ? (actions as ActionRecord[]) : null;
}

/** The batch being filled, kept between passes so a quiet pass reads nothing and a busy one rewrites only what changed. */
type Open = { actions: ActionRecord[]; bytes: number; seq: number; file: string };

const spoolNames = (): string[] => {
  try {
    return fs.readdirSync(spoolDir());
  } catch {
    return [];
  }
};

const openFromDisk = (): Open | null => {
  const last = batchFiles().at(-1);
  const actions = last ? readBatch(last.file) : null;
  return last && actions ? { actions, bytes: actions.reduce((n, a) => n + actionBytes(a), 0), seq: last.seq, file: last.file } : null;
};

// Spool files are read oldest first; each leaves the spool only once its record is in a batch file on disk, so a
// crash between the two writes a duplicate, which the hub dedupes, and never a loss.
function compact(state: { open: Open | null }, { now, host, patterns }: { now: number; host?: string; patterns?: RegExp[] }): void {
  const names = spoolNames()
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, SPOOL_PER_PASS);
  if (names.length === 0) {
    return;
  }
  if (state.open && !fs.existsSync(state.open.file)) {
    state.open = null;
  }
  state.open ??= openFromDisk();
  let nextSeq = Math.max(batchFiles().at(-1)?.seq ?? 0, state.open?.seq ?? 0) + 1;
  let done: string[] = [];
  const flush = (): void => {
    if (state.open && done.length > 0) {
      writeJsonCompact(state.open.file, { actions: state.open.actions });
    }
    for (const file of done) {
      removeFile(file);
    }
    done = [];
  };
  for (const name of names) {
    const file = path.join(spoolDir(), name);
    let payload: unknown;
    try {
      payload = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      let age = 0;
      try {
        age = now - fs.statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if (age > PARTIAL_GRACE_MS) {
        say(`dropped unreadable spool file ${name}`);
        removeFile(file);
      }
      continue;
    }
    const action = toAction(name, payload, { host, patterns });
    if (!action) {
      say(`dropped spool file ${name}: no usable session id`);
      removeFile(file);
      continue;
    }
    const size = actionBytes(action);
    if (!state.open || state.open.actions.length >= MAX_BATCH_ACTIONS || state.open.bytes + size > MAX_BATCH_BYTES) {
      flush();
      const seq = nextSeq++;
      state.open = { actions: [], bytes: 0, seq, file: batchPath(seq) };
    }
    state.open.actions.push(action);
    state.open.bytes += size;
    done.push(file);
  }
  flush();
}

function capOutbox(maxBatches: number): void {
  const batches = batchFiles();
  const excess = batches.length - maxBatches;
  if (excess > 0) {
    for (const { file } of batches.slice(0, excess)) {
      removeFile(file);
    }
    say(`outbox over ${maxBatches} batches: dropped the ${excess} oldest`);
  }
}

type Upload = { shipped: number; failed: boolean };

async function upload(api: Pick<Api, "postActions">): Promise<Upload> {
  let shipped = 0;
  for (const { file } of batchFiles()) {
    const actions = readBatch(file);
    if (!actions || actions.length === 0) {
      say(`dropped unreadable batch ${path.basename(file)}`);
      removeFile(file);
      continue;
    }
    try {
      await api.postActions({ actions }, { timeoutMs: UPLOAD_TIMEOUT_MS });
    } catch (e) {
      if (e instanceof ApiError && REFUSED_FOR_GOOD.has(e.status)) {
        say(`hub refused batch ${path.basename(file)} (${actions.length} actions), dropped: ${e.message}`);
        removeFile(file);
        continue;
      }
      say(`upload failed: ${e instanceof Error ? e.message : String(e)}`);
      return { shipped, failed: true };
    }
    removeFile(file);
    shipped += actions.length;
  }
  return { shipped, failed: false };
}

function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

type Ended = "idle" | "aborted" | "lost";

/** Runs until it has been idle for `idleMs` or `signal` aborts; returns false if another shipper holds the pid file. */
export async function runShipper({
  api,
  now = Date.now,
  sleep = sleepFor,
  signal,
  pollMs = POLL_MS,
  idleMs = IDLE_EXIT_MS,
  maxBatches = MAX_BATCHES,
  host,
  patterns
}: ShipperOptions): Promise<boolean> {
  ensureActionDirs();
  const pidFile = shipperPidFile();
  const acquire = (): boolean => acquirePidFile(pidFile, shipperAlive);
  if (!acquire()) {
    return false;
  }
  rotateLogFile(actionsLogFile());
  say("shipper started");
  const state: { open: Open | null } = { open: null };
  let backoff = 0;
  let retryAt = 0;
  let lastBusy = now();

  const serve = async (): Promise<Ended> => {
    while (!signal?.aborted) {
      // Two shippers can each reclaim a pid file the other thought stale; the one it no longer names stops.
      if (readPidFile(pidFile) !== process.pid) {
        return "lost";
      }
      try {
        const at = now();
        compact(state, { now: at, host, patterns });
        capOutbox(maxBatches);
        if (spoolNames().length > 0 || batchFiles().length > 0) {
          lastBusy = at;
          if (at >= retryAt) {
            const result = await upload(api);
            if (result.failed) {
              backoff = backoff === 0 ? BACKOFF_START_MS : Math.min(backoff * 2, BACKOFF_MAX_MS);
              retryAt = now() + backoff;
            } else {
              backoff = 0;
              retryAt = 0;
              if (result.shipped > 0) {
                say(`shipped ${result.shipped} actions`);
              }
            }
          }
        } else if (at - lastBusy >= idleMs) {
          return "idle";
        }
      } catch (e) {
        say(`pass failed: ${e instanceof Error ? e.stack || e.message : String(e)}`);
      }
      await sleep(pollMs, signal);
    }
    return "aborted";
  };

  try {
    for (;;) {
      const ended = await serve();
      releasePidFile(pidFile);
      // A hook that spooled after the last pass but before the release saw a live shipper and started none, so
      // look once more; whoever holds the pid file by now has that file to ship.
      if (ended !== "idle" || spoolNames().length === 0 || !acquire()) {
        break;
      }
      lastBusy = now();
    }
  } finally {
    releasePidFile(pidFile);
    say("shipper stopped");
  }
  return true;
}
