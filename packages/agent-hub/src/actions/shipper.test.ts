import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTempClaudeHome } from "../__fixtures__/claude-home.ts";
import { ApiError, CredentialError } from "../api.ts";
import type { ActionsBody } from "../wire.ts";
import {
  AUTH_BACKOFF_MAX_MS,
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  FINAL_UPLOAD_TIMEOUT_MS,
  IDLE_EXIT_MS,
  MAX_BATCH_ACTIONS,
  MAX_BATCH_BYTES,
  PARTIAL_GRACE_MS,
  POLL_MS,
  runShipper,
  UPLOAD_AFTER_MS,
  UPLOAD_TIMEOUT_MS,
  UPLOADS_PER_PASS
} from "./shipper.ts";
import { actionsLogFile, ensureActionDirs, outboxDir, retryFile, shipperPidFile, spoolDir, spoolName } from "./spool.ts";

const home = useTempClaudeHome();
let start = 0;
let late = false;
const SID = "0f8a6a1e-1234-4000-8000-000000000001";

let clock: number;
let sleeps: number;
let stop: AbortController;

beforeEach(() => {
  fs.rmSync(path.join(home().hub, "actions"), { recursive: true, force: true });
  ensureActionDirs();
  clock = Date.now();
  start = clock;
  late = false;
  sleeps = 0;
  stop = new AbortController();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// A clock the test owns: every wait advances it, and the run ends after `passes` waits.
const harness = (passes: number) => ({
  now: () => clock,
  sleep: async (ms: number) => {
    clock += ms;
    if (++sleeps >= passes) {
      stop.abort();
    }
  },
  signal: stop.signal,
  host: "box"
});

let seq = 0;
function spool(toolUseId: string, extra: Record<string, unknown> = {}, event = "PostToolUse"): string {
  const file = path.join(spoolDir(), spoolName(1_765_000_000_000_000 + seq++, 100, event));
  fs.writeFileSync(file, JSON.stringify({ session_id: SID, tool_use_id: toolUseId, tool_name: "Bash", tool_input: { command: toolUseId }, ...extra }));
  return file;
}

const batch = (seq: number, pid: number = process.pid): string => `${String(seq).padStart(10, "0")}-${pid}.json`;
const outbox = () => fs.readdirSync(outboxDir()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const readBatch = (name: string) => (JSON.parse(fs.readFileSync(path.join(outboxDir(), name), "utf8")) as ActionsBody).actions;
const logText = () => fs.readFileSync(actionsLogFile(), "utf8");

function fakeApi(behave: (body: ActionsBody, call: number) => void = () => {}) {
  const calls: { body: ActionsBody; at: number; timeoutMs?: number }[] = [];
  return {
    calls,
    postActions: async (body: ActionsBody, opts?: { timeoutMs?: number }) => {
      calls.push({ body, at: clock, timeoutMs: opts?.timeoutMs });
      behave(body, calls.length);
      return { accepted: body.actions.length };
    }
  };
}

const down = () =>
  fakeApi(() => {
    throw new Error("connect ECONNREFUSED");
  });

describe("runShipper", () => {
  it("should keep batches on disk, back off to a ceiling and print nothing when the hub is down", async () => {
    const out = vi.spyOn(process.stdout, "write");
    const err = vi.spyOn(process.stderr, "write");
    spool("a");
    spool("b");
    const api = down();

    await runShipper({ api, ...harness(400), idleMs: 24 * 3600 * 1000 });

    const gaps = api.calls.slice(1).map((c, i) => c.at - (api.calls[i] as { at: number }).at);
    expect(gaps[0]).toBeGreaterThanOrEqual(BACKOFF_START_MS);
    expect(gaps[0]).toBeLessThan(BACKOFF_START_MS + POLL_MS);
    expect(gaps[1]).toBeGreaterThanOrEqual(BACKOFF_START_MS * 2);
    expect(gaps[2]).toBeGreaterThanOrEqual(BACKOFF_START_MS * 4);
    expect(Math.max(...gaps)).toBeLessThan(BACKOFF_MAX_MS + POLL_MS);
    expect(gaps.at(-1)).toBeGreaterThanOrEqual(BACKOFF_MAX_MS);
    expect(outbox()).toEqual([batch(1)]);
    expect(readBatch(batch(1)).map((a) => a.tool_use_id)).toEqual(["a", "b"]);
    expect(fs.readdirSync(spoolDir())).toEqual([]);
    expect(api.calls[0]?.timeoutMs).toBe(UPLOAD_TIMEOUT_MS);
    expect(logText()).toContain("upload failed: connect ECONNREFUSED");
    expect(out).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
  });

  it("should drain the oldest batch first and delete each once taken when the hub comes back", async () => {
    for (let i = 0; i < MAX_BATCH_ACTIONS + 50; i++) {
      spool(`t${String(i).padStart(4, "0")}`);
    }
    let healthy = false;
    const api = fakeApi(() => {
      if (!healthy) {
        throw new ApiError(503, { error: "down" }, "POST", "/api/agent/actions");
      }
    });

    await runShipper({ api, ...harness(1) });
    expect(outbox()).toHaveLength(2);
    expect(api.calls).toHaveLength(1);

    healthy = true;
    stop = new AbortController();
    sleeps = 0;
    clock += BACKOFF_MAX_MS;
    await runShipper({ api, ...harness(1) });

    const shipped = api.calls.slice(1).map((c) => c.body.actions.length);
    expect(shipped).toEqual([MAX_BATCH_ACTIONS, 50]);
    expect(api.calls[1]?.body.actions[0]?.tool_use_id).toBe("t0000");
    expect(api.calls[2]?.body.actions[0]?.tool_use_id).toBe(`t${String(MAX_BATCH_ACTIONS).padStart(4, "0")}`);
    expect(outbox()).toEqual([]);
    expect(logText()).toContain("shipped 250 actions");
  });

  it("should send no more than its per-pass share of a backlog in a pass, and one more on the way out, when a backlog waits", async () => {
    for (let n = 1; n <= UPLOADS_PER_PASS + 2; n++) {
      fs.writeFileSync(path.join(outboxDir(), batch(n)), JSON.stringify({ actions: [{ tool_use_id: `b${n}` }] }));
    }
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });

    const inPass = api.calls.filter((c) => c.timeoutMs === UPLOAD_TIMEOUT_MS).map((c) => c.body.actions[0]?.tool_use_id);
    const onStop = api.calls.filter((c) => c.timeoutMs === FINAL_UPLOAD_TIMEOUT_MS).map((c) => c.body.actions[0]?.tool_use_id);
    expect([inPass, onStop]).toEqual([["b1", "b2", "b3", "b4", "b5"], ["b6"]]);
    expect(outbox()).toEqual([batch(UPLOADS_PER_PASS + 2)]);
  });

  it("should reset the backoff when an upload succeeds", async () => {
    spool("a");
    let fail = true;
    const api = fakeApi(() => {
      if (fail) {
        throw new Error("boom");
      }
    });
    await runShipper({ api, ...harness(1) });
    fail = false;
    stop = new AbortController();
    sleeps = 0;
    clock += BACKOFF_START_MS;
    await runShipper({ api, ...harness(1) });
    spool("b");
    fail = true;
    stop = new AbortController();
    sleeps = 0;
    await runShipper({ api, ...harness(1) });
    clock += BACKOFF_START_MS;
    stop = new AbortController();
    sleeps = 0;
    await runShipper({ api, ...harness(1) });

    expect(api.calls.map((c) => c.body.actions[0]?.tool_use_id)).toEqual(["a", "a", "b", "b"]);
  });

  it.each([400, 404, 405, 409, 413, 415, 422])("should delete the batch and go on to the next when the hub refuses it with %i", async (status) => {
    spool("bad");
    const api = fakeApi((body) => {
      if (body.actions.some((a) => a.tool_use_id === "bad")) {
        throw new ApiError(status, { error: "invalid" }, "POST", "/api/agent/actions");
      }
    });
    await runShipper({ api, ...harness(1) });
    spool("good");
    stop = new AbortController();
    sleeps = 0;
    await runShipper({ api, ...harness(1) });

    expect(api.calls.map((c) => c.body.actions[0]?.tool_use_id)).toEqual(["bad", "good"]);
    expect(outbox()).toEqual([]);
    expect(logText()).toContain("hub refused batch");
  });

  it.each([
    [401, null],
    [403, null],
    [404, { error: "<!DOCTYPE html><html>" }],
    [408, null],
    [429, null],
    [500, null],
    [502, { error: "<html>" }]
  ])("should keep the batch when the hub answers %i", async (status, body) => {
    spool("a");
    const api = fakeApi(() => {
      throw new ApiError(status, body, "POST", "/api/agent/actions");
    });
    await runShipper({ api, ...harness(1) });

    expect(outbox()).toHaveLength(1);
  });

  it("should leave a spool file that does not parse when it is younger than the grace period, and drop it when older", async () => {
    const partial = path.join(spoolDir(), spoolName(1_765_000_000_000_000, 7, "PostToolUse"));
    fs.writeFileSync(partial, '{"session_id":"x","tool_na');
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });
    expect(fs.existsSync(partial)).toBe(true);

    fs.writeFileSync(partial, JSON.stringify({ session_id: SID, tool_name: "Bash", tool_use_id: "late" }));
    stop = new AbortController();
    sleeps = 0;
    await runShipper({ api, ...harness(1) });
    expect(fs.existsSync(partial)).toBe(false);
    expect(api.calls[0]?.body.actions[0]?.tool_use_id).toBe("late");

    fs.writeFileSync(partial, "{");
    const old = new Date(clock - PARTIAL_GRACE_MS - 1000);
    fs.utimesSync(partial, old, old);
    stop = new AbortController();
    sleeps = 0;
    await runShipper({ api, ...harness(1) });
    expect(fs.existsSync(partial)).toBe(false);
    expect(logText()).toContain("dropped unreadable spool file");
  });

  it("should drop a spool file when it names no usable session", async () => {
    const file = spool("x", { session_id: "bad id" });
    await runShipper({ api: fakeApi(), ...harness(1) });

    expect(fs.existsSync(file)).toBe(false);
    expect(logText()).toContain("no usable session id");
  });

  it("should drop the oldest batches when the outbox is over its cap", async () => {
    for (let i = 1; i <= 5; i++) {
      fs.writeFileSync(path.join(outboxDir(), batch(i)), JSON.stringify({ actions: [{ tool_use_id: `b${i}` }] }));
    }

    await runShipper({ api: down(), maxBatches: 2, ...harness(1) });

    expect(outbox()).toEqual([batch(4), batch(5)]);
    expect(logText()).toContain("dropped the 3 oldest");
  });

  it("should add to the newest batch when it has room, and start another when it is full", async () => {
    fs.writeFileSync(path.join(outboxDir(), batch(1)), JSON.stringify({ actions: [{ tool_use_id: "old", tool_name: "Bash" }] }));
    spool("new");
    await runShipper({ api: down(), ...harness(1) });
    expect(readBatch(batch(1)).map((a) => a.tool_use_id)).toEqual(["old", "new"]);

    const full = Array.from({ length: MAX_BATCH_ACTIONS }, (_, i) => ({ tool_use_id: `f${i}` }));
    fs.writeFileSync(path.join(outboxDir(), batch(2)), JSON.stringify({ actions: full }));
    spool("next");
    stop = new AbortController();
    sleeps = 0;
    await runShipper({ api: down(), ...harness(1) });
    expect(outbox()).toEqual([batch(1), batch(2), batch(3)]);
    expect(readBatch(batch(3)).map((a) => a.tool_use_id)).toEqual(["next"]);
  });

  it("should start a new batch when the next action would pass the byte limit", async () => {
    const big = "x".repeat(900);
    for (let i = 0; i < 4; i++) {
      spool(`big${i}`, { cwd: `/${big}` });
    }
    const filler = Array.from({ length: 10 }, (_, i) => ({ tool_use_id: `p${i}`, pad: "y".repeat((MAX_BATCH_BYTES - 1000) / 10) }));
    fs.writeFileSync(path.join(outboxDir(), batch(1)), JSON.stringify({ actions: filler }));

    await runShipper({ api: down(), ...harness(1) });

    expect(outbox()).toHaveLength(2);
    expect(readBatch(batch(2)).length).toBeGreaterThan(0);
  });

  it("should delete a batch file when it holds no actions", async () => {
    fs.writeFileSync(path.join(outboxDir(), batch(1)), "not json");
    fs.writeFileSync(path.join(outboxDir(), batch(2)), JSON.stringify({ actions: [] }));
    fs.writeFileSync(path.join(outboxDir(), "readme.txt"), "ignored");
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });

    expect(api.calls).toEqual([]);
    expect(outbox()).toEqual(["readme.txt"]);
    expect(logText()).toContain("dropped unreadable batch");
  });

  it("should exit quietly when another shipper holds the pid file", async () => {
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "ship-actions"], { stdio: "ignore" });
    try {
      fs.writeFileSync(shipperPidFile(), `${other.pid}\n`);
      spool("a");
      const api = fakeApi();

      const ran = await runShipper({ api, ...harness(5) });

      expect(ran).toBe(false);
      expect(api.calls).toEqual([]);
      expect(fs.readFileSync(shipperPidFile(), "utf8").trim()).toBe(String(other.pid));
      expect(fs.readdirSync(spoolDir())).toHaveLength(1);
    } finally {
      other.kill();
    }
  });

  it("should reclaim the pid file when its number now belongs to some other process", async () => {
    fs.writeFileSync(shipperPidFile(), `${process.ppid}\n`);

    expect(await runShipper({ api: fakeApi(), ...harness(1) })).toBe(true);
  });

  it("should stop when the pid file no longer names it", async () => {
    spool("a");
    const api = fakeApi();
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "ship-actions"], { stdio: "ignore" });
    try {
      let passes = 0;
      await runShipper({
        api,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
          if (++passes === 1) {
            fs.writeFileSync(shipperPidFile(), `${other.pid}\n`);
            spool("b");
          }
        },
        signal: stop.signal
      });

      expect(passes).toBe(1);
      expect(api.calls).toEqual([]);
      expect(outbox()).toHaveLength(1);
      expect(fs.readFileSync(shipperPidFile(), "utf8").trim()).toBe(String(other.pid));
    } finally {
      other.kill();
    }
  });

  it("should send each action's input as a string of JSON, so prose keys never reach the hub as keys", async () => {
    const answers = { "Leaving V077-V079 free is unsafe, or any of them?": "Yes" };
    spool("ask", { tool_name: "AskUserQuestion", tool_input: { answers } });
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });

    const sent = api.calls[0]?.body.actions[0] as Record<string, unknown>;
    expect("input" in sent).toBe(false);
    expect(JSON.parse(sent.input_json as string)).toEqual({ answers });
  });

  it("should split a batch queued before it was sized by what is sent into requests that each fit", async () => {
    const quotes = '"'.repeat(1500);
    const actions = Array.from({ length: 120 }, (_, i) => ({ tool_use_id: `q${i}`, input: { text: quotes } }));
    fs.writeFileSync(path.join(outboxDir(), batch(1)), JSON.stringify({ actions }));
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });

    const sizes = api.calls.map((c) => Buffer.byteLength(JSON.stringify(c.body), "utf8"));
    expect(api.calls.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_BATCH_BYTES + 100);
    expect(api.calls.flatMap((c) => c.body.actions.map((a) => a.tool_use_id))).toEqual(actions.map((a) => a.tool_use_id));
    expect(outbox()).toEqual([]);
  });

  it("should send batches ordered by seq and then pid when their names carry both", async () => {
    fs.writeFileSync(path.join(outboxDir(), batch(2, 99)), JSON.stringify({ actions: [{ tool_use_id: "from-99" }] }));
    fs.writeFileSync(path.join(outboxDir(), batch(2, 7)), JSON.stringify({ actions: [{ tool_use_id: "from-7" }] }));
    fs.writeFileSync(path.join(outboxDir(), batch(1, 500)), JSON.stringify({ actions: [{ tool_use_id: "first" }] }));
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });

    expect(api.calls.map((c) => c.body.actions[0]?.tool_use_id)).toEqual(["first", "from-7", "from-99"]);
  });

  it("should carry on when something has reached the spool after an idle exit", async () => {
    let passes = 0;
    const api = fakeApi();

    await runShipper({
      api,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        passes++;
        if (clock - start >= IDLE_EXIT_MS && !late) {
          late = true;
          spool("late");
        }
        if (late && api.calls.length > 0) {
          stop.abort();
        }
      },
      signal: stop.signal
    });

    expect(api.calls.map((c) => c.body.actions[0]?.tool_use_id)).toEqual(["late"]);
    expect(passes).toBeGreaterThan(IDLE_EXIT_MS / POLL_MS);
  });

  it("should leave an idle exit be when another shipper took the pid file in the gap", async () => {
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "ship-actions"], { stdio: "ignore" });
    try {
      let armed = false;
      const ran = await runShipper({
        api: fakeApi(),
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
          if (clock - start >= IDLE_EXIT_MS - POLL_MS && !armed) {
            armed = true;
            fs.rmSync(shipperPidFile());
            fs.writeFileSync(shipperPidFile(), `${other.pid}\n`);
          }
        },
        signal: stop.signal
      });

      expect(ran).toBe(true);
      expect(fs.readFileSync(shipperPidFile(), "utf8").trim()).toBe(String(other.pid));
    } finally {
      other.kill();
    }
  });

  it("should rotate the log by size and write nothing when a pass did nothing", async () => {
    fs.writeFileSync(actionsLogFile(), "x".repeat(1024 * 1024 + 10));
    const api = fakeApi();
    spool("a");

    await runShipper({ api, ...harness(6) });

    expect(fs.existsSync(`${actionsLogFile()}.1`)).toBe(true);
    expect(logText().split("\n").filter(Boolean)).toEqual([
      expect.stringContaining("shipper started"),
      expect.stringContaining("shipped 1 actions"),
      expect.stringContaining("shipper stopped")
    ]);
  });

  it("should keep filling the one open batch when passes follow one another", async () => {
    spool("a");

    await runShipper({
      api: down(),
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        if (++sleeps === 1) {
          spool("b");
        } else if (sleeps > 2) {
          stop.abort();
        }
      },
      signal: stop.signal
    });

    expect(outbox()).toEqual([batch(1)]);
    expect(readBatch(batch(1)).map((a) => a.tool_use_id)).toEqual(["a", "b"]);
  });

  it("should reclaim a pid file and release it on exit when a dead shipper left it", async () => {
    fs.writeFileSync(shipperPidFile(), "2147483646\n");

    const ran = await runShipper({ api: fakeApi(), ...harness(1) });

    expect(ran).toBe(true);
    expect(fs.existsSync(shipperPidFile())).toBe(false);
  });

  it("should exit when there has been nothing to do for the idle period", async () => {
    const api = fakeApi();
    spool("a");

    const ran = await runShipper({
      api,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      host: "box"
    });

    expect(ran).toBe(true);
    expect(api.calls).toHaveLength(1);
    expect(clock).toBeGreaterThanOrEqual(IDLE_EXIT_MS);
    expect(fs.existsSync(shipperPidFile())).toBe(false);
  });

  it("should exit when the spool has been quiet for the idle period, whatever waits in the outbox", async () => {
    spool("a");
    const api = down();

    const ran = await runShipper({
      api,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      }
    });

    expect(ran).toBe(true);
    expect(clock - start).toBeGreaterThanOrEqual(IDLE_EXIT_MS);
    expect(clock - start).toBeLessThan(IDLE_EXIT_MS + 2 * POLL_MS);
    expect(outbox()).toHaveLength(1);
    expect(fs.existsSync(shipperPidFile())).toBe(false);
  });

  it("should stay alive while new calls keep reaching the spool, though the hub is down", async () => {
    let passes = 0;

    await runShipper({
      api: down(),
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        spool(`t${passes}`);
        if (++passes >= IDLE_EXIT_MS / POLL_MS + 10) {
          stop.abort();
        }
      },
      signal: stop.signal
    });

    expect(passes).toBeGreaterThan(IDLE_EXIT_MS / POLL_MS);
  });

  it("should still cap the outbox and send what is in it when compacting fails every pass", async () => {
    for (let i = 1; i <= 4; i++) {
      fs.writeFileSync(path.join(outboxDir(), batch(i)), JSON.stringify({ actions: [{ tool_use_id: `b${i}` }] }));
    }
    spool("stuck");
    const api = fakeApi();

    await runShipper({ api, maxBatches: 2, ...harness(3), patterns: {} as RegExp[] });

    expect(api.calls.map((c) => c.body.actions[0]?.tool_use_id)).toEqual(["b3", "b4"]);
    expect(outbox()).toEqual([]);
    expect(fs.readdirSync(spoolDir())).toHaveLength(1);
    expect(logText().match(/pass failed \(compact\)/g)).toHaveLength(1);
  });

  it("should log the failure and carry on when a pass fails", async () => {
    spool("a");
    const api = fakeApi();

    await runShipper({ api, ...harness(2), patterns: {} as RegExp[] });

    expect(logText()).toContain("pass failed");
  });

  it("should use the real clock and stop at once when told to", async () => {
    const api = fakeApi();
    const run = runShipper({ api, signal: stop.signal, pollMs: 20, idleMs: 60_000 });
    spool("live");
    await vi.waitFor(() => expect(outbox()).toHaveLength(1), { timeout: 5000 });
    stop.abort();

    expect(await run).toBe(true);
    expect(api.calls).toHaveLength(1);
    expect(fs.existsSync(shipperPidFile())).toBe(false);
  });

  it("should stop waiting when the signal aborts mid-sleep", async () => {
    const run = runShipper({ api: fakeApi(), signal: stop.signal, pollMs: 60_000, idleMs: 120_000 });
    await vi.waitFor(() => expect(fs.existsSync(shipperPidFile())).toBe(true));
    const started = Date.now();
    stop.abort();

    await run;

    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("should send a quiet batch with the later actions when its oldest action is ten seconds old", async () => {
    const api = fakeApi();
    spool("a");
    let passes = 0;

    await runShipper({
      api,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        passes++;
        if (passes === 2) {
          spool("b");
        }
        if (api.calls.length > 0) {
          stop.abort();
        }
      },
      signal: stop.signal
    });

    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.at).toBeGreaterThanOrEqual(start + UPLOAD_AFTER_MS);
    expect(api.calls[0]?.body.actions.map((a) => a.tool_use_id)).toEqual(["a", "b"]);
  });

  it("should send a batch at once when it has filled", async () => {
    for (let i = 0; i < MAX_BATCH_ACTIONS; i++) {
      spool(`t${i}`);
    }
    const api = fakeApi();

    await runShipper({ api, ...harness(0), sleep: async () => stop.abort() });

    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.at).toBe(start);
  });

  it("should send batches already on disk without waiting when it starts with an empty spool", async () => {
    fs.writeFileSync(path.join(outboxDir(), batch(1)), JSON.stringify({ actions: [{ tool_use_id: "left-over" }] }));
    const api = fakeApi();

    await runShipper({ api, ...harness(0), sleep: async () => stop.abort() });

    expect(api.calls.map((c) => c.body.actions[0]?.tool_use_id)).toEqual(["left-over"]);
  });

  it("should send what is waiting when told to stop and the hub is not being backed off from", async () => {
    spool("a");
    const up = fakeApi();
    await runShipper({ api: up, ...harness(1) });
    expect(up.calls).toHaveLength(1);

    spool("b");
    stop = new AbortController();
    sleeps = 0;
    const failing = down();
    await runShipper({ api: failing, ...harness(1) });
    expect(failing.calls).toHaveLength(1);
    expect(outbox()).toHaveLength(1);
  });

  const refusals = [
    ["a missing credential", () => new CredentialError("no agent-hub credential")],
    ["a 401", () => new ApiError(401, null, "POST", "/api/agent/actions")],
    ["a 403", () => new ApiError(403, null, "POST", "/api/agent/actions")]
  ] as const;

  const gapsOf = (api: { calls: { at: number }[] }) => api.calls.slice(1).map((c, i) => c.at - (api.calls[i] as { at: number }).at);

  it.each(refusals)("should treat %s as an ordinary failure when it happens once", async (_label, failure) => {
    spool("a");
    let first = true;
    const api = fakeApi(() => {
      if (first) {
        first = false;
        throw failure();
      }
    });

    await runShipper({ api, ...harness(10) });

    expect(api.calls).toHaveLength(2);
    expect(gapsOf(api)[0]).toBeLessThan(BACKOFF_START_MS + POLL_MS);
    expect(outbox()).toEqual([]);
  });

  it.each(refusals)("should stand down to a 30 minute ceiling when %s has happened three times running", async (_label, failure) => {
    spool("a");
    const api = fakeApi(() => {
      throw failure();
    });

    await runShipper({ api, ...harness(1200), idleMs: 24 * 3600 * 1000 });

    const gaps = gapsOf(api);
    expect(gaps[1]).toBeLessThan(BACKOFF_MAX_MS);
    expect(gaps[2]).toBeGreaterThanOrEqual(AUTH_BACKOFF_MAX_MS);
    expect(gaps[2]).toBeLessThan(AUTH_BACKOFF_MAX_MS + POLL_MS);
  });

  it("should stand down at once when the hub has no such route", async () => {
    spool("a");
    const api = fakeApi(() => {
      throw new ApiError(404, { error: "<!DOCTYPE html><html>" }, "POST", "/api/agent/actions");
    });

    await runShipper({ api, ...harness(1200), idleMs: 24 * 3600 * 1000 });

    expect(gapsOf(api)[0]).toBeGreaterThanOrEqual(AUTH_BACKOFF_MAX_MS);
  });

  it("should not count three failures when a failure of another kind comes between", async () => {
    spool("a");
    const kinds = [
      () => new CredentialError("x"),
      () => new CredentialError("x"),
      () => new Error("net"),
      () => new CredentialError("x"),
      () => new CredentialError("x")
    ];
    const api = fakeApi((_body, call) => {
      const failure = kinds[call - 1];
      if (failure) {
        throw failure();
      }
    });

    await runShipper({ api, ...harness(1200), idleMs: 24 * 3600 * 1000 });

    expect(Math.max(...gapsOf(api).slice(0, 4))).toBeLessThan(BACKOFF_MAX_MS + POLL_MS);
  });

  it("should keep to its schedule across a restart when a hub failure is on disk", async () => {
    spool("a");
    const first = down();
    await runShipper({ api: first, ...harness(6) });
    expect(first.calls).toHaveLength(1);
    const scheduled = JSON.parse(fs.readFileSync(retryFile(), "utf8")) as { at: number; reason: string; backoff: number };
    expect(scheduled).toMatchObject({ reason: "unreachable", backoff: BACKOFF_START_MS });

    const second = fakeApi();
    stop = new AbortController();
    sleeps = 0;
    clock = scheduled.at - 3000;
    await runShipper({ api: second, now: () => clock, sleep: async () => stop.abort(), signal: stop.signal });
    expect(second.calls).toEqual([]);

    stop = new AbortController();
    clock = scheduled.at;
    await runShipper({ api: second, ...harness(1) });
    expect(second.calls).toHaveLength(1);
    expect(fs.existsSync(retryFile())).toBe(false);
  });

  it("should compact the spool on every pass while uploads are held back", async () => {
    fs.writeFileSync(retryFile(), JSON.stringify({ at: clock + 3600_000, reason: "auth", backoff: 1800_000, authFailures: 3 }));
    spool("a");
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });

    expect(fs.readdirSync(spoolDir())).toEqual([]);
    expect(readBatch(batch(1)).map((a) => a.tool_use_id)).toEqual(["a"]);
    expect(api.calls).toEqual([]);
  });

  it("should ignore a schedule file that is not one when it reads it", async () => {
    fs.writeFileSync(retryFile(), "nonsense");
    spool("a");
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });

    expect(api.calls).toHaveLength(1);
  });

  it("should neither back off nor write a schedule when an upload is aborted by the stop signal, and still send one batch on the way out", async () => {
    spool("a");
    fs.writeFileSync(path.join(outboxDir(), batch(9)), JSON.stringify({ actions: [{ tool_use_id: "older" }] }));
    const timeouts: (number | undefined)[] = [];
    let calls = 0;
    const api = {
      postActions: async (_body: ActionsBody, opts?: { signal?: AbortSignal; timeoutMs?: number }) => {
        timeouts.push(opts?.timeoutMs);
        if (calls++ === 0) {
          stop.abort();
          throw new Error("aborted");
        }
        return { accepted: 1 };
      }
    };

    await runShipper({ api, now: () => clock, sleep: async () => {}, signal: stop.signal });

    expect(timeouts).toEqual([UPLOAD_TIMEOUT_MS, FINAL_UPLOAD_TIMEOUT_MS]);
    expect(fs.existsSync(retryFile())).toBe(false);
  });

  it("should ship again when a refused credential has been put right", async () => {
    spool("a");
    let signedIn = false;
    const api = fakeApi(() => {
      if (!signedIn) {
        throw new CredentialError("no agent-hub credential");
      }
    });
    await runShipper({ api, ...harness(1) });
    signedIn = true;
    clock += AUTH_BACKOFF_MAX_MS;
    stop = new AbortController();
    sleeps = 0;

    await runShipper({ api, ...harness(1) });

    expect(outbox()).toEqual([]);
  });

  it("should not hold the same actions twice when writing a batch fails", async () => {
    spool("a");
    const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    });

    await runShipper({ api: down(), ...harness(2) });

    expect(rename).toHaveBeenCalled();
    expect(logText()).toContain("pass failed");
    expect(readBatch(batch(1)).map((a) => a.tool_use_id)).toEqual(["a"]);
    expect(fs.readdirSync(spoolDir())).toEqual([]);
  });

  it("should roll the open batch back to what is on disk when appending to it fails", async () => {
    spool("a");
    await runShipper({ api: down(), ...harness(1) });
    spool("b");
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("ENOSPC");
    });
    stop = new AbortController();
    sleeps = 0;
    let passes = 0;
    const state = { api: down(), now: () => clock, signal: stop.signal };

    await runShipper({
      ...state,
      sleep: async (ms) => {
        clock += ms;
        if (++passes === 3) {
          stop.abort();
        }
      }
    });

    expect(readBatch(batch(1)).map((a) => a.tool_use_id)).toEqual(["a", "b"]);
  });
});

describe("stopping", () => {
  it("should hand the abort signal to the request and send no more batches when it has aborted", async () => {
    for (const n of [1, 2, 3]) {
      fs.writeFileSync(path.join(outboxDir(), batch(n)), JSON.stringify({ actions: [{ tool_use_id: `b${n}` }] }));
    }
    const seen: (AbortSignal | undefined)[] = [];
    const api = {
      calls: [] as ActionsBody[],
      postActions: async (body: ActionsBody, opts?: { signal?: AbortSignal }) => {
        seen.push(opts?.signal);
        api.calls.push(body);
        stop.abort();
        return { accepted: 1 };
      }
    };

    await runShipper({ api, now: () => clock, sleep: async () => {}, signal: stop.signal });

    expect(seen[0]).toBe(stop.signal);
    expect(api.calls.map((c) => c.actions[0]?.tool_use_id)).toEqual(["b1", "b2"]);
    expect(outbox()).toEqual([batch(3)]);
  });

  it("should return at once from a sleep when the signal has already aborted", async () => {
    stop.abort();
    const started = Date.now();

    await runShipper({ api: fakeApi(), signal: stop.signal, pollMs: 60_000 });

    expect(Date.now() - started).toBeLessThan(2000);
  });
});
