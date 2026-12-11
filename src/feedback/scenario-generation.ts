import { z } from "zod";
import { boundedArray } from "../agent-api/bounded-array.ts";
import { DEFAULT_PRODUCT } from "../assistant/products.ts";
import { MAX_BODY } from "../messages/limits.ts";
import { ukLongDate } from "../web/format.ts";
import { jiraKey } from "./jira-key.ts";
import { MAX_SCENARIO_TITLE, MAX_SCENARIOS_PER_GROUP } from "./limits.ts";

/**
 * Writing a project's scenarios with the Assistant: the team gives it Jira epics and pasted stories, and starts a
 * conversation whose first message hands it the project, its links, what a recipe may sign in to and the stories, and
 * asks it to write a scenario for each story, push them with the pod's CLI and try every one. Pure, so the message a
 * click sends is unit-tested; `generateFeedbackScenarios` sends it.
 */

export const MAX_JIRA_KEYS = 10;
export const MAX_SOURCES = 20;
export const MAX_SOURCE_NAME = 200;
const MAX_LABEL = 80;

/**
 * Most characters of pasted stories one generation takes. The first message is at most `MAX_BODY` characters, and the
 * stories share it with the instructions, so a larger paste is refused rather than silently cut: the team splits it.
 */
export const MAX_STORIES = 18_000;

const jiraKeys = boundedArray(jiraKey, MAX_JIRA_KEYS, {
  message: `at most ${MAX_JIRA_KEYS} Jira keys`
}).default([]);

/** A story to write a set-up for, named by its Jira key or else its title, and the link it is tried on. */
const setUpStory = z.strictObject({ title: z.string().min(1).max(MAX_SCENARIO_TITLE), jiraKey: jiraKey.optional(), linkLabel: z.string().optional() });

/**
 * The epic whose stories a generation writes set-ups for: those without one, or all of them when `rewrite` is set. The pod
 * reads their text from the project.
 */
const epicScope = z.strictObject({
  title: z.string().trim().min(1).max(MAX_SOURCE_NAME),
  jiraKey: jiraKey.optional(),
  rewrite: z.boolean().default(false),
  stories: boundedArray(setUpStory, MAX_SCENARIOS_PER_GROUP, {
    message: `at most ${MAX_SCENARIOS_PER_GROUP} stories`,
    refine: { check: (stories) => stories.length > 0, message: "the epic has no stories to write set-ups for" }
  })
});

/** What the team gives a generation. At least one of the epics and the stories is needed. */
export const generateScenariosBody = z
  .strictObject({
    jiraKeys,
    stories: z
      .string()
      .max(MAX_STORIES, `must be at most ${MAX_STORIES.toLocaleString("en-GB")} characters; generate from part of it at a time`)
      .default(""),
    linkLabel: z.string().trim().min(1).max(MAX_LABEL).optional(),
    sources: boundedArray(z.string().trim().min(1).max(MAX_SOURCE_NAME), MAX_SOURCES, { message: `at most ${MAX_SOURCES} file names` }).default([]),
    epic: epicScope.optional()
  })
  .refine((body) => body.jiraKeys.length > 0 || body.stories.trim() !== "" || body.epic !== undefined, {
    message: "give at least one Jira epic key or some stories",
    path: ["stories"]
  })
  .transform((body) => ({
    jiraKeys: [...new Set(body.jiraKeys)],
    stories: body.stories.trim(),
    linkLabel: body.linkLabel ?? null,
    sources: body.sources,
    epic:
      body.epic === undefined
        ? null
        : {
            title: body.epic.title,
            jiraKey: body.epic.jiraKey ?? null,
            rewrite: body.epic.rewrite,
            stories: body.epic.stories.map((story) => ({ title: story.title, jiraKey: story.jiraKey ?? null, linkLabel: story.linkLabel ?? null }))
          }
  }));

export type GenerateScenariosInput = z.output<typeof generateScenariosBody>;

/** What a generation row keeps of its input: enough to say, on the Scenarios page, what it was asked to write. */
export interface GenerationInputs {
  jiraKeys: string[];
  sources: string[];
  linkLabel: string | null;
}

export function inputsOf(input: GenerateScenariosInput): GenerationInputs {
  const epicKey = input.epic?.jiraKey;
  return {
    jiraKeys: epicKey === undefined || epicKey === null || input.jiraKeys.includes(epicKey) ? input.jiraKeys : [...input.jiraKeys, epicKey],
    sources: input.sources,
    linkLabel: input.linkLabel
  };
}

/** Jira keys typed or pasted as a list separated by commas, spaces or lines, without repeats; `invalid` are the entries that are not keys. */
export function parseJiraKeys(text: string): { keys: string[]; invalid: string[] } {
  const keys: string[] = [];
  const invalid: string[] = [];
  for (const entry of text.split(/[\s,;]+/).filter((item) => item !== "")) {
    const key = entry.toUpperCase();
    if (!jiraKey.safeParse(key).success) {
      invalid.push(entry);
    } else if (!keys.includes(key)) {
      keys.push(key);
    }
  }
  return { keys, invalid };
}

