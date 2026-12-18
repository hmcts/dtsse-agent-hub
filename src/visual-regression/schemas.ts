import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import { isRunFile } from "./blob.ts";
import { FINDING_ID, FIX_TARGET } from "./fix.ts";
import {
  DEFAULT_RETENTION_DAYS,
  MAX_MEMBERS,
  MAX_RETENTION_DAYS,
  MAX_RUN_ERROR,
  MAX_RUN_LOG,
  MAX_SCOPE_VALUE,
  MAX_SEEDS_REPORTED,
  MAX_VERIFICATION_NAME,
  MIN_RETENTION_DAYS
} from "./limits.ts";
import { RUN_KINDS } from "./run.ts";
import { SEED_SERVICES, seedTokenProblem } from "./seed.ts";
import { SCOPES, scopeValueProblem } from "./verification.ts";

/**
 * Request bodies of visual regression verifications, for `parse` from `src/agent-api/http.ts`. In snake_case like the
 * rest of the API; each parses to the camelCase input its store function takes. Neither service's address is asked
 * for: every verification compares `COMPARISON`'s, which the store records.
 */

const name = z.string().trim().min(1).max(MAX_VERIFICATION_NAME);
const retentionDays = z.number().int().min(MIN_RETENTION_DAYS).max(MAX_RETENTION_DAYS);
const oid = z.string().trim().min(1).max(64);

const scope = z.enum(SCOPES);
const scopeValue = z.string().trim().max(MAX_SCOPE_VALUE);

/** What a run checks: everything, with no value, or one list type or page, named in the shape ui-baseline takes. */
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
    scope: scope.optional(),
    scope_value: scopeValue.nullable().optional(),
    member_oids: memberOids.optional(),
    retention_days: retentionDays.optional()
  })
  .superRefine(scoped)
  .transform((body) => ({
    name: body.name,
    ...scopeOf(body),
    memberOids: body.member_oids ?? [],
    retentionDays: body.retention_days ?? DEFAULT_RETENTION_DAYS
  }));

export type CreateVerificationInput = z.output<typeof createVerificationBody>;

/** The whole of what the owner can change at once on the settings tab. */
export const verificationSettingsBody = z
  .strictObject({
    name,
    scope,
    scope_value: scopeValue.nullable(),
    retention_days: retentionDays
  })
  .superRefine(scoped)
  .transform((body) => ({
    name: body.name,
    ...scopeOf(body),
    retentionDays: body.retention_days
  }));

export type VerificationSettingsInput = z.output<typeof verificationSettingsBody>;

export const verificationMembersBody = z.strictObject({ member_oids: memberOids }).transform((body) => ({ memberOids: body.member_oids }));

/**
 * A run to start: a baseline or a check, of the verification's own scope unless a check is given another. A baseline
 * always records the verification's own scope, since it becomes what every later check compares with, and one
 * recorded narrower would leave those checks nothing to compare the rest of their pages with.
 */
export const startRunBody = z
  .strictObject({
    kind: z.enum(RUN_KINDS),
    scope: scope.optional(),
    scope_value: scopeValue.nullable().optional()
  })
  .superRefine((body, context) => {
    if (body.kind === "baseline" && (body.scope !== undefined || body.scope_value != null)) {
      context.addIssue({ code: "custom", path: ["scope"], message: "a baseline records the verification's own scope, which every check compares with" });
    } else if (body.scope !== undefined) {
      scoped(body, context);
    } else if (body.scope_value != null) {
      context.addIssue({ code: "custom", path: ["scope_value"], message: "give the scope it narrows" });
    }
  })
  .transform((body) => ({ kind: body.kind, scope: body.scope === undefined ? null : scopeOf(body) }));

export type StartRunInput = z.output<typeof startRunBody>;

