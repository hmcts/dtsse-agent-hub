import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import { jiraKey } from "./jira-key.ts";
import {
  DEFAULT_RETENTION_DAYS,
  MAX_ACCEPTANCE_CRITERIA,
  MAX_BROWSER_ACTIONS,
  MAX_COMMENT,
  MAX_DEMO_BYTES,
  MAX_DEMO_CAPTION,
  MAX_DEMO_CHECK,
  MAX_DEMO_GO_LIVE,
  MAX_DEMO_GO_LIVE_LINE,
  MAX_DEMO_IMAGE_NAME,
  MAX_DEMO_IMAGES_PER_STEP,
  MAX_DEMO_SECTION_TITLE,
  MAX_DEMO_SECTIONS,
  MAX_DEMO_STEPS,
  MAX_LINK_LABEL,
  MAX_LINKS_PER_PROJECT,
  MAX_MEMBERS,
  MAX_PAGE_PATH,
  MAX_PAGE_TITLE,
  MAX_PROJECT_NAME,
  MAX_PROTOTYPE_VERSION,
  MAX_RECIPE_BYTES,
  MAX_RECIPE_STEPS,
  MAX_RECORDING_MS,
  MAX_RETENTION_DAYS,
  MAX_SCENARIO_GROUPS,
  MAX_SCENARIO_TEXT,
  MAX_SCENARIO_TITLE,
  MAX_SCENARIOS_PER_GROUP,
  MAX_SCENARIOS_PER_PROJECT,
  MAX_SEGMENT_BYTES,
  MAX_SEGMENT_SEQ,
  MAX_SIGN_IN_ORIGINS,
  MAX_TARGET_URL,
  MIN_RETENTION_DAYS
} from "./limits.ts";
import { DEMO_IMAGE_NAME, type ScenarioDemo } from "./scenario-demo.ts";
import { checkRecipeTemplates, isBuiltin, VAR_NAME } from "./scenario-recipe.ts";
import { allowPrivateTargets } from "./targets.ts";

/**
 * Request bodies of prototype feedback, for `parse` from `src/agent-api/http.ts`. On the wire in snake_case like the
 * rest of the API; each parses to the camelCase input its store function takes.
 */

const name = z.string().trim().min(1).max(MAX_PROJECT_NAME);
const prototypeVersion = z.string().trim().min(1).max(MAX_PROTOTYPE_VERSION);
const retentionDays = z.number().int().min(MIN_RETENTION_DAYS).max(MAX_RETENTION_DAYS);
const oid = z.string().trim().min(1).max(64);
const commentBody = z.string().trim().min(1).max(MAX_COMMENT);

/**
 * An https address with a host and no user name or password in it, which is all a link's target may be; http too
 * where `allowPrivateTargets` lets a developer point a link at their own machine.
 */
export const targetUrl = z
  .string()
  .trim()
  .max(MAX_TARGET_URL)
  .refine((value) => {
    if (!URL.canParse(value)) {
      return false;
    }
    const url = new URL(value);
    const scheme = url.protocol === "https:" || (url.protocol === "http:" && allowPrivateTargets());
    return scheme && url.hostname !== "" && url.username === "" && url.password === "";
  }, "must be an https address");

// Control characters would end up in a stored path the pages render and the proxy requests.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what this refuses.
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A page of the prototype as the widget saw it: its path and query, root-relative to the link's target. */
export const pagePath = z
  .string()
  .min(1)
  .max(MAX_PAGE_PATH)
  .refine((value) => value.startsWith("/") && !value.startsWith("//") && !CONTROL.test(value), "must be a path starting with /");

const finite = z.number().finite();
const extent = z.number().finite().min(0);

/** How the widget found the element a thread is pinned to, and where it was on a viewport of what size. */
export const feedbackAnchor = z.strictObject({
  selector: z.string().min(1).max(1000),
  text: z.string().max(500),
  tag: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
  rect: z.strictObject({ x: finite, y: finite, width: extent, height: extent }),
  viewport: z.strictObject({ width: z.number().int().min(1).max(20_000), height: z.number().int().min(1).max(20_000) })
});

