import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeSecrets } from "../__fixtures__/claude-home.ts";
import { INPUT_MAX_BYTES, repoOfCall, SUMMARY_MAX, sendable, summarise, toAction } from "./record.ts";
import { spoolName } from "./spool.ts";

const NAME = spoolName(1_765_000_000_123_456, 4242, "PostToolUse");
const SID = "0f8a6a1e-1234-4000-8000-000000000001";

function actionFor(payload: Record<string, unknown>, name = NAME) {
  return toAction(name, { session_id: SID, tool_use_id: "toolu_01", ...payload }, { host: "box" });
}

describe("summarise", () => {
  it.each([
    ["Bash", { command: "ls -la" }, "ls -la"],
    ["Read", { file_path: "/a/b.ts" }, "/a/b.ts"],
    ["Edit", { file_path: "/a/c.ts", old_string: "x" }, "/a/c.ts"],
    ["Write", { file_path: "/a/d.ts" }, "/a/d.ts"],
    ["NotebookEdit", { notebook_path: "/a/n.ipynb" }, "/a/n.ipynb"],
    ["MultiEdit", { file_path: "/a/m.ts", edits: [] }, "/a/m.ts"],
    ["LS", { path: "/a/dir" }, "/a/dir"],
    ["Grep", { pattern: "foo", path: "src" }, "foo src"],
    ["Glob", { pattern: "**/*.ts" }, "**/*.ts"],
    ["WebFetch", { url: "https://example.org" }, "https://example.org"],
    ["Task", { description: "find it" }, "find it"],
    ["Agent", { description: "find that" }, "find that"],
    ["mcp__jenkins__get_build", { build: 12, job: "pcs-api" }, "pcs-api"],
    ["mcp__x__y", { long: "z".repeat(300) }, ""],
    ["TodoWrite", { todos: [] }, ""]
  ])("should summarise %s from its arguments when it is called with them", (tool, input, expected) => {
    expect(summarise(tool, input)).toBe(expected);
  });
});

describe("toAction", () => {
  it("should build the hub's record when the payload is a PostToolUse", () => {
    const action = actionFor({ tool_name: "Bash", tool_input: { command: "ls" }, tool_response: { stdout: "x" }, cwd: "/tmp" });
    expect(action).toEqual({
      session_id: SID,
      tool_use_id: "toolu_01",
      tool_name: "Bash",
      summary: "ls",
      input: { command: "ls" },
      is_error: false,
      cwd: "/tmp",
      repo: null,
      host: "box",
      occurred_at: "2025-12-06T05:46:40.123Z"
    });
  });

  it("should mark the call as an error when the event is PostToolUseFailure", () => {
    const name = spoolName(1_765_000_000_000_000, 1, "PostToolUseFailure");
    expect(actionFor({ tool_name: "Bash", tool_input: {}, error: "exit 1", hook_event_name: "PostToolUseFailure" }, name)?.is_error).toBe(true);
    expect(actionFor({ tool_name: "Bash", tool_input: {} }, name)?.is_error).toBe(true);
  });

  it.each([{ is_error: true }, { interrupted: true }])("should mark the call as an error when the response reports %j", (response) => {
    expect(actionFor({ tool_name: "Bash", tool_input: {}, tool_response: response })?.is_error).toBe(true);
  });

  it("should replace the input and name the tool as the summary when either holds a secret", () => {
    const action = actionFor({ tool_name: "Bash", tool_input: { command: `echo ${fakeSecrets.githubToken}` } });
    expect(JSON.stringify(action)).not.toContain(fakeSecrets.githubToken);
    expect(action?.summary).toBe("Bash");
    expect(action?.input).toEqual({ redacted: expect.any(String) });
  });

  it("should cut the summary when it is over its limit", () => {
    expect(actionFor({ tool_name: "Bash", tool_input: { command: "a".repeat(2000) } })?.summary).toHaveLength(SUMMARY_MAX);
  });

  it("should truncate the input and keep its start when it is over the byte limit", () => {
    const action = actionFor({ tool_name: "Write", tool_input: { content: `é${"b".repeat(9000)}` } });
    const input = action?.input as { truncated: string };
    expect(Buffer.byteLength(JSON.stringify(input))).toBeLessThanOrEqual(INPUT_MAX_BYTES);
    expect(input.truncated.startsWith('{"content":"é')).toBe(true);
  });

  it("should use an empty object when the call has no input", () => {
    expect(actionFor({ tool_name: "Stop" })?.input).toEqual({});
  });

  it("should derive a stable tool_use_id from the file name when the payload has none", () => {
    const a = toAction(NAME, { session_id: SID, tool_name: "Bash" });
    expect(a?.tool_use_id).toBe("spool-1765000000123456-4242_PostToolUse_json");
    expect(toAction(NAME, { session_id: SID, tool_name: "Bash" })?.tool_use_id).toBe(a?.tool_use_id);
  });

  it("should derive an id when the payload's is not one the hub accepts", () => {
    expect(actionFor({ tool_name: "Bash", tool_use_id: "has space" })?.tool_use_id).toMatch(/^spool-/);
  });

  it("should take the event from the payload rather than the file name when they differ", () => {
    expect(actionFor({ tool_name: "Bash", hook_event_name: "PostToolUseFailure" })?.is_error).toBe(true);
  });

  it("should name the tool unknown and leave the host null when the payload and the machine give none", () => {
    const action = toAction(NAME, { session_id: SID }, { host: "" });
    expect(action?.tool_name).toBe("unknown");
    expect(action?.host).toBeNull();
  });

  it("should default the host to this machine's name when none is given", () => {
    expect(toAction(NAME, { session_id: SID })?.host).toBe(os.hostname() || null);
  });

  it.each([
    ["a payload that is not an object", "x", NAME],
    ["no session id", {}, NAME],
    ["a session id the hub would refuse", { session_id: "a b" }, NAME],
    ["a file name that is not a spool name", { session_id: SID }, "other.json"]
  ])("should return null for %s", (_label, payload, name) => {
    expect(toAction(name, payload)).toBeNull();
  });
});

