import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTempClaudeHome } from "../__fixtures__/claude-home.ts";
import { fakeShipper } from "../__fixtures__/fake-shipper.ts";
import { runCli } from "../cli.ts";
import { runHook } from "../hooks.ts";
import {
  actionsDir,
  actionsLogFile,
  ensureShipper,
  isActionEvent,
  nodeOnPath,
  parseSpoolName,
  SPAWN_GAP_SECONDS,
  SPOOL_MAX_FILES,
  shipperAlive,
  shipperPidFile,
  spoolDir,
  spoolName,
  spoolPayload,
  unsupportedFile
} from "./spool.ts";

const home = useTempClaudeHome();
const SID = "0f8a6a1e-1234-4000-8000-000000000001";

const shippers: ChildProcess[] = [];

beforeEach(() => {
  fs.rmSync(actionsDir(), { recursive: true, force: true });
});

afterEach(() => {
  for (const child of shippers.splice(0)) {
    child.kill();
  }
});

function liveShipper(): number {
  const child = fakeShipper();
  shippers.push(child);
  return child.pid as number;
}

// Stands in for the compiled CLI, so a started shipper can be seen without running one.
function recorder(name: string): { cli: string; marker: string } {
  const marker = path.join(home().root, `${name}.ran`);
  const cli = path.join(home().root, `${name}.mjs`);
  fs.writeFileSync(cli, `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(" "));\n`);
  return { cli, marker };
}

async function appears(file: string): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(file)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

describe("spool names", () => {
  it("should round-trip when a name is built and then parsed", () => {
    expect(parseSpoolName(spoolName(1_765_000_000_123_456, 99, "PostToolUse"))).toEqual({ micros: 1_765_000_000_123_456, pid: 99, event: "PostToolUse" });
  });

  it("should pad the time to 16 digits when it is shorter, so names sort by time", () => {
    expect(spoolName(5, 1, "PostToolUse")).toBe("0000000000000005-1.PostToolUse.json");
  });

  it.each(["x.json", "123-4.PostToolUse.json", "0000000000000005-1.json"])("should not parse when the name is %s", (name) => {
    expect(parseSpoolName(name)).toBeNull();
  });

  it("should accept only the two post-tool events when asked about any event", () => {
    expect(isActionEvent("PostToolUse")).toBe(true);
    expect(isActionEvent("PostToolUseFailure")).toBe(true);
    expect(isActionEvent("PreToolUse")).toBe(false);
  });
});

describe("actionsDir", () => {
  it("should be the plain actions directory when no hub is named", () => {
    expect(actionsDir({})).toBe(path.join(home().hub, "actions"));
  });

  it("should add the sanitised hub URL and dev user when either is named", () => {
    expect(actionsDir({ AGENT_HUB_URL: "http://localhost:3000/", AGENT_HUB_DEV_USER: "oid|Al ice" })).toBe(
      path.join(home().hub, "actions", "http___localhost_3000_-oid_Al_ice")
    );
    expect(actionsDir({ AGENT_HUB_URL: "https://hub" })).toBe(path.join(home().hub, "actions", "https___hub-"));
    expect(actionsDir({ AGENT_HUB_DEV_USER: "u" })).toBe(path.join(home().hub, "actions", "-u"));
  });
});

describe("shipperAlive", () => {
  it.each([null, 0, -3, 2147483646])("should be false when the pid is %s", (pid) => {
    expect(shipperAlive(pid)).toBe(false);
  });

  it("should be false when the live process is not running ship-actions", () => {
    expect(shipperAlive(process.pid)).toBe(false);
  });

  it("should be false when the process belongs to another user, as the bash gate reads it", () => {
    expect(shipperAlive(1)).toBe(false);
  });

  it("should be true when the process is a live ship-actions", () => {
    expect(shipperAlive(liveShipper())).toBe(true);
  });
});