export type FeedbackAnchor = z.infer<typeof feedbackAnchor>;

export const feedbackLinkBody = z
  .strictObject({ label: z.string().trim().min(1).max(MAX_LINK_LABEL), url: targetUrl, prototype_version: prototypeVersion.optional() })
  .transform(({ label, url, prototype_version }) => ({ label, targetUrl: url, prototypeVersion: prototype_version ?? null }));

export const feedbackLinkLabelBody = z.strictObject({ label: z.string().trim().min(1).max(MAX_LINK_LABEL) });

export type FeedbackLinkInput = z.output<typeof feedbackLinkBody>;

const memberOids = boundedArray(oid, MAX_MEMBERS, { message: `at most ${MAX_MEMBERS} people` });

export const createFeedbackProjectBody = z
  .strictObject({
    name,
    links: boundedArray(feedbackLinkBody, MAX_LINKS_PER_PROJECT, { min: 1, message: `at most ${MAX_LINKS_PER_PROJECT} links` }),
    member_oids: memberOids.optional(),
    mask_inputs: z.boolean().optional(),
    retention_days: retentionDays.optional()
  })
  .transform((body) => ({
    name: body.name,
    links: body.links,
    memberOids: body.member_oids ?? [],
    maskInputs: body.mask_inputs ?? false,
    retentionDays: body.retention_days ?? DEFAULT_RETENTION_DAYS
  }));

export type CreateFeedbackProjectInput = z.output<typeof createFeedbackProjectBody>;

export const feedbackMembersBody = z.strictObject({ member_oids: memberOids }).transform((body) => ({ memberOids: body.member_oids }));

export const feedbackSettingsBody = z
  .strictObject({ name: name.optional(), mask_inputs: z.boolean().optional(), retention_days: retentionDays.optional() })
  .refine((body) => body.name !== undefined || body.mask_inputs !== undefined || body.retention_days !== undefined, "nothing to change")
  .transform((body) => ({ name: body.name, maskInputs: body.mask_inputs, retentionDays: body.retention_days }));

export type FeedbackSettingsInput = z.output<typeof feedbackSettingsBody>;

export const feedbackSignInOriginsBody = z
  .strictObject({
    sign_in_origins: boundedArray(z.string().trim().min(1).max(MAX_TARGET_URL), MAX_SIGN_IN_ORIGINS, { message: `at most ${MAX_SIGN_IN_ORIGINS} sign-in URLs` })
  })
  .transform((body) => ({ signInOrigins: body.sign_in_origins }));

const offsetMs = z.number().int().min(0).max(MAX_RECORDING_MS);

export { MAX_PAGE_TITLE };

/**
 * A page's title as the widget read it, with its whitespace run together and cut to `MAX_PAGE_TITLE`; blank is no
 * title. Cut rather than refused, so a page with an outlandish title can still be commented on.
 */
const pageTitle = z
  .string()
  .transform((value) => value.replace(/\s+/g, " ").trim().slice(0, MAX_PAGE_TITLE))
  .transform((value) => (value === "" ? null : value));

export const createFeedbackThreadBody = z
  .strictObject({
    page_path: pagePath,
    page_title: pageTitle.optional(),
    anchor: feedbackAnchor,
    body: commentBody,
    // Whether the widget will upload the page's snapshot, so the thread is given a place for it.
    snapshot: z.boolean().optional(),
    recording_id: z.uuid().optional(),
    offset_ms: offsetMs.optional(),
    // The scenario the reviewer was working through, which has to be one of the link's.
    scenario_id: z.uuid().optional()
  })
  .refine((body) => (body.recording_id === undefined) === (body.offset_ms === undefined), "recording_id and offset_ms go together")
  .transform((body) => ({
    pagePath: body.page_path,
    pageTitle: body.page_title ?? null,
    anchor: body.anchor,
    body: body.body,
    snapshot: body.snapshot ?? false,
    recordingId: body.recording_id ?? null,
    offsetMs: body.offset_ms ?? null,
    scenarioId: body.scenario_id ?? null
  }));

