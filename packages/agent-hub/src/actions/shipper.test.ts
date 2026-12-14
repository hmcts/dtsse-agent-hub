import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTempClaudeHome } from "../__fixtures__/claude-home.ts";
import { ApiError } from "../api.ts";
import type { ActionsBody } from "../wire.ts";
import {
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  IDLE_EXIT_MS,
  MAX_BATCH_ACTIONS,
  MAX_BATCH_BYTES,
  PARTIAL_GRACE_MS,
  POLL_MS,
  runShipper,
  UPLOAD_TIMEOUT_MS
} from "./shipper.ts";
import { actionsLogFile, ensureActionDirs, outboxDir, shipperPidFile, spoolDir, spoolName } from "./spool.ts";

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
const outbox = () => fs.readdirSync(outboxDir()).sort();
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
  it("should keep batches on disk and back off exponentially to a ceiling while the hub is down, printing nothing", async () => {
    const out = vi.spyOn(process.stdout, "write");
    const err = vi.spyOn(process.stderr, "write");
    spool("a");
    spool("b");
    const api = down();

    await runShipper({ api, ...harness(400) });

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

  it("should drain the oldest batch first and delete each once the hub has taken it, after the hub comes back", async () => {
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

  it("should reset the backoff once an upload succeeds", async () => {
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

  it.each([400, 413, 422])("should delete a batch the hub refuses with %i and go on to the next", async (status) => {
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

  it.each([404, 500, 401])("should keep a batch the hub answers %i", async (status) => {
    spool("a");
    const api = fakeApi(() => {
      throw new ApiError(status, null, "POST", "/api/agent/actions");
    });
    await runShipper({ api, ...harness(1) });

    expect(outbox()).toHaveLength(1);
  });

  it("should leave a spool file that does not parse while it is younger than the grace period, and drop it once it is older", async () => {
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

  it("should drop a spool file that names no usable session", async () => {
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

  it("should add to the newest batch while it has room, and start another when it is full", async () => {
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

  it("should start a new batch before one passes the byte limit", async () => {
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

  it("should delete a batch file that holds no actions", async () => {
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

  it("should reclaim a pid file whose number now belongs to some other process", async () => {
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
      expect(api.calls).toHaveLength(1);
      expect(fs.readFileSync(shipperPidFile(), "utf8").trim()).toBe(String(other.pid));
    } finally {
      other.kill();
    }
  });

  it("should name each batch for its seq and its pid, ordered by seq and then pid", async () => {
    fs.writeFileSync(path.join(outboxDir(), batch(2, 99)), JSON.stringify({ actions: [{ tool_use_id: "from-99" }] }));
    fs.writeFileSync(path.join(outboxDir(), batch(2, 7)), JSON.stringify({ actions: [{ tool_use_id: "from-7" }] }));
    fs.writeFileSync(path.join(outboxDir(), batch(1, 500)), JSON.stringify({ actions: [{ tool_use_id: "first" }] }));
    const api = fakeApi();

    await runShipper({ api, ...harness(1) });

    expect(api.calls.map((c) => c.body.actions[0]?.tool_use_id)).toEqual(["first", "from-7", "from-99"]);
  });

  it("should look at the spool once more after an idle exit, and carry on when something has arrived", async () => {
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

  it("should leave an idle exit be when the spool is still empty, or another shipper took the pid file in the gap", async () => {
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

  it("should rotate the log by size during a run and write nothing for a pass that did nothing", async () => {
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

  it("should keep filling the one open batch across passes, and leave the outbox alone on a pass with an empty spool", async () => {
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

  it("should reclaim a pid file left by a dead shipper and release it on exit", async () => {
    fs.writeFileSync(shipperPidFile(), "2147483646\n");

    const ran = await runShipper({ api: fakeApi(), ...harness(1) });

    expect(ran).toBe(true);
    expect(fs.existsSync(shipperPidFile())).toBe(false);
  });

  it("should exit once there has been nothing to do for the idle period", async () => {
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

  it("should stay alive while a batch is waiting for the hub", async () => {
    spool("a");
    let passes = 0;

    await runShipper({
      api: down(),
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        if (++passes >= IDLE_EXIT_MS / POLL_MS + 10) {
          stop.abort();
        }
      },
      signal: stop.signal
    });

    expect(passes).toBeGreaterThan(IDLE_EXIT_MS / POLL_MS);
    expect(outbox()).toHaveLength(1);
  });

  it("should log a failed pass and carry on", async () => {
    spool("a");
    const api = fakeApi();

    await runShipper({ api, ...harness(2), patterns: {} as RegExp[] });

    expect(logText()).toContain("pass failed");
  });

  it("should use the real clock and wait, and stop at once when told to", async () => {
    const api = fakeApi();
    const run = runShipper({ api, signal: stop.signal, pollMs: 20, idleMs: 60_000 });
    spool("live");
    await vi.waitFor(() => expect(api.calls.length).toBeGreaterThan(0), { timeout: 5000 });
    stop.abort();

    expect(await run).toBe(true);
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
});