export interface GenerationLink {
  label: string;
  /** The prototype's origin, which `{{target}}` is. */
  origin: string;
}

export interface GenerationRequestInput {
  projectId: string;
  projectName: string;
  /** The project's live links. */
  links: readonly GenerationLink[];
  signInOrigins: readonly string[];
  secretNames: readonly string[];
  input: GenerateScenariosInput;
  now: Date;
}

function list(items: readonly string[], none: string): string {
  return items.length === 0 ? none : items.map((item) => `- ${item}`).join("\n");
}

function linksSection(links: readonly GenerationLink[], linkLabel: string | null): string {
  const lines = list(
    links.map((link) => `${link.label}: ${link.origin}`),
    "(none: the project has no live link, so scenarios cannot be tried until the team adds one)"
  );
  let which = "";
  if (linkLabel !== null) {
    which = `\nWrite every scenario for the link "${linkLabel}": set "linkLabel": ${JSON.stringify(linkLabel)} on each.`;
  } else if (links.length > 1) {
    which = '\nA scenario says which link it is for with "linkLabel"; one without it is tried on the first.';
  }
  return `The prototype's links (\`{{target}}\` in a recipe is the link's origin):\n${lines}${which}`;
}

type EpicScope = NonNullable<GenerateScenariosInput["epic"]>;

function storyLine(story: EpicScope["stories"][number], withLink: boolean): string {
  const link = withLink && story.linkLabel !== null ? ` (link: ${story.linkLabel})` : "";
  return `- ${story.jiraKey ?? story.title}${link}`;
}

/**
 * The epic's request names its stories and does not quote them: the project holds their text and the pod reads it with
 * `get`. Only the first `shown` are listed; when that is not all of them, the Assistant is told to find the rest itself.
 */
function epicSection(epic: EpicScope, projectId: string, withLink: boolean, shown: number): string {
  const key = epic.jiraKey === null ? "" : `, Jira key ${epic.jiraKey}`;
  const identity = epic.jiraKey === null ? "" : `, "jiraKey": ${JSON.stringify(epic.jiraKey)}`;
  const listed = epic.stories.slice(0, shown).map((story) => storyLine(story, withLink));
  const all = shown >= epic.stories.length;
  const rest = epic.rewrite
    ? "Run `get` and do every story in that epic, whether or not it is listed here."
    : "Run `get` and do every story in that epic that has no `recipe`, whether or not it is listed here.";
  const heading = epic.rewrite ? "These stories are to be written again, whether or not they have a set-up" : "These stories have no set-up yet";
  const stories = all
    ? `${heading}:\n${listed.join("\n")}`
    : `${listed.length === 0 ? "" : `${heading} (the list is not complete):\n${listed.join("\n")}\n\n`}${rest}`;
  const replace = epic.rewrite
    ? ' Some of these stories already have a "recipe": write a new one for each and replace the existing recipe with it, pushing the story under its same "title" and "jiraKey" so that it is updated and not added again. Do not keep the old recipe unless it is still right.'
    : "";
  return `Write the set-ups for ${epic.rewrite ? "every story" : "the stories"} under the epic "${epic.title}"${key} in project ${projectId}${epic.rewrite ? "" : " that have none yet"}. The project already holds each story's text: run \`scripts/agent-hub feedback scenarios get ${projectId}\`, and for each story below read its "story", "background" and "acceptanceCriteria" from the group ${JSON.stringify(epic.title)} in that output. A scenario without a "recipe" there has no set-up.${replace} Do not add or remove stories: write the recipe for each one, in a group \`{"title": ${JSON.stringify(epic.title)}${identity}}\`, with each scenario carrying only its "title", "jiraKey" (when it has one) and the "recipe" you write, copied exactly as \`get\` gives them so that the push fills the existing scenario in rather than adding another. Leave out "story", "background", "acceptanceCriteria" and "linkLabel": the project keeps what it has for them, and a story's words are not yours to change. A story's Background is the state its recipe sets up, and its "linkLabel" is the prototype link it is tried on, whose origin is {{target}} in that recipe.\n\n${stories}`;
}

function sourcesSection(input: GenerateScenariosInput): string {
  const parts: string[] = [];
  if (input.jiraKeys.length > 0) {
    parts.push(
      `Jira epics: ${input.jiraKeys.join(", ")}. Read each epic and the stories under it with \`TWG_AGENT_DEFAULTS=1 twg\`. Write one group per epic, titled after the epic and carrying its key as "jiraKey", and one scenario per story under it, carrying the story's key.`
    );
  }
  if (input.stories !== "") {
    const from = input.sources.length === 0 ? "" : ` (from ${input.sources.join(", ")})`;
    parts.push(
      `Stories I have pasted${from}, as Gherkin or Markdown. Write one scenario for each story (each "Rule:" or story heading); a "Background:" belongs in the scenario's recipe, as the steps that set the case up. Group them as they are grouped, or by their feature or epic when they are not.\n\n<stories>\n${input.stories}\n</stories>`
    );
  }
  return parts.join("\n\n");
}

