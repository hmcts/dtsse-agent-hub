// `agent-hub feedback scenarios`: in a conversation that was started to write a feedback project's scenarios, read the
// project's scenarios as the import takes them, replace them with a file, and try them on the hub's runner. The hub
// validates a put, and refuses it whole with every problem on a line of its own; a pod acts as its owner, and only for
// a project one of its conversations was started for. See "Feedback scenarios from a pod" in dtsse-agent-hub's
// docs/agent-api.md.
import fs from "node:fs";
import path from "node:path";
import { ApiError } from "../api.ts";
import { CLI } from "../envelope.ts";
import { withRetry } from "../retry.ts";
import { requireVirtualAgent } from "../virtual-agent.ts";
import type { FeedbackScenarioTest } from "../wire.ts";
import { type Cli, type Command, parseFlags, UsageError } from "./command.ts";

const USAGE = `feedback scenarios <put|get|test>:
  ${CLI} feedback scenarios put <projectId> <file.json>   write the file's scenarios into the project's; none are deleted
  ${CLI} feedback scenarios get <projectId>               print the project's scenarios as that file
  ${CLI} feedback scenarios test <projectId> [--scenario <id|title|key> | --all]
                                                          try the scenarios on the hub's runner`;

/** The hub's cap on a body, checked here so a file too big is refused before it is sent. */
const MAX_FILE_BYTES = 256 * 1024;

function projectIdArg(value: string | undefined): string {
  if (value === undefined) {
    throw new UsageError(USAGE);
  }
  return value;
}

/** An error the hub refused with, as the lines the person fixing the file reads; anything else is rethrown. */
function refusal(error: unknown): string | undefined {
  if (error instanceof ApiError && error.status === 400 && typeof error.body?.error === "string") {
    return error.body.error;
  }
  return undefined;
}

function explain(error: unknown, cli: Cli): number | undefined {
  if (error instanceof ApiError && error.status === 403) {
    cli.printError("agent-hub feedback: this conversation was not started to write that project's scenarios");
    return 1;
  }
  if (error instanceof ApiError && error.status === 404) {
    cli.printError("agent-hub feedback: no such project, or it is not one your owner's team has");
    return 1;
  }
  if (error instanceof ApiError && error.status === 409) {
    cli.printError(`agent-hub feedback: ${error.body?.error ?? "the hub refused"}`);
    return 1;
  }
  return undefined;
}

async function put(cli: Cli, argv: string[]): Promise<number> {
  const { rest } = parseFlags(argv, []);
  const [projectId, file, ...extra] = rest;
  if (file === undefined || extra.length > 0) {
    throw new UsageError(USAGE);
  }
  const full = path.resolve(cli.cwd(), file);
  let text: string;
  try {
    text = fs.readFileSync(full, "utf8");
  } catch {
    throw new UsageError(`cannot read ${file}`);
  }
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) {
    throw new UsageError(`${file} is more than ${MAX_FILE_BYTES} bytes; the hub takes no more in one put`);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (e) {
    throw new UsageError(`${file} is not valid JSON (${e instanceof Error ? e.message : "unreadable"})`);
  }
  const { id } = requireVirtualAgent(cli.env);
  try {
    const done = await cli.api().putFeedbackScenarios(id, projectIdArg(projectId), body);
    cli.print(
      `agent-hub: wrote ${done.scenarios} scenario${done.scenarios === 1 ? "" : "s"} in ${done.groups} group${done.groups === 1 ? "" : "s"}; the project's other scenarios were left as they were`
    );
    return 0;
  } catch (e) {
    const lines = refusal(e);
    if (lines !== undefined) {
      cli.printError(
        `agent-hub feedback: the hub refused ${file}; nothing was changed:\n${lines
          .split("\n")
          .map((line) => `  ${line}`)
          .join("\n")}`
      );
      return 1;
    }
    const explained = explain(e, cli);
    if (explained !== undefined) {
      return explained;
    }
    throw e;
  }
}

