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
      pending.push(...next);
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

const action = z.object({
  session_id: z.string().regex(SESSION_ID_PATTERN, "must be 1-128 letters, digits, '_' and '-'"),
  tool_use_id: z.string().min(1).max(MAX_ENTRY_KEY).regex(ENTRY_KEY_PATTERN, "must be letters, digits, ':', '_' and '-'"),
  tool_name: text(MAX_TOOL_NAME).min(1),
  summary: text(MAX_SUMMARY),
  input: z
    .json()
    .refine((value) => !holdsUnstorable(value), { message: "has text the hub cannot store: a NUL character, or half of a surrogate pair" })
    .refine((value) => contentBytes(value) <= MAX_INPUT_BYTES, { message: `is larger than ${MAX_INPUT_BYTES} bytes as JSON; truncate it` }),
  is_error: z.boolean(),
  cwd: text(MAX_CWD).nullable(),
  repo: text(MAX_REPO).nullable(),
  host: text(MAX_HOST).nullable(),
  occurred_at: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .refine((value) => value.getUTCFullYear() >= MIN_YEAR && value.getUTCFullYear() <= MAX_YEAR, { message: `must be in the years ${MIN_YEAR} to ${MAX_YEAR}` })
});

export const actionsBody = z.object({
  actions: boundedArray(action, MAX_BATCH_ACTIONS, { min: 1, message: `at most ${MAX_BATCH_ACTIONS} actions per request` })
});

export type NewAction = z.output<typeof action>;
