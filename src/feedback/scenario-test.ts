import type { Environment } from "../auth/settings.ts";
import { templateNames } from "./scenario-recipe.ts";
import { type RunInput, type RunOutcome, runScenario } from "./scenario-runner-client.ts";
import type { ScenarioRecipe } from "./schemas.ts";
import { feedbackSignInOrigins } from "./settings.ts";
import { effectiveSignInOrigins } from "./sign-in-origins.ts";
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
  /** The project's own sign-in services, besides the hub-wide ones. */
  signInOrigins: readonly string[];
  secrets: Readonly<Record<string, string>>;
}

export interface TestDependencies {
  env: Environment;
  publicAddresses: Resolve;
  run: (input: RunInput, onProgress: (step: { index: number; label: string }) => void) => Promise<RunOutcome>;
  now: () => number;
}

const defaults = (): TestDependencies => ({ env: process.env, publicAddresses: (hostname) => publicAddresses(hostname), run: runScenario, now: Date.now });

/** The sign-in services a recipe may name, by host, with its port if it has one: `{{signIn:<host[:port]>}}` is that service's origin. The hub-wide ones and the project's own. */
export function signInOrigins(env: Environment, projectOrigins: readonly string[] = []): Record<string, string> {
  return Object.fromEntries(effectiveSignInOrigins(projectOrigins, feedbackSignInOrigins(env)).map((origin) => [new URL(origin).host, origin]));
}

/** Only the secrets the recipe names, so the runner is never sent one it will not use. */
function usedSecrets(recipe: ScenarioRecipe, secrets: Readonly<Record<string, string>>): Record<string, string> {
  const named = new Set(templateNames(recipe).flatMap(({ name }) => (name.startsWith("secret:") ? [name.slice("secret:".length)] : [])));
  return Object.fromEntries(Object.entries(secrets).filter(([name]) => named.has(name)));
}

/** Only the sign-in services the recipe names with `{{signIn:<host[:port]>}}`, so the runner is never sent, or held to, one it will not use. */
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

/**
 * Runs the recipe on the runner after holding its target and sign-in services to the rules a link's address is, and
 * answers how it ended: a refusal is a failed run that got no further than its first step.
 */
export async function runRecipe(
  scenario: TestableScenario,
  onProgress: (step: { index: number; label: string }) => void,
  overrides: Partial<TestDependencies> = {}
): Promise<RunOutcome> {
  const deps = { ...defaults(), ...overrides };
  const signIn = usedSignIn(scenario.recipe, signInOrigins(deps.env, scenario.signInOrigins));
  const refusals = await Promise.all([scenario.target, ...Object.values(signIn)].map((origin) => refusalFor(origin, deps)));
  const refusal = refusals.find((reason) => reason !== undefined);
  if (refusal !== undefined) {
    return { status: "failed", index: null, error: refusal };
  }
  return await deps.run({ recipe: scenario.recipe, target: scenario.target, signIn, secrets: usedSecrets(scenario.recipe, scenario.secrets) }, onProgress);
}

export async function testScenario(scenario: TestableScenario, overrides: Partial<TestDependencies> = {}): Promise<ScenarioTestResult> {
  const now = overrides.now ?? Date.now;
  const stepCount = scenario.recipe.steps.length;
  const began = now();
  let started = 0;
  const outcome = await runRecipe(
    scenario,
    ({ index }) => {
      started = index;
    },
    overrides
  );
  const result = (status: "passed" | "failed", stepsCompleted: number, error: string | null, startPath: string | null): ScenarioTestResult => ({
    status,
    stepsCompleted,
    stepCount,
    durationMs: now() - began,
    error,
    startPath
  });
  return outcome.status === "done" ? result("passed", stepCount, null, outcome.startPath) : result("failed", outcome.index ?? started, outcome.error, null);
}