/** How far the runner has got, and the end of its log, which the hub trims to `MAX_RUN_LOG`. */
export const runProgressBody = z
  .strictObject({
    phase: z.string().trim().min(1).max(60),
    done: z.number().int().min(0),
    total: z.number().int().min(0),
    log_tail: z.string().max(4 * MAX_RUN_LOG)
  })
  .transform((body) => ({ progress: { phase: body.phase, done: body.done, total: body.total }, logTail: body.log_tail }));

/**
 * How the runner says a run ended: it passed, it was a check that found differences, it failed, it stopped because it was
 * cancelled, it stopped itself at its time limit, leaving time to clean up, or its pod was stopped under it, as a node
 * drain does, and it cleaned up in the time it was given. Being lost is for the orchestrator to say, since a runner that vanished says
 * nothing.
 */
export const runEndBody = z
  .strictObject({
    status: z.enum(["passed", "differs", "failed", "cancelled", "timed-out", "interrupted"]),
    summary: z.record(z.string(), z.unknown()).optional(),
    error: z.string().max(MAX_RUN_ERROR).nullable().optional(),
    report_path: z.string().min(1).max(1024).nullable().optional(),
    log_tail: z
      .string()
      .max(4 * MAX_RUN_LOG)
      .optional()
  })
  .transform((body) => ({
    status: body.status,
    summary: body.summary,
    error: body.error ?? null,
    reportPath: body.report_path ?? null,
    logTail: body.log_tail
  }));

export type RunEndInput = z.output<typeof runEndBody>;

/** Most files the runner asks to upload in one go. */
export const MAX_UPLOADS_SIGNED = 500;

/** Files the runner is about to upload, by their path in its run's folder. */
export const runUploadsBody = z
  .strictObject({
    paths: boundedArray(z.string().min(1).max(1024).refine(isRunFile, "must be a path under report/, capture/ or fix/"), MAX_UPLOADS_SIGNED, {
      min: 1,
      message: `at most ${MAX_UPLOADS_SIGNED} paths`
    })
  })
  .transform((body) => ({ paths: body.paths }));

/** Most findings one fix is asked for by id; a target with more is asked for whole. */
export const MAX_FIX_FINDINGS = 200;

/** A draft pull request for one target of a check: the findings ticked, or none for all of them. */
export const requestFixBody = z.strictObject({
  target: z.string().max(200).regex(FIX_TARGET, "must be shared, a list type or a route"),
  finding_ids: boundedArray(z.string().regex(FINDING_ID, "must be a finding's id"), MAX_FIX_FINDINGS, { message: `at most ${MAX_FIX_FINDINGS} findings` })
});

/** How the orchestrator ends a run its runner could not end: the runner alone says a run passed, differs or failed. */
export const orchestratorRunEndBody = z.strictObject({
  status: z.enum(["interrupted", "timed-out", "cancelled"]),
  error: z.string().trim().min(1).max(MAX_RUN_ERROR)
});

/** The Job the orchestrator applied for a run: a Kubernetes object name. */
export const runJobBody = z.strictObject({
  job_name: z.string().regex(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/, "must be a Kubernetes object name of at most 63 characters")
});

const seed = z.strictObject({ service: z.enum(SEED_SERVICES), token: z.string() }).superRefine((body, context) => {
  const problem = seedTokenProblem(body.service, body.token);
  if (problem !== null) {
    context.addIssue({ code: "custom", path: ["token"], message: problem });
  }
});

const seeds = boundedArray(seed, MAX_SEEDS_REPORTED, { message: `at most ${MAX_SEEDS_REPORTED} seeds` });

/**
 * The run tokens the runner is about to seed under, which it reports before its first write so nothing it creates is
 * untracked, and those it has removed: its own, a leftover's, or one it found by listing a service.
 */
export const runSeedsBody = z
  .strictObject({ recorded: seeds.optional(), removed: seeds.optional() })
  .transform((body) => ({ recorded: body.recorded ?? [], removed: body.removed ?? [] }));

export type RunSeedsInput = z.output<typeof runSeedsBody>;
