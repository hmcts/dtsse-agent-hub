import type { Environment } from "../auth/settings.ts";
import { templateNames } from "./scenario-recipe.ts";
import { type RunInput, type RunOutcome, runScenario } from "./scenario-runner-client.ts";
import type { ScenarioRecipe } from "./schemas.ts";
import { feedbackSignInOrigins } from "./settings.ts";
import { checkTargetUrl, publicAddresses, type Resolve } from "./targets.ts";

/**
 * Trying a scenario's recipe on the runner without keeping what it signs in: what the team sees on the Scenarios page
 * is whether the recipe still works against the prototype, and how far it got.
 */

export interface ScenarioTestResult {
  status: "passed" | "failed";
  stepsCompleted: number;
  stepCount: number;
  durationMs: number;
  error: string | null;
  startPath: string | null;
}

export interface TestableScenario {
  recipe: ScenarioRecipe;
  /** The link's origin, which `{{target}}` is. */
  target: string;
  secrets: Readonly<Record<string, string>>;
}

export interface TestDependencies {
  env: Environment;
  publicAddresses: Resolve;
  run: (input: RunInput, onProgress: (step: { index: number; label: string }) => void) => Promise<RunOutcome>;
  now: () => number;
}

const defaults = (): TestDependencies => ({ env: process.env, publicAddresses: (hostname) => publicAddresses(hostname), run: runScenario, now: Date.now });

/** The sign-in services a recipe may name, by host name: `{{signIn:<host name>}}` is that service's origin. */
export function signInOrigins(env: Environment): Record<string, string> {
  return Object.fromEntries(feedbackSignInOrigins(env).map((origin) => [new URL(origin).hostname, origin]));
}

/** Only the secrets the recipe names, so the runner is never sent one it will not use. */
function usedSecrets(recipe: ScenarioRecipe, secrets: Readonly<Record<string, string>>): Record<string, string> {
  const named = new Set(templateNames(recipe).flatMap(({ name }) => (name.startsWith("secret:") ? [name.slice("secret:".length)] : [])));
  return Object.fromEntries(Object.entries(secrets).filter(([name]) => named.has(name)));
}

/** Only the sign-in services the recipe names with `{{signIn:<host name>}}`, so the runner is never sent, or held to, one it will not use. */
function usedSignIn(recipe: ScenarioRecipe, signIn: Readonly<Record<string, string>>): Record<string, string> {
  const named = new Set(templateNames(recipe).flatMap(({ name }) => (name.startsWith("signIn:") ? [name.slice("signIn:".length)] : [])));
  return Object.fromEntries(Object.entries(signIn).filter(([name]) => named.has(name)));
}

/** Why the runner may not be sent to `origin`, held to the rules a link's address is, or `undefined` when it may. */
async function refusalFor(origin: string, deps: TestDependencies): Promise<string | undefined> {
  const checked = checkTargetUrl(origin, deps.env);
  if (!checked.ok) {
    return `${origin} ${checked.reason}`;
  }
  return (await deps.publicAddresses(checked.hostname)).length === 0 ? `${origin} has no address the hub may connect to` : undefined;
}

export async function testScenario(scenario: TestableScenario, overrides: Partial<TestDependencies> = {}): Promise<ScenarioTestResult> {
  const deps = { ...defaults(), ...overrides };
  const stepCount = scenario.recipe.steps.length;
  const began = deps.now();
  const result = (status: "passed" | "failed", stepsCompleted: number, error: string | null, startPath: string | null): ScenarioTestResult => ({
    status,
    stepsCompleted,
    stepCount,
    durationMs: deps.now() - began,
    error,
    startPath
  });

  const signIn = usedSignIn(scenario.recipe, signInOrigins(deps.env));
  const refusals = await Promise.all([scenario.target, ...Object.values(signIn)].map((origin) => refusalFor(origin, deps)));
  const refusal = refusals.find((reason) => reason !== undefined);
  if (refusal !== undefined) {
    return result("failed", 0, refusal, null);
  }

  let started = 0;
  const outcome = await deps.run(
    { recipe: scenario.recipe, target: scenario.target, signIn, secrets: usedSecrets(scenario.recipe, scenario.secrets) },
    ({ index }) => {
      started = index;
    }
  );
  return outcome.status === "done" ? result("passed", stepCount, null, outcome.startPath) : result("failed", outcome.index ?? started, outcome.error, null);
}
