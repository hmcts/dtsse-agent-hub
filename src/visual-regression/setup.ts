import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import { checkRecipeTemplates, isBuiltin, referencedNames } from "../feedback/scenario-recipe.ts";
import { browserAction, pagePath, recipeStep, templated, varName } from "../feedback/schemas.ts";
import {
  MAX_SETUP_BYTES,
  MAX_SETUP_DESCRIPTION,
  MAX_SETUP_FILES,
  MAX_SETUP_ID,
  MAX_SETUP_JOURNEYS,
  MAX_SETUP_PAGES,
  MAX_SETUP_SIGN_INS,
  MAX_SETUP_TAGS
} from "./limits.ts";
import type { Scope } from "./verification.ts";

/**
 * A verification's set-up: everything a run needs to compare its two services, which the Assistant drafts and the owner
 * edits. Nothing in it is particular to a pair of services. Each part says what to do on the reference and on the
 * target, because the two are different applications with their own paths, sign-ins and data.
 *
 * Every string a run plays is a template in the `{{name}}` form of feedback's scenario recipes. A name is a built-in
 * (`uuid`, `now`, `target`, which is the address of the service the side runs on, `secret:<name>`), one of the set-up's
 * `vars`, or something a set-up step on the same side captured.
 */

export const SIDES = ["reference", "target"] as const;

export type Side = (typeof SIDES)[number];

export const LOCALES = ["en", "cy"] as const;
export const VIEWPORTS = ["desktop", "mobile"] as const;
export const FILE_KINDS = ["pdf", "excel"] as const;

const ID = /^[a-z0-9][a-z0-9-]*$/;

const id = z.string().max(MAX_SETUP_ID).regex(ID, "must be lower-case letters, digits and hyphens, starting with a letter or digit");
const description = z.string().trim().max(MAX_SETUP_DESCRIPTION);
const tag = z.string().trim().min(1).max(MAX_SETUP_ID);
const tags = boundedArray(tag, MAX_SETUP_TAGS, { message: `at most ${MAX_SETUP_TAGS}` });
const steps = boundedArray(recipeStep, 200, { message: "at most 200 steps" });
const actions = boundedArray(browserAction, 100, { min: 1, message: "at most 100 actions" });

/** A path on one side's service, which may use the set-up's names. */
const sidePath = pagePath.pipe(templated);

const sided = <T extends z.ZodType>(schema: T) => z.strictObject({ reference: schema, target: schema });

/** Signs a browser in on one side: browser actions only, with any password as `{{secret:<name>}}`. */
const signIn = z.strictObject({ name: id, description: description.optional(), ...sided(actions).shape });

/** One page of the reference and the page of the target that replaces it, with what the scope selects it by. */
const pagePair = z.strictObject({
  id,
  description: description.optional(),
  reference: sidePath,
  target: sidePath,
  /** The sign-in to view it as; signed out when absent. */
  view_as: id.optional(),
  locales: boundedArray(z.enum(LOCALES), LOCALES.length, { min: 1 }).optional(),
  viewports: boundedArray(z.enum(VIEWPORTS), VIEWPORTS.length, { min: 1 }).optional(),
  tickets: tags.optional(),
  list_type: tag.optional()
});

/** A checkpoint is a page worth comparing; the two sides' checkpoints are matched by name. */
const journeyAction = z.union([browserAction, z.strictObject({ checkpoint: tag, note: description.optional() })]);

const journey = z.strictObject({
  id,
  description,
  view_as: id.optional(),
  tickets: tags.optional(),
  ...sided(boundedArray(journeyAction, 200, { min: 1, message: "at most 200 actions" })).shape
});

/** Where each service's copy of one downloadable file is, and the page that offers it. */
const fileComparison = z.strictObject({
  id,
  kind: z.enum(FILE_KINDS),
  description: description.optional(),
  page: id.optional(),
  reference: sidePath,
  target: sidePath
});