export type CreateFeedbackThreadInput = Omit<z.output<typeof createFeedbackThreadBody>, "scenarioId"> & { scenarioId?: string | null };

export const feedbackReplyBody = z.strictObject({ body: commentBody });

/** A status change, or a re-anchor, which puts a detached thread back on the page as open. */
export const patchFeedbackThreadBody = z.union([
  z.strictObject({ status: z.enum(["open", "resolved", "detached"]) }),
  z.strictObject({ anchor: feedbackAnchor, page_path: pagePath.optional() }).transform((body) => ({ anchor: body.anchor, pagePath: body.page_path }))
]);

export type PatchFeedbackThreadInput = z.output<typeof patchFeedbackThreadBody>;

export const startFeedbackRecordingBody = z.strictObject({ scenario_id: z.uuid().optional() }).transform((body) => ({ scenarioId: body.scenario_id ?? null }));

export type StartFeedbackRecordingInput = z.output<typeof startFeedbackRecordingBody>;

/** Starting a scenario's run takes nothing: the scenario is in the path. */
export const startScenarioRunBody = z.strictObject({});

export const feedbackUploadBody = z
  .strictObject({
    kind: z.enum(["audio", "replay"]),
    seq: z.number().int().min(0).max(MAX_SEGMENT_SEQ),
    page_path: pagePath.optional(),
    offset_ms: offsetMs,
    bytes: z.number().int().min(1).max(MAX_SEGMENT_BYTES)
  })
  .transform((body) => ({ kind: body.kind, seq: body.seq, pagePath: body.page_path ?? null, offsetMs: body.offset_ms, bytes: body.bytes }));

export type FeedbackUploadInput = z.output<typeof feedbackUploadBody>;

export const completeFeedbackRecordingBody = z.strictObject({ duration_ms: offsetMs }).transform((body) => ({ durationMs: body.duration_ms }));

export const varName = z
  .string()
  .max(60)
  .regex(VAR_NAME, "must start with a letter and hold only letters, digits and _")
  .refine((name) => !isBuiltin(name), "is a built-in name and cannot be declared or captured");
const selector = z.string().trim().min(1).max(500);
export const templated = z.string().max(4000);

const regexSource = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => {
    try {
      new RegExp(value);
      return true;
    } catch {
      return false;
    }
  }, "must be a valid regular expression");

export const browserAction = z.union([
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
  headers: z.record(z.string().min(1).max(200), templated).optional(),
  json: z.unknown().optional(),
  form: z.record(z.string().min(1).max(200), templated).optional()
});

const capture = z
  .strictObject({
    url: regexSource.optional(),
    text: z.strictObject({ selector, regex: regexSource.optional() }).optional(),
    json: z.string().min(1).max(500).optional()
  })
  .refine((value) => [value.url, value.text, value.json].filter((source) => source !== undefined).length === 1, "give exactly one of url, text and json");

export const recipeStep = z
  .strictObject({
    label: z.string().trim().min(1).max(120),
    http: httpStep.optional(),
    browser: boundedArray(browserAction, MAX_BROWSER_ACTIONS, { min: 1, message: `at most ${MAX_BROWSER_ACTIONS} actions` }).optional(),
    capture: z.record(varName, capture).optional()
  })
  .refine((step) => (step.http === undefined) !== (step.browser === undefined), "give exactly one of http and browser");

const recipeBase = z.strictObject({
  vars: z.record(varName, templated).optional(),
  steps: boundedArray(recipeStep, MAX_RECIPE_STEPS, { min: 1, message: `at most ${MAX_RECIPE_STEPS} steps` }),
  start: pagePath
});

