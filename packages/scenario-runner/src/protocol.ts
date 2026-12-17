import { z } from "zod";

/**
 * What the hub sends the runner, and what the runner streams back. The recipe schema restates the hub's
 * (`src/feedback/schemas.ts`) without its limits and template checks: the hub has already enforced those, and the
 * runner is a separate build that must not reach into the Next app. The shapes are kept identical so a recipe the hub
 * accepts is one the runner parses.
 */

const selector = z.string().min(1);
const templated = z.string();

const browserAction = z.union([
  z.strictObject({ goto: templated.min(1) }),
  z.strictObject({ fill: selector, value: templated }),
  z.strictObject({ check: selector }),
  z.strictObject({ select: selector, value: templated }),
  z.strictObject({ click: selector }),
  z.strictObject({ waitFor: selector }),
  z.strictObject({ expect: selector, text: templated.optional() })
]);

const httpStep = z.strictObject({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: templated.min(1),
  headers: z.record(z.string(), templated).optional(),
  json: z.unknown().optional(),
  form: z.record(z.string(), templated).optional()
});

const capture = z.strictObject({
  url: z.string().optional(),
  text: z.strictObject({ selector, regex: z.string().optional() }).optional(),
  json: z.string().optional()
});

const step = z.strictObject({
  label: z.string().min(1),
  http: httpStep.optional(),
  browser: z.array(browserAction).min(1).optional(),
  capture: z.record(z.string(), capture).optional()
});

export const recipeSchema = z.strictObject({
  vars: z.record(z.string(), templated).optional(),
  steps: z.array(step).min(1),
  start: z.string().startsWith("/")
});

export const MAX_RUN_MS = 120_000;
export const DEFAULT_RUN_MS = 90_000;

export const runRequestSchema = z.strictObject({
  recipe: recipeSchema,
  target: z.string().min(1),
  signIn: z.record(z.string(), z.string()).default({}),
  secrets: z.record(z.string(), z.string()).default({}),
  timeoutMs: z.number().int().min(1_000).max(MAX_RUN_MS).optional()
});

export type Recipe = z.output<typeof recipeSchema>;
export type RecipeStep = Recipe["steps"][number];
export type BrowserAction = z.output<typeof browserAction>;
export type HttpStep = z.output<typeof httpStep>;
export type Capture = z.output<typeof capture>;
export type RunRequest = z.output<typeof runRequestSchema>;

export interface RunnerCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
}

export type RunEvent =
  | { type: "step"; index: number; label: string }
  | { type: "done"; startPath: string; cookies: RunnerCookie[]; signInCookies: Record<string, RunnerCookie[]> }
  | { type: "failed"; index: number | null; error: string };

/** One event as a line of the NDJSON response. */
export function encodeEvent(event: RunEvent): string {
  return `${JSON.stringify(event)}\n`;
}

/** One recipe step and one browser action, for the visual regression runner, which plays the same steps. */
export const recipeStepSchema = step;
export const browserActionSchema = browserAction;