const setupBase = z.strictObject({
  vars: z.record(varName, templated).optional(),
  sign_ins: boundedArray(signIn, MAX_SETUP_SIGN_INS, { message: `at most ${MAX_SETUP_SIGN_INS} sign-ins` }).optional(),
  /** Seeds what the pages show before anything is captured; what it captures, the rest of the side can use. */
  set_up: sided(steps).optional(),
  /** Removes what set-up seeded. A run plays it however the run ends. */
  clean_up: sided(steps).optional(),
  pages: boundedArray(pagePair, MAX_SETUP_PAGES, { message: `at most ${MAX_SETUP_PAGES} pages` }).optional(),
  journeys: boundedArray(journey, MAX_SETUP_JOURNEYS, { message: `at most ${MAX_SETUP_JOURNEYS} journeys` }).optional(),
  files: boundedArray(fileComparison, MAX_SETUP_FILES, { message: `at most ${MAX_SETUP_FILES} files` }).optional()
});

type SetupBody = z.output<typeof setupBase>;

export interface SetupProblem {
  path: (string | number)[];
  message: string;
}

function duplicates(values: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) {
      repeated.add(value);
    }
    seen.add(value);
  }
  return repeated;
}

/** Every string inside `value`, whatever the nesting, with its path. */
export function* stringsIn(value: unknown, path: (string | number)[]): Generator<[(string | number)[], string]> {
  if (typeof value === "string") {
    yield [path, value];
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      yield* stringsIn(item, [...path, index]);
    }
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      yield* stringsIn(item, [...path, key]);
    }
  }
}

/** Names nothing on `side` defines, in every part a run plays there. */
function sideTemplateProblems(body: SetupBody, side: Side): SetupProblem[] {
  const vars = body.vars ?? {};
  const setUp = body.set_up?.[side] ?? [];
  const problems: SetupProblem[] = checkRecipeTemplates({ vars, steps: setUp, start: "/" })
    .filter((use) => use.step !== null)
    .map((use) => ({ path: ["set_up", side, ...use.path.split(".").slice(1)], message: `{{${use.name}}} is not defined` }));

  const known = new Set([...Object.keys(vars), ...setUp.flatMap((step) => Object.keys(step.capture ?? {}))]);
  const declared = Object.fromEntries([...known].map((name) => [name, ""]));
  for (const use of checkRecipeTemplates({ vars: declared, steps: body.clean_up?.[side] ?? [], start: "/" })) {
    if (use.step !== null) {
      problems.push({ path: ["clean_up", side, ...use.path.split(".").slice(1)], message: `{{${use.name}}} is not defined` });
    }
  }

  const played: [string, unknown][] = [
    ["sign_ins", (body.sign_ins ?? []).map((entry) => entry[side])],
    ["pages", (body.pages ?? []).map((page) => page[side])],
    ["journeys", (body.journeys ?? []).map((entry) => entry[side])],
    ["files", (body.files ?? []).map((file) => file[side])]
  ];
  for (const [part, values] of played) {
    for (const [path, text] of stringsIn(values, [part])) {
      for (const name of referencedNames(text)) {
        if (!isBuiltin(name) && !known.has(name)) {
          problems.push({ path: [path[0] as string, path[1] as number, side, ...path.slice(2)], message: `{{${name}}} is not defined` });
        }
      }
    }
  }
  return problems;
}

/** What is wrong with a set-up that its shape alone does not catch: repeated ids, names nothing defines, and references to a sign-in or page that is not there. */
export function setupProblems(body: SetupBody): SetupProblem[] {
  const signIns = (body.sign_ins ?? []).map((entry) => entry.name);
  const pages = (body.pages ?? []).map((page) => page.id);
  const problems: SetupProblem[] = [...repeatedIds(body, signIns, pages), ...missingReferences(body, signIns, pages)];
  for (const use of checkRecipeTemplates({ vars: body.vars ?? {}, steps: [], start: "/" })) {
    problems.push({ path: use.path.split("."), message: `{{${use.name}}} is not defined` });
  }
  for (const side of SIDES) {
    problems.push(...sideTemplateProblems(body, side));
  }
  return problems;
}

