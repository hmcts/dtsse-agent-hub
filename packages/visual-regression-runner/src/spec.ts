import { browserActionSchema, recipeStepSchema } from "@hmcts-cft/scenario-runner/src/protocol.ts";
import { z } from "zod";

/**
 * The run spec the hub sends (`src/visual-regression/run-spec.ts`), restated without the hub's limits and checks,
 * which it has already applied: the runner is its own image and must not reach into the Next app. A spec the hub
 * builds is one this parses.
 */

export const SIDES = ["reference", "target"] as const;

export type Side = (typeof SIDES)[number];

const steps = z.array(recipeStepSchema);
const sided = <T extends z.ZodType>(schema: T) => z.strictObject({ reference: schema, target: schema });
const tags = z.array(z.string());

const journeyAction = z.union([browserActionSchema, z.strictObject({ checkpoint: z.string().min(1), note: z.string().optional() })]);

export const runSpecSchema = z.strictObject({
  run_id: z.string().min(1),
  verification_id: z.string().min(1),
  kind: z.enum(["baseline", "check"]),
  reference_url: z.url(),
  target_url: z.url(),
  scope: z.string(),
  scope_value: z.string().nullable(),
  setup_version: z.number().int(),
  vars: z.record(z.string(), z.string()),
  sign_in_origins: z.array(z.string()).default([]),
  sign_ins: z.array(z.strictObject({ name: z.string().min(1), description: z.string().optional(), ...sided(z.array(browserActionSchema)).shape })),
  set_up: sided(steps),
  clean_up: sided(steps),
  pages: z.array(
    z.strictObject({
      id: z.string().min(1),
      description: z.string().optional(),
      reference: z.string(),
      target: z.string(),
      view_as: z.string().optional(),
      locales: z.array(z.string()).optional(),
      viewports: z.array(z.enum(["desktop", "mobile"])).optional(),
      tickets: tags.optional(),
      list_type: z.string().optional()
    })
  ),
  journeys: z.array(
    z.strictObject({
      id: z.string().min(1),
      description: z.string(),
      view_as: z.string().optional(),
      tickets: tags.optional(),
      ...sided(z.array(journeyAction)).shape
    })
  ),
  files: z.array(
    z.strictObject({
      id: z.string().min(1),
      kind: z.enum(["pdf", "excel"]),
      description: z.string().optional(),
      page: z.string().optional(),
      reference: z.string(),
      target: z.string()
    })
  ),
  secrets: z.record(z.string(), z.string()),
  baseline: z.strictObject({ run_id: z.string(), report_path: z.string() }).nullable(),
  limit_seconds: z.number().int().positive()
});

export type RunSpec = z.output<typeof runSpecSchema>;

/** `url` without the slashes it ends in, as paths are joined onto a service's or the hub's address. */
export function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") {
    end -= 1;
  }
  return url.slice(0, end);
}
export type SpecPage = RunSpec["pages"][number];
export type SpecJourney = RunSpec["journeys"][number];
export type SpecFile = RunSpec["files"][number];
export type SpecSignIn = RunSpec["sign_ins"][number];
export type JourneyAction = z.output<typeof journeyAction>;

/** The service a side runs on. */
export function sideUrl(spec: RunSpec, side: Side): string {
  return side === "reference" ? spec.reference_url : spec.target_url;
}

/** The side a run captures: a baseline records the reference, a check the target it compares with that baseline. */
export function capturedSide(spec: RunSpec): Side {
  return spec.kind === "baseline" ? "reference" : "target";
}