describe("nodeOnPath", () => {
  it("should find the first executable file called node, skipping a directory, a plain file and an empty entry", () => {
    const base = fs.mkdtempSync(path.join(home().root, "path-"));
    const dirs = ["a", "b", "c", "d"].map((name) => path.join(base, name));
    for (const d of dirs) {
      fs.mkdirSync(d);
    }
    fs.mkdirSync(path.join(dirs[0] as string, "node"));
    fs.writeFileSync(path.join(dirs[1] as string, "node"), "", { mode: 0o644 });
    fs.writeFileSync(path.join(dirs[2] as string, "node"), "", { mode: 0o755 });
    fs.writeFileSync(path.join(dirs[3] as string, "node"), "", { mode: 0o755 });

    expect(nodeOnPath({ PATH: `:${dirs.join(":")}` })).toBe(path.join(dirs[2] as string, "node"));
  });

  it("should be null when the PATH is unset or holds no node", () => {
    expect(nodeOnPath({})).toBeNull();
    expect(nodeOnPath({ PATH: home().root })).toBeNull();
  });
});

describe("unsupportedFile", () => {
  it("should differ between two nodes, so a marker for one is not read for the other", () => {
    const base = fs.mkdtempSync(path.join(home().root, "nodes-"));
    for (const name of ["x", "y"]) {
      fs.mkdirSync(path.join(base, name));
      fs.writeFileSync(path.join(base, name, "node"), "", { mode: 0o755 });
    }

    expect(unsupportedFile({ PATH: path.join(base, "x") })).not.toBe(unsupportedFile({ PATH: path.join(base, "y") }));
  });
});

describe("ensureShipper rate", () => {
  it("should start the shipper at most once when asked again inside the spawn gap", () => {
    const env = { ...process.env, AGENT_HUB_CLI_JS: recorder("gap").cli };

    expect(ensureShipper(env, 1000)).toBe(true);
    expect(ensureShipper(env, 1000 + SPAWN_GAP_SECONDS - 1)).toBe(false);
    expect(ensureShipper(env, 1000 + SPAWN_GAP_SECONDS)).toBe(true);
  });

  it("should start nothing when the pid file names a live shipper", () => {
    fs.mkdirSync(actionsDir(), { recursive: true });
    fs.writeFileSync(shipperPidFile(), `${liveShipper()}\n`);

    expect(ensureShipper({ AGENT_HUB_CLI_JS: recorder("alive").cli })).toBe(false);
  });

  it("should start the shipper detached with its output in the actions log when there is none", async () => {
    const { cli, marker } = recorder("missing");

    expect(ensureShipper({ ...process.env, AGENT_HUB_CLI_JS: cli })).toBe(true);

    expect(await appears(marker)).toBe(true);
    expect(fs.readFileSync(marker, "utf8")).toBe("ship-actions");
    expect(fs.existsSync(actionsLogFile())).toBe(true);
  });

  it("should not throw when the log it would write to cannot be opened", () => {
    fs.mkdirSync(actionsLogFile(), { recursive: true });

    expect(ensureShipper({ ...process.env, AGENT_HUB_CLI_JS: recorder("blocked").cli })).toBe(false);
  });
});

describe("a post-tool hook that reaches node", () => {
  const payload = { session_id: SID, tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "toolu_1" };

  it("should spool the payload, start the shipper and print nothing when a post-tool hook reaches node", async () => {
    const { cli, marker } = recorder("hook");

    const out = await runHook("PostToolUse", payload, { ...process.env, AGENT_HUB_CLI_JS: cli });

    expect(out).toBe("");
    const files = fs.readdirSync(spoolDir());
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.PostToolUse\.json$/);
    expect(JSON.parse(fs.readFileSync(path.join(spoolDir(), files[0] as string), "utf8"))).toEqual(payload);
    expect(await appears(marker)).toBe(true);
  });

  it("should spool a failure under its own event name when the session has no valid id", async () => {
    fs.mkdirSync(actionsDir(), { recursive: true });
    fs.writeFileSync(shipperPidFile(), `${liveShipper()}\n`);

    await runHook("PostToolUseFailure", { tool_name: "Bash" }, { ...process.env });

    expect(fs.readdirSync(spoolDir())[0]).toMatch(/\.PostToolUseFailure\.json$/);
  });

  it("should spool nothing when the payload is not an object", async () => {
    expect(await runHook("PostToolUse", null, { ...process.env })).toBe("");
    expect(fs.existsSync(spoolDir())).toBe(false);
  });

  it("should do nothing when agent-hub started the process itself", async () => {
    expect(await runHook("PostToolUse", payload, { ...process.env, AGENT_HUB_CHILD: "1" })).toBe("");
    expect(fs.existsSync(spoolDir())).toBe(false);
  });
});