/** A sign-in name or an id used more than once in its part. */
function repeatedIds(body: SetupBody, signIns: readonly string[], pages: readonly string[]): SetupProblem[] {
  const problems: SetupProblem[] = [];
  const lists: [string, string, readonly string[]][] = [
    ["sign_ins", "name", signIns],
    ["pages", "id", pages],
    ["journeys", "id", (body.journeys ?? []).map((entry) => entry.id)],
    ["files", "id", (body.files ?? []).map((file) => file.id)]
  ];
  for (const [part, key, values] of lists) {
    const repeated = duplicates(values);
    for (const [index, value] of values.entries()) {
      if (repeated.has(value)) {
        problems.push({ path: [part, index, key], message: `${value} is used more than once` });
      }
    }
  }
  return problems;
}

/** A `view_as` naming no sign-in, and a file's `page` naming no page. */
function missingReferences(body: SetupBody, signIns: readonly string[], pages: readonly string[]): SetupProblem[] {
  const problems: SetupProblem[] = [];
  const viewers: [string, { view_as?: string }[]][] = [
    ["pages", body.pages ?? []],
    ["journeys", body.journeys ?? []]
  ];
  for (const [part, entries] of viewers) {
    for (const [index, entry] of entries.entries()) {
      if (entry.view_as !== undefined && !signIns.includes(entry.view_as)) {
        problems.push({ path: [part, index, "view_as"], message: `there is no sign-in called ${entry.view_as}` });
      }
    }
  }
  for (const [index, file] of (body.files ?? []).entries()) {
    if (file.page !== undefined && !pages.includes(file.page)) {
      problems.push({ path: ["files", index, "page"], message: `there is no page called ${file.page}` });
    }
  }
  return problems;
}

export const verificationSetup = setupBase
  .refine((body) => new TextEncoder().encode(JSON.stringify(body)).length <= MAX_SETUP_BYTES, `must be at most ${MAX_SETUP_BYTES / 1024} KiB`)
  .superRefine((body, context) => {
    for (const problem of setupProblems(body)) {
      context.addIssue({ code: "custom", path: problem.path, message: problem.message });
    }
  });

export type VerificationSetup = z.output<typeof verificationSetup>;

export type SetupPage = NonNullable<VerificationSetup["pages"]>[number];
export type SetupJourney = NonNullable<VerificationSetup["journeys"]>[number];
export type SetupFile = NonNullable<VerificationSetup["files"]>[number];

/** The parts of a set-up a run of `scope` captures: every page, journey and file, or those the scope names. */
export interface SetupSelection {
  pages: SetupPage[];
  journeys: SetupJourney[];
  files: SetupFile[];
}

function pagesIn(setup: VerificationSetup, scope: Scope, value: string | null): SetupPage[] {
  const pages = setup.pages ?? [];
  switch (scope) {
    case "all":
      return pages;
    case "ticket":
      return pages.filter((page) => value !== null && (page.tickets ?? []).includes(value));
    case "list-type":
      return pages.filter((page) => page.list_type === value);
    case "route":
      return pages.filter((page) => page.target === value);
    case "journey":
      return [];
  }
}

function journeysIn(setup: VerificationSetup, scope: Scope, value: string | null): SetupJourney[] {
  const journeys = setup.journeys ?? [];
  if (scope === "all") {
    return journeys;
  }
  if (scope === "ticket") {
    return journeys.filter((entry) => value !== null && (entry.tickets ?? []).includes(value));
  }
  return scope === "journey" ? journeys.filter((entry) => entry.id === value) : [];
}

/** What a run of `scope` and `value` captures from `setup`. A file goes with the page that offers it; one on no page only with everything. */
export function selectSetup(setup: VerificationSetup, scope: Scope, value: string | null): SetupSelection {
  const pages = pagesIn(setup, scope, value);
  const chosen = new Set(pages.map((page) => page.id));
  const files = (setup.files ?? []).filter((file) => (file.page === undefined ? scope === "all" : chosen.has(file.page)));
  return { pages, journeys: journeysIn(setup, scope, value), files };
}

/** How much a set-up holds, as the Set-up tab and a run's summary say it. */
export function setupCounts(setup: VerificationSetup): { pages: number; journeys: number; files: number; signIns: number } {
  return {
    pages: setup.pages?.length ?? 0,
    journeys: setup.journeys?.length ?? 0,
    files: setup.files?.length ?? 0,
    signIns: setup.sign_ins?.length ?? 0
  };
}
