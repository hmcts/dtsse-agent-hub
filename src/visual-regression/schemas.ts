import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import {
  DEFAULT_RETENTION_DAYS,
  MAX_MEMBERS,
  MAX_RETENTION_DAYS,
  MAX_SCOPE_VALUE,
  MAX_TARGET_URL,
  MAX_VERIFICATION_NAME,
  MIN_RETENTION_DAYS
} from "./limits.ts";
import { COMPARISON_IDS, SCOPES, scopeValueProblem } from "./verification.ts";

/**
 * Request bodies of visual regression verifications, for `parse` from `src/agent-api/http.ts`. In snake_case like the
 * rest of the API; each parses to the camelCase input its store function takes.
 */

const name = z.string().trim().min(1).max(MAX_VERIFICATION_NAME);
const retentionDays = z.number().int().min(MIN_RETENTION_DAYS).max(MAX_RETENTION_DAYS);
const oid = z.string().trim().min(1).max(64);

/** An https address with a host and no user name or password, or blank for the comparison's own default. */
const targetUrl = z
  .string()
  .trim()
  .max(MAX_TARGET_URL)
  .refine((value) => {
    if (value === "") {
      return true;
    }
    if (!URL.canParse(value)) {
      return false;
    }
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname !== "" && url.username === "" && url.password === "";
  }, "must be an https address")
  .transform((value) => (value === "" ? null : value));

const scope = z.enum(SCOPES);
const scopeValue = z.string().trim().max(MAX_SCOPE_VALUE);

/** What a run checks: everything, with no value, or one ticket, list type, page or journey, named in the shape ui-baseline takes. */
const scoped = <T extends { scope?: z.infer<typeof scope>; scope_value?: string | null }>(body: T, context: z.RefinementCtx): void => {
  const chosen = body.scope ?? "all";
  const value = body.scope_value?.trim() ?? "";
  if (chosen === "all") {
    if (value !== "") {
      context.addIssue({ code: "custom", path: ["scope_value"], message: "must be empty when everything is checked" });
    }
    return;
  }
  const problem = value === "" ? "must name what to check" : scopeValueProblem(chosen, value);
  if (problem !== null) {
    context.addIssue({ code: "custom", path: ["scope_value"], message: problem });
  }
};

function scopeOf(body: { scope?: z.infer<typeof scope>; scope_value?: string | null }) {
  const chosen = body.scope ?? "all";
  return { scope: chosen, scopeValue: chosen === "all" ? null : (body.scope_value?.trim() ?? null) };
}

const memberOids = boundedArray(oid, MAX_MEMBERS, { message: `at most ${MAX_MEMBERS} people` });

export const createVerificationBody = z
  .strictObject({
    name,
    comparison: z.enum(COMPARISON_IDS),
    target_url: targetUrl.optional(),
    scope: scope.optional(),
    scope_value: scopeValue.nullable().optional(),
    member_oids: memberOids.optional(),
    retention_days: retentionDays.optional()
  })
  .superRefine(scoped)
  .transform((body) => ({
    name: body.name,
    comparison: body.comparison,
    targetUrl: body.target_url ?? null,
    ...scopeOf(body),
    memberOids: body.member_oids ?? [],
    retentionDays: body.retention_days ?? DEFAULT_RETENTION_DAYS
  }));

export type CreateVerificationInput = z.output<typeof createVerificationBody>;

/** The whole of what the owner can change at once on the settings tab: the comparison is what the verification is, and stays. */
export const verificationSettingsBody = z
  .strictObject({
    name,
    target_url: targetUrl,
    scope,
    scope_value: scopeValue.nullable(),
    retention_days: retentionDays
  })
  .superRefine(scoped)
  .transform((body) => ({ name: body.name, targetUrl: body.target_url, ...scopeOf(body), retentionDays: body.retention_days }));

export type VerificationSettingsInput = z.output<typeof verificationSettingsBody>;

export const verificationMembersBody = z.strictObject({ member_oids: memberOids }).transform((body) => ({ memberOids: body.member_oids }));
