// The tmux wrapper: the argv each call builds, and the real `execFile` path against a fake tmux given by path.
//
// The workspace suite tested none of this — `assistant.test.mjs` only ever used a fake tmux — so these are new,
// and the fake tmux below is the one the supervisor's own tests drive through `createAssistantSupervisor`.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canRunProgram, claudeCommand, commandProgram, createTmux, PROMPT_FILE, TMUX_BINARY, type TmuxExec, type TmuxResult, tmuxName } from "./tmux.ts";

let binDir: string;

// A `tmux` that prints its arguments and exits 7 for any call naming the session "fail".
beforeAll(() => {
  binDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-tmux-"));
  fs.writeFileSync(
    path.join(binDir, "tmux"),
    [
      "#!/bin/sh",
      'echo "$@"',
      'for a in "$@"; do',
      '  if [ "$a" = "fail" ]; then',
      '    echo "no server running" >&2',
      "    exit 7",
      "  fi",
      "done",
      "exit 0",
      ""
    ].join("\n"),
    { mode: 0o755 }
  );
});

afterAll(() => {
  fs.rmSync(binDir, { recursive: true, force: true });
});

function recorder(result: Partial<TmuxResult> = {}): { args: string[][]; inputs: (string | undefined)[]; exec: TmuxExec } {
  const args: string[][] = [];
  const inputs: (string | undefined)[] = [];
  const exec: TmuxExec = async (a, opts) => {
    args.push(a);
    inputs.push(opts.input);
    return { code: 0, stdout: "", stderr: "", ...result };
  };
  return { args, inputs, exec };
}

describe("tmuxName", () => {
  it("should name the session after the first 8 hex digits of the conversation when given its id", () => {
    // Act & Assert
    expect(tmuxName("0F8A6A1E-1234-4000-8000-000000000001")).toBe("c-0f8a6a1e");
    expect(tmuxName("0f8a6a1e-1234-4000-8000-000000000001")).toBe("c-0f8a6a1e");
  });
});

describe("PROMPT_FILE", () => {
  // tmux starts the pane in the workspace, so a path relative to this package would be looked for there and the
  // session would start with no system prompt at all.
  it("should be the prompt shipped beside the pod runtime when resolved from this module", () => {
    // Act & Assert
    expect(PROMPT_FILE).toBe(fileURLToPath(new URL("../../virtual-agent/assistant-prompt.md", import.meta.url)));
    expect(path.isAbsolute(PROMPT_FILE)).toBe(true);
    expect(fs.existsSync(PROMPT_FILE)).toBe(true);
  });
});

// What `/bin/sh -c` — the shell tmux hands a command line to — would pass as arguments.
function shellWords(command: string): string[] {
  const result = spawnSync("/bin/sh", ["-c", `for a in ${command}; do printf '%s\\n' "$a"; done`], { encoding: "utf8", timeout: 20000 });
  return result.stdout.split("\n").filter(Boolean);
}

describe("claudeCommand", () => {
  it("should load each of the pod's bundled plugin copies with a quoted --plugin-dir, before the model", () => {
    expect(claudeCommand("sess-1", false, "opus", ["/workspace/.agent-hub-plugins/welsh-abc"])).toBe(
      `hai --dangerously-skip-permissions --session-id sess-1 --append-system-prompt-file '${PROMPT_FILE}' --plugin-dir '/workspace/.agent-hub-plugins/welsh-abc' --model 'opus'`
    );
  });

  it("should append the prompt file and choose --resume or --session-id when told whether to resume", () => {
    // Act & Assert
    expect(claudeCommand("sess-1", false)).toBe(`hai --dangerously-skip-permissions --session-id sess-1 --append-system-prompt-file '${PROMPT_FILE}'`);
    expect(claudeCommand("sess-1", true)).toBe(`hai --dangerously-skip-permissions --resume sess-1 --append-system-prompt-file '${PROMPT_FILE}'`);
  });

  // The path is wherever npm installed the package, so it is no longer a name that cannot hold a space. A split
  // one leaves hai reading a prompt file that is not there, or starting with none at all.
  it("should keep the prompt file one argument when the package was installed under a path with a space", () => {
    // Arrange: the same command with a spaced path in the quotes this builds.
    const spaced = "/opt/node modules/@hmcts-cft/agent-hub/virtual-agent/assistant-prompt.md";
    const command = claudeCommand("sess-1", false).replace(PROMPT_FILE, spaced);

    // Act & Assert
    expect(shellWords(command)).toEqual(["hai", "--dangerously-skip-permissions", "--session-id", "sess-1", "--append-system-prompt-file", spaced]);
    expect(shellWords(claudeCommand("sess-1", false)).at(-1)).toBe(PROMPT_FILE);
  });

  // Quoted, so whatever the hub sends is one argument and nothing in it is read as a glob.
  it("should pass the model as one literal argument when the session is started on one", () => {
    // Act
    const words = shellWords(claudeCommand("sess-1", true, "sonnet"));

    // Assert
    expect(words.slice(-2)).toEqual(["--model", "sonnet"]);
    expect(words).toContain(PROMPT_FILE);
  });

  it("should leave --model off when no model is given, so the session runs on hai's default", () => {
    // Act & Assert
    expect(claudeCommand("sess-1", false, null)).toBe(claudeCommand("sess-1", false));
    expect(claudeCommand("sess-1", false)).not.toContain("--model");
  });
});

