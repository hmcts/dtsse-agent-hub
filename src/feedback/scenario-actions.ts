import type { z } from "zod";
import { canEditFeedbackScenarios } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import type { PrismaClient } from "../store/prisma.ts";
import type { ActionResult } from "../web/action.ts";
import { text } from "../web/action.ts";
import { jiraLookupFor } from "./jira-lookup-store.ts";
import { jiraKeyFrom, readEpic, readIssue, storyFromJira } from "./jira-source.ts";
import { generateScenariosBody, generationRequest, inputsOf, MAX_STORIES } from "./scenario-generation.ts";
import { listScenarioSecretNames } from "./scenario-run-store.ts";
import { addScenarioGroup, addScenarios, listScenarioGroups, type ScenarioView, scenarioGroupDetails } from "./scenario-store.ts";
import { addScenarioBody, addScenarioGroupBody, issueLines, updateScenarioBody } from "./schemas.ts";
import { feedbackSignInOrigins } from "./settings.ts";
import { getProject } from "./store.ts";

/**
 * What the Scenarios actions do once the deployment has feedback on and the viewer is known: reading the form's fields,
 * asking Jira, and handing the stores what they take. The actions in `app/_actions/feedback.ts` only check the flag,
 * re-read the viewer, call these and revalidate.
 */

const JIRA_LINK_ERROR = "That is not a Jira link or key. Use a link such as https://hmcts.atlassian.net/browse/HDPI-123, or a key such as HDPI-123.";

/** The strings of an argument that should be a list of them; anything else in it, or anything else at all, is dropped. */
export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** `value` as JSON, or a 400 saying what is wrong with it, for text a person pasted or typed. */
export function jsonText(value: unknown, field: string): unknown {
  if (typeof value !== "string") {
    throw new HttpError(400, `${field}: must be JSON text`);
  }
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new HttpError(400, `${field}: that is not valid JSON (${error instanceof Error ? error.message : "unreadable"})`);
  }
}

/** Parses against a schema, refusing with every issue (up to ten) one to a line rather than the first alone. */
export function parseLines<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HttpError(400, issueLines(result.error).join("\n"));
  }
  return result.data;
}

/** One story as the Assistant is given it: heading, link, background, text and acceptance criteria. */
function storyBlock(story: ScenarioView): string {
  const key = story.jiraKey === null ? "" : ` (${story.jiraKey})`;
  const background = story.background === "" ? [] : [`Background:\n${story.background}`];
  const criteria = story.acceptanceCriteria.map((criterion) => `#### ${criterion.title}\n${criterion.gherkin}`);
  return [`### ${story.title}${key}`, `Link: ${story.linkLabel}`, ...background, story.story, ...criteria].join("\n\n");
}

/**
 * The stories of one epic that have no set-up, as the text a generation is given and the epic it is scoped to. A story
 * is included whole or not at all: those that fit in `MAX_STORIES` are included, and the rest counted as `omitted` for
 * the team to generate next.
 */
async function storiesWithoutSetUp(
  db: PrismaClient,
  viewerOid: string,
  projectId: string,
  groupId: string
): Promise<{ stories: string; omitted: number; epic: { title: string; jiraKey?: string } } | { error: string }> {
  const group = (await listScenarioGroups(db, viewerOid, projectId)).find((candidate) => candidate.id === groupId);
  if (group === undefined) {
    return { error: "that epic is not in this project" };
  }
  const blocks = group.scenarios.filter((scenario) => scenario.recipe === null).map(storyBlock);
  if (blocks.length === 0) {
    return { error: "every story in that epic already has a set-up" };
  }
  const included: string[] = [];
  let length = 0;
  for (const block of blocks) {
    const next = length + block.length + (included.length === 0 ? 0 : 2);
    if (next <= MAX_STORIES) {
      included.push(block);
      length = next;
    }
  }
  if (included.length === 0) {
    return { error: "every story in that epic without a set-up is too long to include; shorten one, then generate again" };
  }
  return {
    stories: included.join("\n\n"),
    omitted: blocks.length - included.length,
    epic: { title: group.title, ...(group.jiraKey === null ? {} : { jiraKey: group.jiraKey }) }
  };
}

export interface StoriesAdded {
  added: number;
  skipped: number;
  /** Stories that were new but would not fit in the epic or the project, which the team can import again after making room. */
  left: number;
  truncated: boolean;
}

