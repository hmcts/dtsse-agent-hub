import type { z } from "zod";
import { canEditFeedbackScenarios } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import type { PrismaClient } from "../store/prisma.ts";
import type { ActionResult } from "../web/action.ts";
import { text } from "../web/action.ts";
import { jiraLookupFor } from "./jira-lookup-store.ts";
import { jiraKeyFrom, readEpic, readEpicFirstPage, readIssue, storyFromJira } from "./jira-source.ts";
import { nameableLink } from "./scenario-export.ts";
import { generateScenariosBody, generationRequest, inputsOf } from "./scenario-generation.ts";
import { listScenarioSecretNames } from "./scenario-run-store.ts";
import { addScenarioGroup, addScenarios, listScenarioGroups, refreshScenarios, scenarioGroupDetails } from "./scenario-store.ts";
import { addScenarioBody, addScenarioGroupBody, issueLines, updateScenarioBody } from "./schemas.ts";
import { feedbackSignInOrigins } from "./settings.ts";
import { effectiveSignInOrigins } from "./sign-in-origins.ts";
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

/**
 * The epic a generation is scoped to, with the stories it writes set-ups for, which the Assistant reads from the project:
 * those with no set-up, or every story when `rewrite` is set.
 */
async function epicToWrite(
  db: PrismaClient,
  viewerOid: string,
  projectId: string,
  groupId: string,
  liveLinks: readonly { id: string; label: string }[],
  rewrite: boolean
): Promise<{ epic: { title: string; jiraKey?: string; stories: { title: string; jiraKey?: string; linkLabel?: string }[] } } | { error: string }> {
  const group = (await listScenarioGroups(db, viewerOid, projectId)).find((candidate) => candidate.id === groupId);
  if (group === undefined) {
    return { error: "that epic is not in this project" };
  }
  const stories = group.scenarios
    .filter((scenario) => rewrite || scenario.recipe === null)
    .map((scenario) => ({
      title: scenario.title,
      ...(scenario.jiraKey === null ? {} : { jiraKey: scenario.jiraKey }),
      ...(nameableLink(scenario, liveLinks) ? { linkLabel: scenario.linkLabel } : {})
    }));
  if (stories.length === 0) {
    return { error: rewrite ? "that epic has no stories" : "every story in that epic already has a set-up" };
  }
  return { epic: { title: group.title, ...(group.jiraKey === null ? {} : { jiraKey: group.jiraKey }), stories } };
}

export interface StoriesAdded {
  added: number;
  /** Stories already in the epic that Jira had changed; always 0 for a new epic. */
  updated: number;
  /** Stories left alone because another epic of the project has their key. */
  skipped: number;
  /** Stories that were new but would not fit in the epic or the project, which the team can import again after making room. */
  left: number;
  truncated: boolean;
  /** Jira could not be read for the rest of the epic's stories, so importing again would add them. */
  incomplete: boolean;
}

/** Reads an epic's stories from Jira as the viewer, refreshes those already in the epic and adds the new ones, as many as fit. */
async function importStories(db: PrismaClient, viewerOid: string, groupId: string, key: string): Promise<ActionResult<StoriesAdded>> {
  const epic = await readEpic(jiraLookupFor(db, viewerOid), key);
  if (!epic.ok) {
    return { ok: false, error: epic.error };
  }
  const counts = await refreshScenarios(db, viewerOid, groupId, epic.value.stories.map(storyFromJira));
  return { ok: true, ...counts, truncated: epic.value.truncated === true, incomplete: epic.value.incomplete === true };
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
  const read =
    key !== undefined && (wantStories || body.title === undefined)
      ? await (wantStories ? readEpic : readEpicFirstPage)(jiraLookupFor(db, viewerOid), key)
      : null;
  if (read !== null && !read.ok) {
    return { ok: false, error: read.error };
  }
  const epic = read?.ok ? read.value : null;
  const stories = wantStories && epic !== null ? epic.stories.map(storyFromJira) : [];
  const { id, ...counts } = await addScenarioGroup(db, viewerOid, projectId, { ...body, title: (body.title ?? epic?.summary) as string }, stories);
  return { ok: true, id, imported: wantStories ? { updated: 0, ...counts, truncated: epic?.truncated === true, incomplete: epic?.incomplete === true } : null };
}

