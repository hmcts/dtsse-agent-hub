import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { useTempClaudeHome } from "../__fixtures__/claude-home.ts";
import { runCli } from "../cli.ts";
import { runHook } from "../hooks.ts";
import { actionsDir, actionsLogFile, ensureShipper, isActionEvent, parseSpoolName, shipperPidFile, spoolDir, spoolName, spoolPayload } from "./spool.ts";

const home = useTempClaudeHome();
const SID = "0f8a6a1e-1234-4000-8000-000000000001";

beforeEach(() => {
  fs.rmSync(actionsDir(), { recursive: true, force: true });
});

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
  it("should round-trip through spoolName and parseSpoolName", () => {
    expect(parseSpoolName(spoolName(1_765_000_000_123_456, 99, "PostToolUse"))).toEqual({ micros: 1_765_000_000_123_456, pid: 99, event: "PostToolUse" });
  });

  it("should pad the time to the 16 digits the bash gate writes, so names sort by time", () => {
    expect(spoolName(5, 1, "PostToolUse")).toBe("0000000000000005-1.PostToolUse.json");
  });

  it.each(["x.json", "123-4.PostToolUse.json", "0000000000000005-1.json"])("should not parse %s", (name) => {
    expect(parseSpoolName(name)).toBeNull();
  });

  it("should accept only the two post-tool events", () => {
    expect(isActionEvent("PostToolUse")).toBe(true);
    expect(isActionEvent("PostToolUseFailure")).toBe(true);
    expect(isActionEvent("PreToolUse")).toBe(false);
  });
});

describe("ensureShipper", () => {
  it("should start nothing while the pid file names a live process", () => {
    fs.mkdirSync(actionsDir(), { recursive: true });
    fs.writeFileSync(shipperPidFile(), `${process.pid}\n`);

    expect(ensureShipper({ AGENT_HUB_CLI_JS: recorder("alive").cli })).toBe(false);
  });

  it("should start the shipper detached when there is none, with its output in the actions log", async () => {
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

  it("should spool the payload, start the shipper and print nothing", async () => {
    const { cli, marker } = recorder("hook");

    const out = await runHook("PostToolUse", payload, { ...process.env, AGENT_HUB_CLI_JS: cli });

    expect(out).toBe("");
    const files = fs.readdirSync(spoolDir());
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.PostToolUse\.json$/);
    expect(JSON.parse(fs.readFileSync(path.join(spoolDir(), files[0] as string), "utf8"))).toEqual(payload);
    expect(await appears(marker)).toBe(true);
  });

  it("should spool a failure under its own event name, for a session with no valid id too", async () => {
    fs.mkdirSync(actionsDir(), { recursive: true });
    fs.writeFileSync(shipperPidFile(), `${process.pid}\n`);

    await runHook("PostToolUseFailure", { tool_name: "Bash" }, { ...process.env });

    expect(fs.readdirSync(spoolDir())[0]).toMatch(/\.PostToolUseFailure\.json$/);
  });

  it("should spool nothing for a payload that is not an object", async () => {
    expect(await runHook("PostToolUse", null, { ...process.env })).toBe("");
    expect(fs.existsSync(spoolDir())).toBe(false);
  });

  it("should do nothing in a process agent-hub started itself", async () => {
    expect(await runHook("PostToolUse", payload, { ...process.env, AGENT_HUB_CHILD: "1" })).toBe("");
    expect(fs.existsSync(spoolDir())).toBe(false);
  });
});

describe("spoolPayload", () => {
  it("should write a private file named for the time given", () => {
    spoolPayload("PostToolUse", { a: 1 }, 1_765_000_000_123);

    const [name] = fs.readdirSync(spoolDir());
    expect(name).toBe(`1765000000123000-${process.pid}.PostToolUse.json`);
    expect(fs.statSync(path.join(spoolDir(), name as string)).mode & 0o777).toBe(0o600);
  });
});

describe("agent-hub ship-actions", () => {
  it("should run the shipper until it is told to stop, then exit 0 having printed nothing", async () => {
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
});
