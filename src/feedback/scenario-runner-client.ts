import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import { HttpError } from "../agent-api/http.ts";
import type { Environment } from "../auth/settings.ts";
import type { ScenarioRecipe } from "./schemas.ts";

/**
 * The hub's side of the scenario runner (`packages/scenario-runner`): one POST per run, answered as NDJSON, a line for
 * each step as it starts and a last line for how the run ended. The runner is a separate service with its own browser,
 * so nothing here imports it, and the wire shapes below are the ones its `protocol.ts` writes.
 */

/** A little over the runner's own cap on a run, so its timeout is the one a person sees. */
export const RUN_REQUEST_MS = 130_000;

/** Far more than a prototype sets; a longer list is a runner gone wrong. */
const MAX_COOKIES = 200;

export interface ScenarioRunnerSettings {
  url: string;
  token: string;
}

/** `SCENARIO_RUNNER_URL` and `SCENARIO_RUNNER_TOKEN`, or `undefined` when either is missing. */
export function scenarioRunnerSettings(env: Environment = process.env): ScenarioRunnerSettings | undefined {
  const url = env.SCENARIO_RUNNER_URL?.trim();
  const token = env.SCENARIO_RUNNER_TOKEN?.trim();
  return url && token && URL.canParse(url) ? { url, token } : undefined;
}

export interface RunInput {
  recipe: ScenarioRecipe;
  target: string;
  signIn: Record<string, string>;
  secrets: Record<string, string>;
  timeoutMs?: number;
}

const cookie = z.object({
  name: z.string(),
  value: z.string(),
  domain: z.string(),
  path: z.string(),
  expires: z.number(),
  httpOnly: z.boolean(),
  secure: z.boolean(),
  sameSite: z.enum(["Strict", "Lax", "None"])
});

export type RunnerCookie = z.output<typeof cookie>;

const cookies = boundedArray(cookie, MAX_COOKIES);

const runnerEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("step"), index: z.number().int(), label: z.string() }),
  z.object({ type: z.literal("done"), startPath: z.string(), cookies, signInCookies: z.record(z.string(), cookies) }),
  z.object({ type: z.literal("failed"), index: z.number().int().nullable(), error: z.string() })
]);

export type RunOutcome =
  | { status: "done"; startPath: string; cookies: RunnerCookie[]; signInCookies: Record<string, RunnerCookie[]> }
  | { status: "failed"; index: number | null; error: string };

export interface RunnerDependencies {
  fetch: typeof fetch;
  env: Environment;
}

const NOT_CONFIGURED = "the scenario runner is not configured: SCENARIO_RUNNER_URL and SCENARIO_RUNNER_TOKEN must both be set";

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    let newline = pending.indexOf("\n");
    while (newline !== -1) {
      yield pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending.trim() !== "") {
    yield pending;
  }
}

function refusal(status: number): HttpError {
  if (status === 429) {
    return new HttpError(503, "the scenario runner is busy; try again shortly");
  }
  if (status === 401) {
    return new HttpError(502, "the scenario runner refused the hub's token");
  }
  return new HttpError(502, `the scenario runner answered ${status}`);
}

/**
 * Runs `input` on the runner and answers how it ended, calling `onProgress` as each step starts. A run that fails is an
 * outcome, since it is the recipe or the prototype that failed; the runner being unconfigured, unreachable or busy
 * throws, since nothing was tried.
 */
export async function runScenario(
  input: RunInput,
  onProgress: (step: { index: number; label: string }) => void,
  overrides: Partial<RunnerDependencies> = {}
): Promise<RunOutcome> {
  const deps = { fetch, env: process.env, ...overrides };
  const settings = scenarioRunnerSettings(deps.env);
  if (settings === undefined) {
    throw new HttpError(503, NOT_CONFIGURED);
  }
  let response: Response;
  try {
    response = await deps.fetch(new URL("/runs", settings.url), {
      method: "POST",
      headers: { authorization: `Bearer ${settings.token}`, "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(RUN_REQUEST_MS)
    });
  } catch {
    throw new HttpError(502, "the scenario runner could not be reached");
  }
  if (!response.ok || response.body === null) {
    throw refusal(response.status);
  }
  try {
    for await (const line of lines(response.body)) {
      const event = runnerEvent.parse(JSON.parse(line));
      if (event.type === "step") {
        onProgress({ index: event.index, label: event.label });
      } else if (event.type === "done") {
        return { status: "done", startPath: event.startPath, cookies: event.cookies, signInCookies: event.signInCookies };
      } else {
        return { status: "failed", index: event.index, error: event.error };
      }
    }
  } catch {
    throw new HttpError(502, "the scenario runner's answer could not be read");
  }
  throw new HttpError(502, "the scenario runner stopped before the run ended");
}
