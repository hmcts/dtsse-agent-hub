import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import {
  inputBytes,
  MAX_BATCH_ACTIONS,
  MAX_CWD,
  MAX_HOST,
  MAX_INPUT_BYTES,
  MAX_REPO,
  MAX_SUMMARY,
  MAX_TOOL_NAME,
  MAX_TOOL_USE_ID,
  SESSION_ID_PATTERN,
  TOOL_USE_ID_PATTERN
} from "./limits.ts";

/** The body of `POST /api/agent/actions` and the `Action` type of `docs/agent-api.md`. */

const action = z.object({
  session_id: z.string().regex(SESSION_ID_PATTERN, "must be 1-128 letters, digits, '_' and '-'"),
  tool_use_id: z.string().min(1).max(MAX_TOOL_USE_ID).regex(TOOL_USE_ID_PATTERN, "must be letters, digits, ':', '_' and '-'"),
  tool_name: z.string().min(1).max(MAX_TOOL_NAME),
  summary: z.string().max(MAX_SUMMARY),
  input: z.json().refine((value) => inputBytes(value) <= MAX_INPUT_BYTES, `is larger than ${MAX_INPUT_BYTES} bytes as JSON; truncate it`),
  is_error: z.boolean(),
  cwd: z.string().max(MAX_CWD).nullable(),
  repo: z.string().max(MAX_REPO).nullable(),
  host: z.string().max(MAX_HOST).nullable(),
  occurred_at: z.iso.datetime({ offset: true }).transform((value) => new Date(value))
});

export const actionsBody = z.object({
  actions: boundedArray(action, MAX_BATCH_ACTIONS, { min: 1, message: `at most ${MAX_BATCH_ACTIONS} actions per request` })
});

export type NewAction = z.output<typeof action>;