describe("occurred_at", () => {
  it("should use the current time instead when the spool file's time is in 1970", () => {
    const name = spoolName(86_400_000_000, 1, "PostToolUse");
    const action = toAction(name, { session_id: SID, tool_name: "Bash" }, { now: () => Date.UTC(2026, 11, 14) });

    expect(action?.occurred_at).toBe("2026-12-14T00:00:00.000Z");
  });

  it("should keep the spool file's time when it is in 2000 or later", () => {
    expect(toAction(spoolName(Date.UTC(2000, 0, 1) * 1000, 1, "PostToolUse"), { session_id: SID })?.occurred_at).toBe("2000-01-01T00:00:00.000Z");
  });
});

describe("text the hub would refuse", () => {
  it("should strip NUL and lone surrogates and keep paired ones when text holds both", () => {
    expect(sendable("a\0b\uD800c\uDC00d\u{1F600}e")).toBe("abcd\u{1F600}e");
  });

  it("should strip them from every field and every string in the input when a payload holds them", () => {
    const action = toAction(
      NAME,
      { session_id: SID, tool_use_id: "t", tool_name: "Ba\0sh", cwd: "/a\0b", tool_input: { command: "l\0s\uD800", nested: [{ "k\0": "v\uDC00" }] } },
      { host: "bo\0x" }
    );
    expect(action).toMatchObject({ tool_name: "Bash", cwd: "/ab", host: "box", summary: "ls", input: { command: "ls", nested: [{ k: "v" }] } });
    expect(JSON.stringify(action)).not.toMatch(/\\u0000|\\ud800|\\udc00/i);
  });

  it("should fall back to unknown and null when nothing is left of a name or a cwd", () => {
    const action = toAction(NAME, { session_id: SID, tool_name: "\0", cwd: "\0" }, { host: "\0" });
    expect(action).toMatchObject({ tool_name: "unknown", cwd: null, host: null });
  });
});