/** Reads an epic's stories from Jira as the viewer and adds those the project does not have to the epic, as many as fit. */
async function importStories(db: PrismaClient, viewerOid: string, groupId: string, key: string): Promise<ActionResult<StoriesAdded>> {
  const epic = await readEpic(jiraLookupFor(db, viewerOid), key);
  if (!epic.ok) {
    return { ok: false, error: epic.error };
  }
  const counts = await addScenarios(db, viewerOid, groupId, epic.value.stories.map(storyFromJira), { partial: true });
  return { ok: true, ...counts, truncated: epic.value.truncated === true };
}

/** The Jira key a typed link or key names: none when nothing was typed, or the error to show when it is not one. */
function epicKeyFrom(jira: unknown): { key: string | undefined } | { error: string } {
  const link = typeof jira === "string" ? jira.trim() : "";
  if (link === "") {
    return { key: undefined };
  }
  const key = jiraKeyFrom(link);
  return key === null ? { error: JIRA_LINK_ERROR } : { key };
}

/**
 * Adds an epic, named or by its Jira link or key; a key with no name takes the epic's summary, and with
 * `importStories` the stories that fit are added in the same transaction. Nothing is added when Jira cannot be read.
 */
export async function addEpic(
  db: PrismaClient,
  viewerOid: string,
  input: { projectId: unknown; title: unknown; jira: unknown; importStories: unknown }
): Promise<ActionResult<{ id: string; imported: StoriesAdded | null }>> {
  const projectId = text(input.projectId);
  const parsedKey = epicKeyFrom(input.jira);
  if ("error" in parsedKey) {
    return { ok: false, error: parsedKey.error };
  }
  const { key } = parsedKey;
  const typed = typeof input.title === "string" && input.title.trim() !== "" ? input.title : undefined;
  const body = parseLines(addScenarioGroupBody, { ...(typed === undefined ? {} : { title: typed }), ...(key === undefined ? {} : { jiraKey: key }) });
  const wantStories = key !== undefined && input.importStories === true;
  const read = key !== undefined && (wantStories || body.title === undefined) ? await readEpic(jiraLookupFor(db, viewerOid), key) : null;
  if (read !== null && !read.ok) {
    return { ok: false, error: read.error };
  }
  const epic = read?.ok ? read.value : null;
  const stories = wantStories && epic !== null ? epic.stories.map(storyFromJira) : [];
  const { id, ...counts } = await addScenarioGroup(db, viewerOid, projectId, { ...body, title: (body.title ?? epic?.summary) as string }, stories);
  return { ok: true, id, imported: wantStories ? { ...counts, truncated: epic?.truncated === true } : null };
}

/** Adds the stories of an epic that has a Jira key which the project does not have yet; it can be run again. */
export async function importEpicStories(db: PrismaClient, viewerOid: string, input: { groupId: unknown }): Promise<ActionResult<StoriesAdded>> {
  const groupId = text(input.groupId);
  const group = await scenarioGroupDetails(db, viewerOid, groupId);
  if (group.jiraKey === null) {
    return { ok: false, error: "that epic has no Jira key to import stories from" };
  }
  return await importStories(db, viewerOid, groupId, group.jiraKey);
}

export interface FetchedStory {
  jiraKey: string;
  title: string;
  story: string;
  acceptanceCriteria: { title: string; gherkin: string }[];
  /** The epic the story is under in Jira, to choose it in the form when the project has it. */
  epicKey: string | null;
}

/** Reads a Jira story from a link or key as the viewer, for the form to fill in; nothing is written. */
export async function fetchStory(
  db: PrismaClient,
  viewerOid: string,
  input: { projectId: unknown; jira: unknown }
): Promise<ActionResult<{ story: FetchedStory }>> {
  const project = await getProject(db, viewerOid, text(input.projectId));
  if (!canEditFeedbackScenarios(project.access)) {
    throw new HttpError(403, "only the project's team can change its scenarios");
  }
  const key = typeof input.jira === "string" ? jiraKeyFrom(input.jira) : null;
  if (key === null) {
    return { ok: false, error: JIRA_LINK_ERROR };
  }
  const issue = await readIssue(jiraLookupFor(db, viewerOid), key);
  if (!issue.ok) {
    return { ok: false, error: issue.error };
  }
  const { title, story, acceptanceCriteria } = storyFromJira(issue.value);
  return { ok: true, story: { jiraKey: key, title, story, acceptanceCriteria: acceptanceCriteria ?? [], epicKey: issue.value.parent_key } };
}