/**
 * How a scenario sets its case up: HTTP calls and browser actions run in order, each able to capture values the later
 * ones use as `{{name}}`. Every reference must be a built-in (`uuid`, `now`, `target`, `signIn:<name>`,
 * `secret:<name>`), a declared var, or something an earlier step captured.
 */
export const scenarioRecipe = recipeBase
  .refine((recipe) => new TextEncoder().encode(JSON.stringify(recipe)).length <= MAX_RECIPE_BYTES, `must be at most ${MAX_RECIPE_BYTES / 1024} KiB`)
  .superRefine((recipe, context) => {
    for (const use of checkRecipeTemplates(recipe)) {
      context.addIssue({ code: "custom", path: use.path.split("."), message: `{{${use.name}}} is not defined` });
    }
  });

export type ScenarioRecipe = z.output<typeof scenarioRecipe>;

const scenarioTitle = z.string().trim().min(1).max(MAX_SCENARIO_TITLE);
const markdown = z.string().max(MAX_SCENARIO_TEXT);

const acceptanceCriterion = z.strictObject({ title: scenarioTitle, gherkin: markdown });
const acceptanceCriteria = boundedArray(acceptanceCriterion, MAX_ACCEPTANCE_CRITERIA, { message: `at most ${MAX_ACCEPTANCE_CRITERIA} acceptance criteria` });

const demoImage = z.strictObject({
  name: z
    .string()
    .max(MAX_DEMO_IMAGE_NAME)
    .regex(DEMO_IMAGE_NAME, "must be a file name of lower-case letters, digits and hyphens ending .png, .jpg, .jpeg or .webp"),
  caption: z.string().trim().min(1).max(MAX_DEMO_CAPTION).optional()
});

const demoStep = z
  .strictObject({
    say: markdown.trim().min(1).optional(),
    do: markdown.trim().min(1).optional(),
    check: z.string().trim().min(1).max(MAX_DEMO_CHECK).optional(),
    images: boundedArray(demoImage, MAX_DEMO_IMAGES_PER_STEP, { message: `at most ${MAX_DEMO_IMAGES_PER_STEP} pictures a step` }).optional()
  })
  .refine((step) => step.say !== undefined || step.do !== undefined, "give say, do or both");

const demoSection = z.strictObject({
  title: z.string().trim().min(1).max(MAX_DEMO_SECTION_TITLE).optional(),
  steps: boundedArray(demoStep, MAX_DEMO_STEPS, { min: 1, message: `at most ${MAX_DEMO_STEPS} steps` })
});

/**
 * What the presenter of a sprint demo reads beside the live prototype: the checks before going live, an opening, and
 * numbered steps in sections, each with what to say aloud and what to do. Steps are counted across sections.
 */
export const scenarioDemo: z.ZodType<ScenarioDemo> = z
  .strictObject({
    goLive: boundedArray(z.string().trim().min(1).max(MAX_DEMO_GO_LIVE_LINE), MAX_DEMO_GO_LIVE, {
      message: `at most ${MAX_DEMO_GO_LIVE} lines before going live`
    }).optional(),
    opening: markdown.trim().min(1).optional(),
    sections: boundedArray(demoSection, MAX_DEMO_SECTIONS, {
      min: 1,
      message: `at most ${MAX_DEMO_SECTIONS} sections`,
      refine: {
        check: (sections) => sections.reduce((total, section) => total + section.steps.length, 0) <= MAX_DEMO_STEPS,
        message: `at most ${MAX_DEMO_STEPS} steps in all`
      }
    })
  })
  .refine((demo) => new TextEncoder().encode(JSON.stringify(demo)).length <= MAX_DEMO_BYTES, `must be at most ${MAX_DEMO_BYTES / 1024} KiB`);