describe("repoOfCall for the working directory alone", () => {
  const repoOf = (cwd: string | null) => repoOfCall("WebFetch", {}, cwd);
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-ws-"));
    fs.writeFileSync(path.join(root, "workspace.yaml"), "repos: []\n");
    fs.mkdirSync(path.join(root, "apps", "pcs", "pcs-api", "src", "deep"), { recursive: true });
    fs.mkdirSync(path.join(root, "libs", "rse-cft-lib"), { recursive: true });
    fs.mkdirSync(path.join(root, "platops", "flux"), { recursive: true });
    fs.mkdirSync(path.join(root, "docs"), { recursive: true });
    fs.mkdirSync(path.join(root, "apps", "pcs", "docs"), { recursive: true });
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ["apps/pcs/pcs-api/src/deep", "pcs-api"],
    ["apps/pcs/pcs-api", "pcs-api"],
    ["libs/rse-cft-lib", "rse-cft-lib"],
    ["platops/flux", "flux"]
  ])("should name the clone when the cwd is %s", (sub, expected) => {
    expect(repoOf(path.join(root, sub))).toBe(expected);
  });

  it("should answer from memory when the same directory is asked about again", () => {
    const dir = path.join(root, "apps", "pcs", "pcs-api", "src");
    expect(repoOf(dir)).toBe("pcs-api");
    fs.renameSync(path.join(root, "workspace.yaml"), path.join(root, "workspace.moved"));
    try {
      expect(repoOf(dir)).toBe("pcs-api");
    } finally {
      fs.renameSync(path.join(root, "workspace.moved"), path.join(root, "workspace.yaml"));
    }
  });

  it.each([
    ["the workspace root", ""],
    ["a directory that is no clone", "docs"],
    ["a product's docs", "apps/pcs/docs"],
    ["a product directory above its clones", "apps/pcs"]
  ])("should be null when the cwd is %s", (_label, sub) => {
    expect(repoOf(path.join(root, sub))).toBeNull();
  });

  it.each([
    ["a relative path", "apps/pcs/pcs-api"],
    ["no cwd", null],
    ["a directory outside any workspace", os.tmpdir()]
  ])("should be null when the cwd is %s", (_label, cwd) => {
    expect(repoOf(cwd)).toBeNull();
  });
});