const RULES = [
  "How to write them:",
  "- Read the feedback-scenarios skill first. It has the recipe format, every step, action and capture, and a worked example.",
  "- A scenario is a user story and the recipe that sets a case up to the point the story begins. A reviewer is dropped at the recipe's `start` page, signed in as the user the recipe made, to try the story by hand. So each recipe sets up the Background and then starts at the page the story's first step is on, never on a page the story itself reaches.",
  "- Prefer a fresh user for each run: make the sign-in with `{{uuid}}` in the email, so two runs never meet.",
  "- Where the prototype's code is in the workspace (look in `apps/` for a repo that matches the prototype, its routes and forms), read it for the real URLs, field names and ids rather than guessing them. Use stable selectors: `#id`, `[name=…]` or the button's own text.",
  "- Never write a secret's value into a recipe: name it as `{{secret:<name>}}`. Never ask me for one in the chat.",
  "",
  "How to finish:",
  '- Put every scenario in one file shaped as `{"groups":[…]}` and push it with `scripts/agent-hub feedback scenarios put <project id> <file>`. A refusal lists what is wrong; fix the file and push again. `scripts/agent-hub feedback scenarios get <project id>` prints the current set as that file (a story with no set-up yet has no recipe), to change and push back. A push writes what is in your file into the project, matching groups and scenarios by Jira key or title; anything you leave out is kept, and nothing is deleted.',
  "- Test every scenario with `scripts/agent-hub feedback scenarios test <project id>`, and fix and push again until each passes or you can see it cannot.",
  "- End by telling me, in plain language, which stories you could not script and why (a page needs a sign-in the hub does not allow, a step needs data you cannot create, the story is not in the prototype), and which scenarios still fail."
].join("\n");

function body(input: GenerationRequestInput, shown: number): string {
  const { projectId, projectName, links, signInOrigins, secretNames } = input;
  return [
    `I'm writing the test scenarios for the prototype "${projectName}", which I share with reviewers through the agent hub's feedback projects. Its project id is ${projectId}.`,
    "",
    input.input.epic === null
      ? "Please write them from the stories below, push them to the project with the agent-hub CLI, and try every one."
      : `Please write them for the epic's stories that you read with \`get\`${shown === 0 ? "" : " (listed below)"}, push them to the project with the agent-hub CLI, and try every one.`,
    "",
    input.input.epic === null ? sourcesSection(input.input) : epicSection(input.input.epic, projectId, links.length > 1, shown),
    "",
    linksSection(links, input.input.linkLabel),
    "",
    `Sign-in services a recipe may use as \`{{signIn:<host[:port]>}}\`, which the hub allows (the host is the part after https://, with its port if it has one):\n${list(
      signInOrigins,
      "(none are configured, so a recipe can only sign in through the prototype itself)"
    )}\nA sign-in service that is not listed cannot be reached from a recipe; say so in your report, and that the project's owner can add it under Settings, Allowed sign-in URLs, rather than working round it.`,
    "",
    `Secrets the project holds, for \`{{secret:<name>}}\` (names only; their values are not shown to anyone):\n${list(secretNames, "(none)")}`,
    "",
    RULES
  ].join("\n");
}

/**
 * What `startConversation` is sent to write scenarios for a project: the default product, since a project is not one of
 * the Assistant's products, and a title naming the project and the day. An epic's stories are listed as many as fit the
 * message limit, and the Assistant is sent to `get` for any that do not; refused with `error` when the instructions
 * alone would not fit.
 */
export function generationRequest(input: GenerationRequestInput): { product: string; title: string; body: string } | { error: string } {
  const stories = input.input.epic?.stories ?? [];
  let shown = stories.length;
  let text = body(input, shown);
  if (text.length > MAX_BODY && input.input.epic !== null) {
    const lines = stories.map((story) => storyLine(story, input.links.length > 1));
    // What is left once the partial list's header, separators and intro are counted, and the first line is taken out of them.
    let room = MAX_BODY - body(input, 1).length + (lines[0]?.length ?? 0);
    shown = 0;
    for (const line of lines) {
      room -= line.length + (shown === 0 ? 0 : 1);
      if (room < 0) {
        break;
      }
      shown += 1;
    }
    text = body(input, shown);
  }
  if (text.length > MAX_BODY) {
    return {
      error:
        input.input.epic === null
          ? "the stories and the project's links and secrets are too long for one message; generate from fewer stories at a time"
          : "the project's links and secrets are too long for one message; remove unused secrets or links and try again"
    };
  }
  return { product: DEFAULT_PRODUCT, title: `Write scenarios: ${input.projectName}, ${ukLongDate(input.now)}`, body: text };
}