const importedScenario = z
  .strictObject({
    title: scenarioTitle,
    jiraKey: jiraKey.optional(),
    linkLabel: z.string().trim().min(1).max(MAX_LINK_LABEL).optional(),
    story: markdown.min(1).optional(),
    background: markdown.optional(),
    acceptanceCriteria: acceptanceCriteria.optional(),
    recipe: scenarioRecipe.optional(),
    // Left out keeps the demo the scenario has; null removes it.
    demo: scenarioDemo.nullable().optional()
  })
  .transform((scenario) => ({
    title: scenario.title,
    jiraKey: scenario.jiraKey ?? null,
    linkLabel: scenario.linkLabel ?? null,
    story: scenario.story,
    background: scenario.background,
    acceptanceCriteria: scenario.acceptanceCriteria,
    recipe: scenario.recipe ?? null,
    demo: scenario.demo
  }));

const importedGroup = z.strictObject({
  title: scenarioTitle,
  jiraKey: jiraKey.optional(),
  scenarios: boundedArray(importedScenario, MAX_SCENARIOS_PER_GROUP, { message: `at most ${MAX_SCENARIOS_PER_GROUP} scenarios in a group` })
});

/** What the team pastes to replace a project's scenarios. */
export const scenarioImportBody = z
  .strictObject({
    groups: boundedArray(importedGroup, MAX_SCENARIO_GROUPS, {
      message: `at most ${MAX_SCENARIO_GROUPS} groups`,
      refine: {
        check: (groups) => groups.reduce((total, group) => total + group.scenarios.length, 0) <= MAX_SCENARIOS_PER_PROJECT,
        message: `at most ${MAX_SCENARIOS_PER_PROJECT} scenarios in all`
      }
    })
  })
  .transform((body) => ({
    groups: body.groups.map((group) => ({ title: group.title, jiraKey: group.jiraKey ?? null, scenarios: group.scenarios }))
  }));

export type ScenarioImportInput = z.output<typeof scenarioImportBody>;

export const updateScenarioBody = z
  .strictObject({
    title: scenarioTitle.optional(),
    jiraKey: jiraKey.nullable().optional(),
    story: markdown.min(1).optional(),
    background: markdown.optional(),
    acceptanceCriteria: acceptanceCriteria.optional(),
    recipe: scenarioRecipe.optional(),
    demo: scenarioDemo.nullable().optional()
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), "nothing to change");

export type UpdateScenarioInput = z.output<typeof updateScenarioBody>;

/** An epic added on the Scenarios page: named, or by its Jira key, whose summary names it when no title is given. */
export const addScenarioGroupBody = z
  .strictObject({ title: scenarioTitle.optional(), jiraKey: jiraKey.optional() })
  .refine((body) => body.title !== undefined || body.jiraKey !== undefined, { message: "give a name or a Jira epic link", path: ["title"] });

export type AddScenarioGroupInput = z.output<typeof addScenarioGroupBody>;

export const renameScenarioGroupBody = z.strictObject({ title: scenarioTitle });

/** A user story added on the Scenarios page, with or without the recipe that sets it up. */
export const addScenarioBody = z.strictObject({
  title: scenarioTitle,
  jiraKey: jiraKey.optional(),
  linkId: z.uuid().optional(),
  story: markdown.min(1),
  background: markdown.optional(),
  acceptanceCriteria: acceptanceCriteria.optional(),
  recipe: scenarioRecipe.optional()
});

export type AddScenarioInput = z.output<typeof addScenarioBody>;

/** The first `max` issues of a failed parse, one to a line with where each is, for a person fixing a pasted file. */
export function issueLines(error: z.ZodError, max = 10): string[] {
  const lines = error.issues.slice(0, max).map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`));
  return error.issues.length > max ? [...lines, `and ${error.issues.length - max} more`] : lines;
}

/** A pod's request to try one of the project's scenarios. */
export const testScenarioBody = z.strictObject({ scenario_id: z.uuid() });