describe("repoOfCall", () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-ws-"));
    fs.writeFileSync(path.join(root, "workspace.yaml"), "repos: []\n");
    fs.mkdirSync(path.join(root, "apps", "pcs", "pcs-api", "src"), { recursive: true });
    fs.mkdirSync(path.join(root, "apps", "pcs", "pcs-frontend"), { recursive: true });
    fs.mkdirSync(path.join(root, "libs", "rse-cft-lib"), { recursive: true });
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ["Read", () => ({ file_path: path.join(root, "apps/pcs/pcs-api/src/Claim.java") }), "pcs-api"],
    ["Edit", () => ({ file_path: "apps/pcs/pcs-frontend/package.json" }), "pcs-frontend"],
    ["NotebookEdit", () => ({ notebook_path: path.join(root, "libs/rse-cft-lib/a.ipynb") }), "rse-cft-lib"],
    ["Grep", () => ({ pattern: "x", path: "apps/pcs/pcs-api" }), "pcs-api"],
    ["Bash", () => ({ command: "git -C apps/pcs/pcs-api status" }), "pcs-api"],
    ["Bash", () => ({ command: "(cd apps/pcs/pcs-frontend && yarn test)" }), "pcs-frontend"],
    ["Bash", () => ({ command: `ls ${path.join(root, "libs/rse-cft-lib")}` }), "rse-cft-lib"]
  ])("should name the clone a %s call works on when the session sits at the workspace root", (tool, input, expected) => {
    expect(repoOfCall(tool, input(), root)).toBe(expected);
  });

  it("should fall back to the working directory when the call names no clone", () => {
    expect(repoOfCall("Bash", { command: "yarn test" }, path.join(root, "apps/pcs/pcs-api"))).toBe("pcs-api");
    expect(repoOfCall("WebFetch", { url: "https://example.com" }, path.join(root, "apps/pcs/pcs-api"))).toBe("pcs-api");
  });

  it("should be null when neither the call nor the working directory is in a clone", () => {
    expect(repoOfCall("Bash", { command: "ls docs" }, root)).toBeNull();
    expect(repoOfCall("Read", { file_path: "/etc/hosts" }, root)).toBeNull();
    expect(repoOfCall("Read", { file_path: "apps/pcs/pcs-api/x" }, null)).toBeNull();
  });

  it.each([
    ["a Bash command naming a clone with ./", () => ({ command: "git -C ./apps/pcs/pcs-api log" }), "Bash", "pcs-api"],
    ["a Glob pattern naming a clone", () => ({ pattern: "apps/pcs/pcs-frontend/**/*.ts" }), "Glob", "pcs-frontend"],
    ["a command whose only clone is the second path", () => ({ command: "diff /tmp/a apps/pcs/pcs-api/b" }), "Bash", "pcs-api"]
  ])("should name the clone when the call is %s", (_label, input, tool, expected) => {
    expect(repoOfCall(tool, input(), root)).toBe(expected);
  });

  it("should be null when a file tool names a file outside every clone, though the session sits in one", () => {
    expect(repoOfCall("Edit", { file_path: path.join(root, "docs", "x.md") }, path.join(root, "apps/pcs/pcs-api"))).toBeNull();
  });

  it("should place an absolute path against the workspace root when the root itself sits under a directory called apps", () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-outer-"));
    const ws = path.join(outer, "apps", "ws");
    fs.mkdirSync(path.join(ws, "apps", "pcs", "pcs-api"), { recursive: true });
    fs.writeFileSync(path.join(ws, "workspace.yaml"), "repos: []\n");
    try {
      expect(repoOfCall("Bash", { command: `git -C ${path.join(ws, "apps/pcs/pcs-api")} status` }, ws)).toBe("pcs-api");
      expect(repoOfCall("Read", { file_path: path.join(ws, "apps", "pcs", "pcs-api", "a.java") }, ws)).toBe("pcs-api");
    } finally {
      fs.rmSync(outer, { recursive: true, force: true });
    }
  });

  it("should ignore the paths a call names when the session is in no cft-workspace", () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-monorepo-"));
    fs.mkdirSync(path.join(other, "apps", "web", "src"), { recursive: true });
    try {
      expect(repoOfCall("Grep", { pattern: "x", path: "apps/web/src" }, other)).toBeNull();
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it.each([
    ["a glob in a command", "Bash", { command: "ls apps/pcs/pcs-*/build.gradle" }],
    ["a brace list in a command", "Bash", { command: "ls apps/pcs/pcs-{api,frontend}" }],
    ["a brace list in a Glob pattern", "Glob", { pattern: "apps/pcs/pcs-{api,frontend}/**" }],
    ["a clone that does not exist", "Read", { file_path: "apps/pcs/pcs-nothing/a" }]
  ])("should name no clone when the call names %s", (_label, tool, input) => {
    expect(repoOfCall(tool, input, root)).toBeNull();
  });

  it("should name the clone an absolute path is in when the session sits outside any workspace", () => {
    expect(repoOfCall("Read", { file_path: path.join(root, "apps", "pcs", "pcs-api", "src", "a.java") }, os.tmpdir())).toBe("pcs-api");
  });

  it("should name the main checkout's clone when a session in a worktree without clones reads into it", () => {
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-worktree-"));
    fs.writeFileSync(path.join(worktree, "workspace.yaml"), "repos: []\n");
    try {
      expect(repoOfCall("Edit", { file_path: path.join(root, "libs", "rse-cft-lib", "a.java") }, worktree)).toBe("rse-cft-lib");
      expect(repoOfCall("Read", { file_path: "libs/rse-cft-lib/a.java" }, worktree)).toBeNull();
    } finally {
      fs.rmSync(worktree, { recursive: true, force: true });
    }
  });

  it("should name the clone a command reads its input from", () => {
    expect(repoOfCall("Bash", { command: "psql < apps/pcs/pcs-api/seed.sql" }, root)).toBe("pcs-api");
  });

  it.each([
    ["a cd earlier in the command", () => `cd ${root} && git -C apps/pcs/pcs-frontend log`],
    ["git -C given a bare clone name from its product directory", () => "git -C ../pcs-frontend status"]
  ])("should follow %s when a session in another clone runs it", (_label, command) => {
    expect(repoOfCall("Bash", { command: command() }, path.join(root, "apps", "pcs", "pcs-api"))).toBe("pcs-frontend");
  });

  it("should not take a clone named only inside a quoted message", () => {
    expect(repoOfCall("Bash", { command: `git -C apps/pcs/pcs-api commit -m "same as libs/rse-cft-lib"` }, root)).toBe("pcs-api");
    expect(repoOfCall("Bash", { command: `gh pr create --body "see libs/rse-cft-lib/README"` }, root)).toBeNull();
  });

  it("should name no clone for a session deep in a monorepo that is no cft-workspace", () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-monorepo-"));
    fs.mkdirSync(path.join(other, "apps", "web", "src"), { recursive: true });
    try {
      expect(repoOfCall("Bash", { command: "yarn test" }, path.join(other, "apps", "web", "src"))).toBeNull();
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it.each([
    ["a sibling named with ../", "Bash", () => ({ command: "git -C ../pcs-frontend status" }), "pcs-frontend"],
    ["a redirection", "Bash", () => ({ command: `echo x > ${path.join(root, "apps", "pcs", "pcs-frontend", "a")}` }), "pcs-frontend"],
    ["a Glob pattern under its path", "Glob", () => ({ path: "../../../apps/pcs", pattern: "pcs-frontend/**/*.ts" }), "pcs-frontend"],
    ["a MultiEdit", "MultiEdit", () => ({ file_path: "../pcs-frontend/a.ts" }), "pcs-frontend"]
  ])("should name the clone when a session in another clone makes %s", (_label, tool, input, expected) => {
    expect(repoOfCall(tool, input(), path.join(root, "apps", "pcs", "pcs-api"))).toBe(expected);
  });
});
