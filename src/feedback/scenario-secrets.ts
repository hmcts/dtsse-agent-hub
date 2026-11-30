import { z } from "zod";
import { open, seal } from "../auth/sealed.ts";

/**
 * The named secrets a project's scenario recipes use as `{{secret:<name>}}`: a sign-in's password, an API key. Kept as
 * one blob on the project, sealed with the session secret under a key of its own, so the database alone never holds
 * one in the clear. The hub shows a team the names and never a value.
 */

export const MAX_SECRETS_PER_PROJECT = 30;
export const MAX_SECRET_VALUE = 2_000;

/** What `{{secret:<name>}}` can name: the recipe's own pattern for a parameterised built-in. */
export const SECRET_NAME = /^[A-Za-z0-9_.-]{1,60}$/;

/** The seal expires, but a project's secrets are kept until the team clears them, so the expiry is set far out. */
const SEAL_SECONDS = 10 * 365 * 24 * 60 * 60;

export const scenarioSecretBody = z.strictObject({
  name: z.string().trim().regex(SECRET_NAME, "must be 1 to 60 letters, digits, dots, hyphens or underscores"),
  value: z.string().min(1, "must not be empty").max(MAX_SECRET_VALUE, `must be at most ${MAX_SECRET_VALUE} characters`)
});

export const scenarioSecretNameBody = z.strictObject({ name: scenarioSecretBody.shape.name });

export type ScenarioSecrets = Readonly<Record<string, string>>;

function keyFor(secret: string): string {
  return `${secret}\u0000agent-hub:scenario-secrets`;
}

export async function sealScenarioSecrets(secrets: ScenarioSecrets, sessionSecret: string): Promise<string> {
  return await seal({ purpose: "scenario-secrets", secrets }, keyFor(sessionSecret), SEAL_SECONDS);
}

/** The secrets in `sealed`: none when there is nothing stored, or it will not open (the session secret was rotated). */
export async function openScenarioSecrets(sealed: string | null, sessionSecret: string): Promise<Record<string, string>> {
  const payload = await open(sealed ?? undefined, keyFor(sessionSecret));
  if (payload?.purpose !== "scenario-secrets" || typeof payload.secrets !== "object" || payload.secrets === null) {
    return {};
  }
  return Object.fromEntries(Object.entries(payload.secrets).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}