/** What the add-story form holds as the fields the schema takes: JSON text parsed, blank fields left out and a Jira link made a key. */
function scenarioFromForm(scenario: unknown): Record<string, unknown> {
  const raw = typeof scenario === "object" && scenario !== null ? { ...(scenario as Record<string, unknown>) } : {};
  for (const field of ["recipe", "acceptanceCriteria"]) {
    if (typeof raw[field] === "string") {
      raw[field] = (raw[field] as string).trim() === "" ? undefined : jsonText(raw[field], field);
    }
  }
  for (const field of ["jiraKey", "linkId", "background"]) {
    if (raw[field] === "") {
      raw[field] = undefined;
    }
  }
  if (typeof raw.jiraKey === "string") {
    const key = jiraKeyFrom(raw.jiraKey);
    if (key === null) {
      throw new HttpError(400, "jiraKey: that is not a Jira link or key");
    }
    raw.jiraKey = key;
  }
  return raw;
}

/** Adds one story to an epic, with whatever recipe, background and criteria it is given; a Jira key already in the project is refused. */
export async function addScenario(db: PrismaClient, viewerOid: string, input: { groupId: unknown; scenario: unknown }): Promise<ActionResult> {
  const body = parseLines(addScenarioBody, scenarioFromForm(input.scenario));
  const { added } = await addScenarios(db, viewerOid, text(input.groupId), [body]);
  if (added === 0) {
    return { ok: false, error: `${body.jiraKey} is already a story in this project` };
  }
  return { ok: true };
}

/** A scenario patch as the editor holds it: `recipe` and `acceptanceCriteria` may be JSON text. */
export function scenarioPatchFrom(patch: unknown): z.output<typeof updateScenarioBody> {
  const raw = typeof patch === "object" && patch !== null ? { ...(patch as Record<string, unknown>) } : {};
  for (const field of ["recipe", "acceptanceCriteria"]) {
    if (typeof raw[field] === "string") {
      raw[field] = jsonText(raw[field], field);
    }
  }
  return parseLines(updateScenarioBody, raw);
}

/** What a generation form gives, or the stories of the epic it is scoped to, as the fields `generateScenariosBody` takes. */
function generationFields(
  input: { jiraKeys: unknown; stories: unknown; linkLabel?: unknown; sources?: unknown },
  scoped: { stories: string; epic: { title: string; jiraKey?: string } } | null
): Record<string, unknown> {
  const pasted = typeof input.stories === "string" ? input.stories : "";
  return {
    jiraKeys: strings(input.jiraKeys),
    stories: scoped === null ? pasted : scoped.stories,
    ...(typeof input.linkLabel === "string" && input.linkLabel.trim() !== "" ? { linkLabel: input.linkLabel } : {}),
    sources: strings(input.sources),
    ...(scoped === null ? {} : { epic: scoped.epic })
  };
}

export interface PreparedGeneration {
  projectId: string;
  request: { product: string; title: string; body: string };
  inputs: ReturnType<typeof inputsOf>;
  omitted: number;
}

/**
 * Checks a generation form against the project and writes the message the Assistant is given, or says why it cannot be
 * done: scoped to an epic, its stories with no set-up are the stories given.
 */
export async function prepareGeneration(
  db: PrismaClient,
  viewerOid: string,
  input: { projectId: unknown; jiraKeys: unknown; stories: unknown; linkLabel?: unknown; sources?: unknown; groupId?: unknown }
): Promise<{ ok: true; prepared: PreparedGeneration } | { ok: false; error: string }> {
  const projectId = text(input.projectId);
  const groupId = typeof input.groupId === "string" ? input.groupId : "";
  const scoped = groupId === "" ? null : await storiesWithoutSetUp(db, viewerOid, projectId, groupId);
  if (scoped !== null && "error" in scoped) {
    return { ok: false, error: scoped.error };
  }
  const body = parseLines(generateScenariosBody, generationFields(input, scoped));
  const project = await getProject(db, viewerOid, projectId);
  if (!canEditFeedbackScenarios(project.access)) {
    throw new HttpError(403, "only the project's team can write its scenarios");
  }
  if (project.archivedAt !== null) {
    throw new HttpError(409, "that project is archived");
  }
  const links = project.links.filter((link) => link.revokedAt === null).map((link) => ({ label: link.label, origin: link.origin }));
  if (body.linkLabel !== null && !links.some((link) => link.label === body.linkLabel)) {
    return { ok: false, error: `linkLabel: no live link is labelled "${body.linkLabel}"` };
  }
  const request = generationRequest({
    projectId: project.id,
    projectName: project.name,
    links,
    signInOrigins: feedbackSignInOrigins(),
    secretNames: await listScenarioSecretNames(db, viewerOid, project.id),
    input: body,
    now: new Date()
  });
  if ("error" in request) {
    return { ok: false, error: request.error };
  }
  return { ok: true, prepared: { projectId: project.id, request, inputs: inputsOf(body), omitted: scoped?.omitted ?? 0 } };
}
