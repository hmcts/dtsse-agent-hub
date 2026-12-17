import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import { unstorable } from "../assistant/deck.ts";
import { contentBytes, ENTRY_KEY_PATTERN, MAX_ENTRY_KEY } from "../transcripts/limits.ts";
import {
  MAX_BATCH_ACTIONS,
  MAX_CWD,
  MAX_HOST,
  MAX_INPUT_BYTES,
  MAX_REPO,
  MAX_SUMMARY,
  MAX_TOOL_NAME,
  MAX_YEAR,
  MIN_YEAR,
  SESSION_ID_PATTERN
} from "./limits.ts";

/** The body of `POST /api/agent/actions` and the `Action` type of `docs/agent-api.md`. */

const UNSTORABLE = "must not contain a NUL character or half of a surrogate pair";

const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !unstorable(value), { message: UNSTORABLE });

/** Whether a string or an object key anywhere in `value` is text a jsonb cannot hold. Iterative: a body may nest as deep as its 256 KiB allow. */
function holdsUnstorable(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === "string" && unstorable(next)) {
      return true;
    }
    if (Array.isArray(next)) {
      for (const item of next) {
        pending.push(item);
      }
    } else if (next !== null && typeof next === "object") {
      for (const [key, item] of Object.entries(next)) {
        if (unstorable(key)) {
          return true;
        }
        pending.push(item);
      }
    }
  }
  return false;
}

/** Whether `value` is within `MAX_INPUT_BYTES` as JSON; a value too deep for `JSON.stringify` is too large. */
function fitsInput(value: unknown): boolean {
  try {
    return contentBytes(value) <= MAX_INPUT_BYTES;
  } catch {
    return false;
  }
}

/**
 * An action may carry its input as `input_json`, the same JSON as a string, in place of `input`. Front Door's WAF
 * reads every key of a JSON body and cannot be told to skip key names, and a tool's input can have prose for keys
 * (AskUserQuestion's `answers` is keyed by each question), which it refuses as SQL; inside a string they are a value
 * the hub's exclusions cover. It is parsed here into `input`, so every check below applies to both forms.
 */
function inputFromJson(raw: unknown, ctx: z.RefinementCtx): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw) || !("input_json" in raw)) {
    return raw;
  }
  const { input_json: json, ...rest } = raw as Record<string, unknown>;
  if ("input" in rest) {
    ctx.addIssue({ code: "custom", path: ["input_json"], message: "cannot be sent with input" });
    return z.NEVER;
  }
  if (typeof json !== "string") {
    ctx.addIssue({ code: "custom", path: ["input_json"], message: "must be a string of JSON" });
    return z.NEVER;
  }
  if (Buffer.byteLength(json, "utf8") > MAX_INPUT_BYTES) {
    ctx.addIssue({ code: "custom", path: ["input_json"], message: `is larger than ${MAX_INPUT_BYTES} bytes; truncate it` });
    return z.NEVER;
  }
  try {
    return { ...rest, input: JSON.parse(json) };
  } catch {
    ctx.addIssue({ code: "custom", path: ["input_json"], message: "is not JSON" });
    return z.NEVER;
  }
}

const actionFields = z.object({
  session_id: z.string().regex(SESSION_ID_PATTERN, "must be 1-128 letters, digits, '_' and '-'"),
  tool_use_id: z.string().min(1).max(MAX_ENTRY_KEY).regex(ENTRY_KEY_PATTERN, "must be letters, digits, ':', '_' and '-'"),
  tool_name: text(MAX_TOOL_NAME).min(1),
  summary: text(MAX_SUMMARY),
  // Sized before it is validated as JSON: `z.json()` recurses, and a body is allowed to nest far deeper than 4 KiB of it can.
  input: z
    .unknown()
    .refine(fitsInput, { message: `is larger than ${MAX_INPUT_BYTES} bytes as JSON; truncate it` })
    .pipe(z.json())
    .refine((value) => !holdsUnstorable(value), { message: "has text the hub cannot store: a NUL character, or half of a surrogate pair" }),
  is_error: z.boolean(),
  cwd: text(MAX_CWD).nullable(),
  repo: text(MAX_REPO).nullable(),
  host: text(MAX_HOST).nullable(),
  occurred_at: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .refine((value) => value.getUTCFullYear() >= MIN_YEAR && value.getUTCFullYear() <= MAX_YEAR, { message: `must be in the years ${MIN_YEAR} to ${MAX_YEAR}` })
});

const action = z.preprocess(inputFromJson, actionFields);

export const actionsBody = z.object({
  actions: boundedArray(action, MAX_BATCH_ACTIONS, { min: 1, message: `at most ${MAX_BATCH_ACTIONS} actions per request` })
});

export type NewAction = z.output<typeof action>;