/** Brings the stories of an epic that has a Jira key up to date with Jira, adding new ones; it can be run again. */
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

/** A scenario patch as the editor holds it: `recipe`, `acceptanceCriteria` and `demo` may be JSON text. */
export function scenarioPatchFrom(patch: unknown): z.output<typeof updateScenarioBody> {
  const raw = typeof patch === "object" && patch !== null ? { ...(patch as Record<string, unknown>) } : {};
  for (const field of ["recipe", "acceptanceCriteria", "demo"]) {
    if (typeof raw[field] === "string") {
      raw[field] = jsonText(raw[field], field);
    }
  }
  return parseLines(updateScenarioBody, raw);
}

/** What a generation form gives, or the stories of the epic it is scoped to, as the fields `generateScenariosBody` takes. */
function generationFields(
  input: { jiraKeys: unknown; stories: unknown; linkLabel?: unknown; sources?: unknown },
  scoped: { epic: { title: string; jiraKey?: string; stories: { title: string; jiraKey?: string; linkLabel?: string }[] } } | null,
  rewrite: boolean
): Record<string, unknown> {
  const pasted = typeof input.stories === "string" ? input.stories : "";
  return {
    jiraKeys: strings(input.jiraKeys),
    stories: scoped === null ? pasted : "",
    ...(typeof input.linkLabel === "string" && input.linkLabel.trim() !== "" ? { linkLabel: input.linkLabel } : {}),
    sources: strings(input.sources),
    ...(scoped === null ? {} : { epic: { ...scoped.epic, rewrite } })
  };
}

export interface PreparedGeneration {
  projectId: string;
  request: { product: string; title: string; body: string };
  inputs: ReturnType<typeof inputsOf>;
}

/**
 * Checks a generation form against the project and writes the message the Assistant is given, or says why it cannot be
 * done: scoped to an epic, the stories to write set-ups for are named (those with none, or all of them with `rewrite`)
 * and the Assistant reads them from the project.
 */
export async function prepareGeneration(
  db: PrismaClient,
  viewerOid: string,
  input: { projectId: unknown; jiraKeys: unknown; stories: unknown; linkLabel?: unknown; sources?: unknown; groupId?: unknown; rewrite?: unknown }
): Promise<{ ok: true; prepared: PreparedGeneration } | { ok: false; error: string }> {
  const projectId = text(input.projectId);
  const groupId = typeof input.groupId === "string" ? input.groupId : "";
  if (input.rewrite !== undefined && typeof input.rewrite !== "boolean") {
    throw new HttpError(400, "rewrite: must be true or false");
  }
  const rewrite = input.rewrite === true;
  if (rewrite && groupId === "") {
    throw new HttpError(400, "rewrite: needs an epic");
  }
  const project = await getProject(db, viewerOid, projectId);
  const links = project.links.filter((link) => link.revokedAt === null);
  const scoped = groupId === "" ? null : await epicToWrite(db, viewerOid, projectId, groupId, links, rewrite);
  if (scoped !== null && "error" in scoped) {
    return { ok: false, error: scoped.error };
  }
  const body = parseLines(generateScenariosBody, generationFields(input, scoped, rewrite));
  if (!canEditFeedbackScenarios(project.access)) {
    throw new HttpError(403, "only the project's team can write its scenarios");
  }
  if (project.archivedAt !== null) {
    throw new HttpError(409, "that project is archived");
  }
  const liveLinks = links.map((link) => ({ label: link.label, origin: link.origin }));
  if (body.linkLabel !== null && !liveLinks.some((link) => link.label === body.linkLabel)) {
    return { ok: false, error: `linkLabel: no live link is labelled "${body.linkLabel}"` };
  }
  const request = generationRequest({
    projectId: project.id,
    projectName: project.name,
    links: liveLinks,
    signInOrigins: effectiveSignInOrigins(project.signInOrigins, feedbackSignInOrigins()),
    secretNames: await listScenarioSecretNames(db, viewerOid, project.id),
    input: body,
    now: new Date()
  });
  if ("error" in request) {
    return { ok: false, error: request.error };
  }
  return { ok: true, prepared: { projectId: project.id, request, inputs: inputsOf(body) } };
}