async function get(cli: Cli, argv: string[]): Promise<number> {
  const { rest } = parseFlags(argv, []);
  const [projectId, ...extra] = rest;
  if (extra.length > 0) {
    throw new UsageError(USAGE);
  }
  const { id } = requireVirtualAgent(cli.env);
  try {
    const { groups } = await cli.api().feedbackScenarios(id, projectIdArg(projectId));
    cli.print(JSON.stringify({ groups }, null, 2));
    return 0;
  } catch (e) {
    const explained = explain(e, cli);
    if (explained !== undefined) {
      return explained;
    }
    throw e;
  }
}

function describeTry(title: string, result: FeedbackScenarioTest): string {
  const seconds = (result.duration_ms / 1000).toFixed(1);
  const steps = `${result.steps_completed} of ${result.step_count} steps, ${seconds}s`;
  const head = `${result.status === "passed" ? "PASS" : "FAIL"}  ${title}  (${result.scenario_id}; ${steps})`;
  return result.error === null ? head : `${head}\n      ${result.error.split("\n").join("\n      ")}`;
}

const BUSY_ATTEMPTS = 3;
const BUSY_BACKOFF_MS = 2000;

/** The hub answered that the runner has no room for another try, which a moment later may. */
function runnerBusy(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && String(error.body?.error ?? "").includes("busy");
}

function failureMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return typeof error.body?.error === "string" ? error.body.error : `the hub answered ${error.status}`;
  }
  return error instanceof Error ? error.message : "the try failed";
}

async function test(cli: Cli, argv: string[]): Promise<number> {
  const { flags, rest } = parseFlags(
    argv.filter((arg) => arg !== "--all"),
    ["scenario"]
  );
  const [projectId, ...extra] = rest;
  if (extra.length > 0) {
    throw new UsageError(USAGE);
  }
  const { id } = requireVirtualAgent(cli.env);
  const api = cli.api();
  try {
    const project = projectIdArg(projectId);
    const { scenarios } = await api.feedbackScenarios(id, project);
    const wanted = flags.scenario;
    const matching = wanted === undefined ? scenarios : scenarios.filter((entry) => entry.id === wanted || entry.title === wanted || entry.jira_key === wanted);
    // A story with no recipe has nothing to run; a hub that predates stories without one never says so.
    const chosen = matching.filter((entry) => entry.has_set_up !== false);
    for (const entry of matching.filter((other) => other.has_set_up === false)) {
      cli.print(`SKIP  ${entry.title}  (${entry.id}; no set-up yet)`);
    }
    if (matching.length === 0) {
      cli.printError(
        wanted === undefined ? "agent-hub feedback: the project has no scenarios to try" : `agent-hub feedback: no scenario of the project is ${wanted}`
      );
      return wanted === undefined ? 1 : 2;
    }
    if (chosen.length === 0) {
      cli.printError("agent-hub feedback: none of those scenarios has a set-up yet, so there is nothing to try");
      return 1;
    }
    let failed = 0;
    for (const entry of chosen) {
      try {
        const result = await withRetry(() => api.testFeedbackScenario(id, project, entry.id), {
          attempts: BUSY_ATTEMPTS,
          baseMs: BUSY_BACKOFF_MS,
          wait: cli.wait,
          retryable: runnerBusy
        });
        cli.print(describeTry(entry.title, result));
        failed += result.status === "passed" ? 0 : 1;
      } catch (e) {
        cli.print(`FAIL  ${entry.title}  (${entry.id})\n      ${failureMessage(e).split("\n").join("\n      ")}`);
        failed += 1;
      }
    }
    cli.print(`agent-hub: ${chosen.length - failed} of ${chosen.length} scenarios passed`);
    return failed === 0 ? 0 : 1;
  } catch (e) {
    const explained = explain(e, cli);
    if (explained !== undefined) {
      return explained;
    }
    throw e;
  }
}

export const feedback: Command = async (cli, argv) => {
  const [area, action, ...rest] = argv;
  if (area !== "scenarios") {
    throw new UsageError(USAGE);
  }
  if (action === "put") {
    return await put(cli, rest);
  }
  if (action === "get") {
    return await get(cli, rest);
  }
  if (action === "test") {
    return await test(cli, rest);
  }
  throw new UsageError(USAGE);
};
