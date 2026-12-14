import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import { contentBytes, ENTRY_KEY_PATTERN, MAX_ENTRY_KEY } from "../agent-api/limits.ts";
import { jsonbText } from "../assistant/deck.ts";
import { MAX_BATCH_ACTIONS, MAX_CWD, MAX_HOST, MAX_INPUT_BYTES, MAX_REPO, MAX_SUMMARY, MAX_TOOL_NAME, SESSION_ID_PATTERN } from "./limits.ts";

/** The body of `POST /api/agent/actions` and the `Action` type of `docs/agent-api.md`. */

const storable = (text: string): boolean => jsonbText(text) !== undefined;
const UNSTORABLE = "must not contain a NUL character or half of a surrogate pair";

const text = (max: number) => z.string().max(max).refine(storable, { message: UNSTORABLE });

const action = z.object({
  session_id: z.string().regex(SESSION_ID_PATTERN, "must be 1-128 letters, digits, '_' and '-'"),
  tool_use_id: z.string().min(1).max(MAX_ENTRY_KEY).regex(ENTRY_KEY_PATTERN, "must be letters, digits, ':', '_' and '-'"),
  tool_name: text(MAX_TOOL_NAME).min(1),
  summary: text(MAX_SUMMARY),
  input: z
    .json()
    .refine((value) => jsonbText(value) !== undefined, { message: "has text the hub cannot store: a NUL character, or half of a surrogate pair" })
    .refine((value) => contentBytes(value) <= MAX_INPUT_BYTES, { message: `is larger than ${MAX_INPUT_BYTES} bytes as JSON; truncate it` }),
  is_error: z.boolean(),
  cwd: text(MAX_CWD).nullable(),
  repo: text(MAX_REPO).nullable(),
  host: text(MAX_HOST).nullable(),
  occurred_at: z.iso.datetime({ offset: true }).transform((value) => new Date(value))
});

export const actionsBody = z.object({
  actions: boundedArray(action, MAX_BATCH_ACTIONS, { min: 1, message: `at most ${MAX_BATCH_ACTIONS} actions per request` })
});

export type NewAction = z.output<typeof action>;
