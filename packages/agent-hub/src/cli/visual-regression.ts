// `agent-hub visual-regression setup`: in a conversation its owner started to draft a visual regression verification's
// set-up, read the verification, its current set-up and the draft, and save a file as the set-up's draft, which the
// owner reviews and saves as the next version. The hub validates a put, and refuses it whole with every problem on a
// line of its own; a pod acts as its owner, and only for the
// verification that conversation was started for. See "Visual regression set-ups from a pod" in dtsse-agent-hub's
// docs/agent-api.md.
import fs from "node:fs";
import path from "node:path";
import { ApiError } from "../api.ts";
import { CLI } from "../envelope.ts";
import { requireVirtualAgent } from "../virtual-agent.ts";
import { type Cli, type Command, parseFlags, UsageError } from "./command.ts";

const USAGE = `visual-regression setup <get|put>:
  ${CLI} visual-regression setup get <verificationId>               print the verification, its set-up, your draft and its secrets' names
  ${CLI} visual-regression setup put <verificationId> <file.json>   save the file as the set-up's draft, for the owner to review`;

/** The hub's cap on a request body, checked here so a file too big is refused before it is sent. */
const MAX_FILE_BYTES = 256 * 1024;

function explain(error: unknown, cli: Cli): number | undefined {
  if (!(error instanceof ApiError)) {
    return undefined;
  }
  if (error.status === 403) {
    cli.printError("agent-hub visual-regression: this conversation was not started to draft that verification's set-up");
    return 1;
  }
  if (error.status === 404) {
    cli.printError("agent-hub visual-regression: no such verification, or it is not one your owner has");
    return 1;
  }
  if (error.status === 409) {
    cli.printError(`agent-hub visual-regression: ${typeof error.body?.error === "string" ? error.body.error : "the hub refused"}`);
    return 1;
  }
  return undefined;
}

function readSetup(cli: Cli, file: string): unknown {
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
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UsageError(`${file} is not valid JSON (${e instanceof Error ? e.message : "unreadable"})`);
  }
}

async function put(cli: Cli, argv: string[]): Promise<number> {
  const { rest } = parseFlags(argv, []);
  const [verificationId, file, ...extra] = rest;
  if (verificationId === undefined || file === undefined || extra.length > 0) {
    throw new UsageError(USAGE);
  }
  const body = readSetup(cli, file);
  const { id } = requireVirtualAgent(cli.env);
  try {
    await cli.api().putVerificationSetup(id, verificationId, body);
    cli.print("agent-hub: saved the set-up as a draft; no run uses it until the owner reviews it on the verification's Set-up tab and saves it");
    return 0;
  } catch (e) {
    if (e instanceof ApiError && e.status === 400 && typeof e.body?.error === "string") {
      const lines = e.body.error
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n");
      cli.printError(`agent-hub visual-regression: the hub refused ${file}; nothing was saved:\n${lines}`);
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
  const [verificationId, ...extra] = rest;
  if (verificationId === undefined || extra.length > 0) {
    throw new UsageError(USAGE);
  }
  const { id } = requireVirtualAgent(cli.env);
  try {
    const answer = await cli.api().verificationSetup(id, verificationId);
    cli.print(
      JSON.stringify(
        {
          verification: answer.verification,
          version: answer.setup?.version ?? null,
          secret_names: answer.secret_names,
          vault_secret_names: answer.vault_secret_names ?? [],
          setup: answer.setup?.content ?? null,
          draft: answer.draft?.content ?? null,
          draft_saved_at: answer.draft?.saved_at ?? null
        },
        null,
        2
      )
    );
    return 0;
  } catch (e) {
    const explained = explain(e, cli);
    if (explained !== undefined) {
      return explained;
    }
    throw e;
  }
}

export const visualRegression: Command = async (cli, argv) => {
  const [area, action, ...rest] = argv;
  if (area !== "setup") {
    throw new UsageError(USAGE);
  }
  if (action === "put") {
    return await put(cli, rest);
  }
  if (action === "get") {
    return await get(cli, rest);
  }
  throw new UsageError(USAGE);
};