describe("spoolPayload", () => {
  it("should write nothing when the spool already holds its limit", () => {
    fs.mkdirSync(spoolDir(), { recursive: true });
    for (let i = 0; i < SPOOL_MAX_FILES; i++) {
      fs.writeFileSync(path.join(spoolDir(), `f${i}`), "");
    }

    expect(spoolPayload("PostToolUse", { a: 1 })).toBe(false);
    expect(fs.readdirSync(spoolDir())).toHaveLength(SPOOL_MAX_FILES);
  });

  it("should write a private file named for the time when given one", () => {
    spoolPayload("PostToolUse", { a: 1 }, 1_765_000_000_123);

    const [name] = fs.readdirSync(spoolDir());
    expect(name).toBe(`1765000000123000-${process.pid}.PostToolUse.json`);
    expect(fs.statSync(path.join(spoolDir(), name as string)).mode & 0o777).toBe(0o600);
  });
});

const hangups = process.listenerCount("SIGHUP");

describe("agent-hub ship-actions", () => {
  it("should run the shipper until told to stop and then exit 0 printing nothing when started as ship-actions", async () => {
    const posts: unknown[] = [];
    const api = {
      postActions: async (body: unknown) => {
        posts.push(body);
        return { accepted: 1 };
      }
    };
    const before = process.listenerCount("SIGTERM");
    const printed: string[] = [];
    fs.mkdirSync(spoolDir(), { recursive: true });
    fs.writeFileSync(path.join(spoolDir(), spoolName(1_765_000_000_000_000, 1, "PostToolUse")), JSON.stringify({ session_id: SID, tool_name: "Bash" }));

    const run = runCli(["ship-actions"], {
      api: api as never,
      print: (m) => printed.push(m),
      printError: (m) => printed.push(m)
    });
    for (let i = 0; i < 100 && posts.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    process.emit("SIGTERM");

    expect(await run).toBe(0);
    expect(posts).toHaveLength(1);
    expect(printed).toEqual([]);
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });

  it("should keep running on SIGHUP and stop on SIGTERM when started as ship-actions", async () => {
    const api = { postActions: async () => ({ accepted: 1 }) };
    const run = runCli(["ship-actions"], { api: api as never, print: () => {}, printError: () => {} });
    await vi.waitFor(() => expect(fs.existsSync(shipperPidFile())).toBe(true), { timeout: 5000 });

    process.emit("SIGHUP");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stillThere = fs.existsSync(shipperPidFile());
    process.emit("SIGTERM");

    expect(stillThere).toBe(true);
    expect(await run).toBe(0);
    expect(process.listenerCount("SIGHUP")).toBe(hangups);
  });

  it("should leave the spool, write the marker for this node, log once and exit 1 when Node is older than 22", async () => {
    fs.mkdirSync(spoolDir(), { recursive: true });
    fs.writeFileSync(path.join(spoolDir(), spoolName(1_765_000_000_000_000, 1, "PostToolUse")), "{}");
    const errors: string[] = [];

    const code = await runCli(["ship-actions"], { nodeVersion: "20.11.0", printError: (m) => errors.push(m) });

    expect(code).toBe(1);
    expect(fs.readdirSync(spoolDir())).toHaveLength(1);
    expect(fs.readFileSync(actionsLogFile(), "utf8").trim().split("\n")).toHaveLength(1);
    expect(errors).toEqual(["agent-hub needs Node 22 or later (found v20.11.0)."]);
    expect(Number(fs.readFileSync(unsupportedFile(), "utf8"))).toBeGreaterThan(Date.now() / 1000 + 23 * 3600);
  });
});