describe("commandProgram", () => {
  it("should be the first word when given a command of either shape the launcher has had", () => {
    // Act & Assert
    expect(commandProgram(claudeCommand("sess-1", false))).toBe("hai");
    expect(commandProgram(".claude/run.sh --session-id sess-1")).toBe(".claude/run.sh");
    expect(commandProgram("  hai  --resume sess-1 ")).toBe("hai");
    expect(commandProgram("")).toBe("");
  });
});

/** The name of something runnable in `dir`, to stand in for a launcher installed there, or undefined. */
function anExecutableIn(dir: string): string | undefined {
  try {
    return fs.readdirSync(dir).find((name) => {
      try {
        fs.accessSync(path.join(dir, name), fs.constants.X_OK);
        return fs.statSync(path.join(dir, name)).isFile();
      } catch {
        return false;
      }
    });
  } catch {
    return undefined;
  }
}

// The real check, against files on disk, with the pane's working directory and PATH given explicitly rather than
// inherited: a bare name is looked up on PATH and a path is resolved against that directory.
describe("canRunProgram", () => {
  let paneDir: string;
  let launcherBin: string;

  beforeAll(() => {
    paneDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-pane-"));
    launcherBin = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-launcher-"));
    fs.writeFileSync(path.join(launcherBin, "faux-launcher"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    fs.writeFileSync(path.join(paneDir, "launcher.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    fs.writeFileSync(path.join(paneDir, "not-executable.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o644 });
    fs.mkdirSync(path.join(paneDir, "a-directory"));
  });

  afterAll(() => {
    fs.rmSync(paneDir, { recursive: true, force: true });
    fs.rmSync(launcherBin, { recursive: true, force: true });
  });

  it("should be true for a bare name when it is on PATH, and false when it is not", () => {
    // Act & Assert
    expect(canRunProgram("faux-launcher", { cwd: paneDir, env: { PATH: `${launcherBin}:/usr/bin:/bin` } })).toBe(true);
    expect(canRunProgram("faux-launcher", { cwd: paneDir, env: { PATH: "/usr/bin:/bin" } })).toBe(false);
  });

  it("should be true for a relative path when it resolves in the pane's working directory, and false when it does not", () => {
    // Act & Assert
    expect(canRunProgram("./launcher.sh", { cwd: paneDir, env: {} })).toBe(true);
    expect(canRunProgram("./nothing-here.sh", { cwd: paneDir, env: {} })).toBe(false);
  });

  it("should be false for a relative path that resolves against another directory", () => {
    // Act & Assert: the same program, asked of a directory it is not in.
    expect(canRunProgram("./launcher.sh", { cwd: launcherBin, env: {} })).toBe(false);
  });

  // A shell's `command -v` disagrees with itself here: bash says no, dash says yes for any path it can spell.
  it("should be false for a file that exists but is not executable", () => {
    // Act & Assert
    expect(fs.existsSync(path.join(paneDir, "not-executable.sh"))).toBe(true);
    expect(canRunProgram("./not-executable.sh", { cwd: paneDir, env: {} })).toBe(false);
  });

  it("should be false for a directory, which carries the execute bit but cannot be run", () => {
    // Act & Assert
    expect(canRunProgram("./a-directory", { cwd: paneDir, env: {} })).toBe(false);
    expect(canRunProgram("a-directory", { cwd: paneDir, env: { PATH: paneDir } })).toBe(false);
  });

  it("should be false for an empty program when the command line is empty", () => {
    // Act & Assert
    expect(canRunProgram("", { cwd: paneDir, env: { PATH: launcherBin } })).toBe(false);
  });

  it("should treat an empty PATH entry as the pane's working directory, as a shell does", () => {
    // Act & Assert
    expect(canRunProgram("launcher.sh", { cwd: paneDir, env: { PATH: "/usr/bin:" } })).toBe(true);
  });

  // Not the same as an empty entry in a PATH that was given: a caller passing a curated environment with no PATH
  // would otherwise have every bare launcher looked for in the checkout root, and so refused.
  it("should look in the system default rather than the working directory when the environment names no PATH", () => {
    // Act & Assert
    expect(canRunProgram("launcher.sh", { cwd: paneDir, env: {} })).toBe(false);
    expect(canRunProgram("sh", { cwd: paneDir, env: {} })).toBe(true);
  });

  // `npm install -g` on a default prefix puts a launcher in /usr/local/bin, so a fallback missing that directory
  // would refuse one the pane's shell would have found. Skipped where the directory holds nothing to look for.
  const inLocalBin = anExecutableIn("/usr/local/bin");
  it.skipIf(inLocalBin === undefined)("should search /usr/local/bin when the environment names no PATH", () => {
    // Act & Assert
    expect(canRunProgram(inLocalBin as string, { cwd: paneDir, env: {} })).toBe(true);
  });
});

describe("createTmux", () => {
  it("should default to the absolute path the pod image installs tmux at", () => {
    expect(TMUX_BINARY).toBe("/usr/bin/tmux");
  });

  it("should pass the name, size, working directory and environment when it starts a session", async () => {
    // Arrange
    const { args, exec } = recorder();

    // Act
    await createTmux({ exec }).start({ name: "c-0f8a6a1e", cwd: "/w", vars: { AGENT_HUB_CONVERSATION_ID: "c1" }, command: "hai" });

    // Assert
    expect(args).toEqual([["new-session", "-d", "-s", "c-0f8a6a1e", "-x", "220", "-y", "50", "-c", "/w", "-e", "AGENT_HUB_CONVERSATION_ID=c1", "hai"]]);
  });

  it("should throw with the exit code and stderr when new-session fails", async () => {
    // Arrange
    const { exec } = recorder({ code: 3, stderr: "  no space left\n" });

    // Act & Assert
    await expect(createTmux({ exec }).start({ name: "c-1", cwd: "/w", command: "x" })).rejects.toThrow("tmux new-session exited 3: no space left");
  });

  it("should throw the exit code alone when new-session fails silently", async () => {
    // Arrange
    const { exec } = recorder({ code: 1 });

    // Act & Assert
    await expect(createTmux({ exec }).start({ name: "c-1", cwd: "/w", command: "x" })).rejects.toThrow("tmux new-session exited 1");
  });

  it("should send the keys to the named session and kill it by name when asked", async () => {
    // Arrange
    const { args, exec } = recorder();
    const tmux = createTmux({ exec });

    // Act
    await tmux.sendKeys("c-1", "/exit", "Enter");
    await tmux.kill("c-1");

    // Assert
    expect(args).toEqual([
      ["send-keys", "-t", "c-1", "/exit", "Enter"],
      ["kill-session", "-t", "c-1"]
    ]);
  });

  it("should paste a multi-line prompt as one bracketed paste with its line breaks kept, then press Enter, when asked to type it", async () => {
    // Arrange
    const { args, inputs, exec } = recorder();

    // Act
    await createTmux({ exec, sleep: async () => {} }).paste("c-1", "line one\nline two");

    // Assert
    expect(inputs).toEqual(["line one\nline two", undefined, undefined]);
    expect(args).toEqual([
      ["load-buffer", "-b", "ah-c-1", "-"],
      ["paste-buffer", "-p", "-r", "-d", "-b", "ah-c-1", "-t", "c-1"],
      ["send-keys", "-t", "c-1", "Enter"]
    ]);
  });

  it("should keep a prompt over tmux's 16 KiB command limit out of argv when pasting it", async () => {
    // Arrange
    const { args, inputs, exec } = recorder();
    const text = "\u201cquote\u201d \u2013 \u{1F600}\n".repeat(2000);

    // Act
    await createTmux({ exec, sleep: async () => {} }).paste("c-1", text);

    // Assert
    expect(inputs[0]).toBe(text);
    expect(args.flat().every((a) => a.length < 100)).toBe(true);
  });

  it("should deliver a multi-byte prompt over 16 KiB to the real tmux's stdin intact when pasting it", async () => {
    // Arrange
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-hub-tmux-stdin-"));
    const captured = path.join(dir, "stdin.txt");
    fs.writeFileSync(path.join(dir, "tmux"), `#!/bin/sh\nif [ "$1" = "load-buffer" ]; then cat > '${captured}'; fi\nexit 0\n`, { mode: 0o755 });
    const text = "\u201cquote\u201d \u2013 \u{1F600}\n".repeat(2000);

    try {
      // Act
      await createTmux({ binary: path.join(dir, "tmux"), sleep: async () => {} }).paste("c-1", text);

      // Assert
      const written = fs.readFileSync(captured);
      expect(written.length).toBeGreaterThan(16384);
      expect(written.toString("utf8")).toBe(text);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should wait longer before Enter for a bigger paste, up to a cap, when pasting", async () => {
    // Arrange
    const waits: number[] = [];
    const tmux = createTmux({ exec: recorder().exec, sleep: async (ms) => void waits.push(ms) });

    // Act
    await tmux.paste("c-1", "hi");
    await tmux.paste("c-1", "x".repeat(10240));
    await tmux.paste("c-1", "x".repeat(10 * 1024 * 1024));

    // Assert
    expect(waits).toEqual([151, 200, 2000]);
  });

  it("should press Enter only after the wait when pasting", async () => {
    // Arrange
    const events: string[] = [];
    const exec: TmuxExec = async (a) => {
      events.push(a[0] ?? "");
      return { code: 0, stdout: "", stderr: "" };
    };

    // Act
    await createTmux({ exec, sleep: async () => void events.push("sleep") }).paste("c-1", "hi");

    // Assert
    expect(events).toEqual(["load-buffer", "paste-buffer", "sleep", "send-keys"]);
  });

  it("should name the failing tmux step, and press nothing, when the buffer cannot be set or pasted", async () => {
    // Arrange
    const { exec } = recorder({ code: 1, stderr: "no server\n" });

    // Act & Assert
    await expect(createTmux({ exec }).paste("c-1", "hi")).rejects.toThrow("tmux load-buffer exited 1: no server");
  });

  it("should name paste-buffer and press nothing when the buffer is set but cannot be pasted", async () => {
    // Arrange
    const args: string[][] = [];
    const exec: TmuxExec = async (a) => {
      args.push(a);
      return a[0] === "paste-buffer" ? { code: 1, stdout: "", stderr: "can't find pane\n" } : { code: 0, stdout: "", stderr: "" };
    };

    // Act & Assert
    await expect(createTmux({ exec }).paste("c-1", "hi")).rejects.toThrow("tmux paste-buffer exited 1: can't find pane");
    expect(args.map((a) => a[0])).toEqual(["load-buffer", "paste-buffer"]);
  });

  // The supervisor logs a refused `send-keys`, and that log is only honest if this throws: keys are how a session is
  // told to exit or to end a turn, so `send-keys` reporting success for keys that never arrived would have the
  // supervisor say it interrupted a turn that is still running.
  it("should throw with the exit code and stderr when send-keys fails", async () => {
    // Arrange
    const { exec } = recorder({ code: 1, stderr: "  can't find pane: c-1\n" });

    // Act & Assert
    await expect(createTmux({ exec }).sendKeys("c-1", "Escape")).rejects.toThrow("tmux send-keys exited 1: can't find pane: c-1");
  });

  it("should report the exit code and stderr of the real tmux when send-keys fails", async () => {
    // Arrange
    const tmux = createTmux({ binary: path.join(binDir, "tmux") });

    // Act & Assert
    await expect(tmux.sendKeys("fail", "Escape")).rejects.toThrow("tmux send-keys exited 7: no server running");
  });

  it("should list the trimmed session names and say a session exists when tmux answers 0", async () => {
    // Arrange
    const tmux = createTmux({ binary: path.join(binDir, "tmux") });

    // Act
    const names = await tmux.list();

    // Assert: the fake tmux echoes its arguments, one line.
    expect(names).toEqual(["list-sessions -F #{session_name}"]);
    expect(await tmux.has("c-0f8a6a1e")).toBe(true);
  });

  it("should list nothing and say a session is absent when tmux exits non-zero, which is what no server looks like", async () => {
    // Arrange
    const { exec } = recorder({ code: 1, stdout: "c-0f8a6a1e\n" });
    const tmux = createTmux({ exec });

    // Act & Assert
    expect(await tmux.list()).toEqual([]);
    expect(await tmux.has("c-0f8a6a1e")).toBe(false);
  });

  it("should report the exit code and stderr of the real tmux when it fails", async () => {
    // Arrange
    const tmux = createTmux({ binary: path.join(binDir, "tmux") });

    // Act & Assert
    await expect(tmux.start({ name: "fail", cwd: "/w", command: "x" })).rejects.toThrow("tmux new-session exited 7: no server running");
  });

  it("should report a code of 1 when the tmux binary does not exist", async () => {
    // Arrange
    const tmux = createTmux({ binary: path.join(binDir, "empty", "tmux") });

    // Act & Assert
    expect(await tmux.list()).toEqual([]);
    await expect(tmux.start({ name: "c-1", cwd: "/w", command: "x" })).rejects.toThrow("tmux new-session exited 1");
  });
});
