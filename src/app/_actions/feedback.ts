"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { canEditFeedbackScenarios } from "@/access/rules";
import { HttpError, parse } from "@/agent-api/http";
import { deleteConversation, startConversation } from "@/app/_actions/assistant";
import { jiraLookupFor } from "@/feedback/jira-lookup-store";
import { jiraKeyFrom, readEpic, readIssue, storyFromJira } from "@/feedback/jira-source";
import { markMentionsSeen } from "@/feedback/mention-store";
import { markProjectSeen, pinProject } from "@/feedback/nav-store";
import { type ProbeOutcome, probeTarget } from "@/feedback/probe";
import { checkTheme, isRefineMode, MAX_THEME, refinementRequest } from "@/feedback/refinement";
import { recordRefinement, refinableThreads, setThreadsTheme } from "@/feedback/refinement-store";
import { generateScenariosBody, generationRequest, inputsOf, MAX_STORIES } from "@/feedback/scenario-generation";
import { recordGeneration } from "@/feedback/scenario-generation-store";
import { changeScenarioSecret, listScenarioSecretNames, recordScenarioTest, scenarioForTest } from "@/feedback/scenario-run-store";
import { scenarioSecretBody, scenarioSecretNameBody } from "@/feedback/scenario-secrets";
import {
  addScenarioGroup,
  addScenarios,
  deleteScenario,
  deleteScenarioGroup,
  listScenarioGroups,
  moveScenario,
  moveScenarioGroup,
  renameScenarioGroup,
  replaceScenarios,
  scenarioGroupDetails,
  updateScenario
} from "@/feedback/scenario-store";
import { type ScenarioTestResult, testScenario } from "@/feedback/scenario-test";
import {
  addScenarioBody,
  addScenarioGroupBody,
  createFeedbackProjectBody,
  type FeedbackLinkInput,
  feedbackLinkBody,
  feedbackMembersBody,
  feedbackReplyBody,
  feedbackSettingsBody,
  issueLines,
  renameScenarioGroupBody,
  scenarioImportBody,
  updateScenarioBody
} from "@/feedback/schemas";
import { feedbackEnabled, feedbackSignInOrigins } from "@/feedback/settings";
import {
  addLink,
  archiveProject,
  createProject,
  type FeedbackLinkView,
  type FeedbackPerson,
  type FeedbackProjectView,
  getProject,
  revokeLink,
  rotateLink,
  setMembers,
  updateSettings
} from "@/feedback/store";
import { checkTargetUrl, publicAddresses } from "@/feedback/targets";
import { type FeedbackCommentView, type FeedbackThreadView, listThreads, patchThread, replyToThread } from "@/feedback/thread-store";
import { prisma } from "@/store/prisma";
import { requireViewer } from "@/viewer/current";
import { type ActionResult, runAction, text } from "@/web/action";

/**
 * The team's side of prototype feedback: setting a project up, its links, team and settings, and replying to and
 * resolving its threads. Each re-reads the viewer; who may do which is the stores', through `src/access/rules.ts`.
 * Every write revalidates the feedback pages, which read it back.
 */

const OFF: { ok: false; error: string } = { ok: false, error: "prototype feedback is not available on this deployment" };

const PAGES = "/assistant/feedback";

/** Refuses a link to anywhere no link may point, as the proxy would refuse to fetch it. */
async function publicLinks(links: readonly FeedbackLinkInput[]): Promise<void> {
  for (const [index, link] of links.entries()) {
    const checked = checkTargetUrl(link.targetUrl);
    if (!checked.ok) {
      throw new HttpError(400, `links.${index}.url: ${checked.reason}`);
    }
    if ((await publicAddresses(checked.hostname)).length === 0) {
      throw new HttpError(400, `links.${index}.url: must be on the public internet`);
    }
  }
}

export async function createFeedbackProject(input: unknown): Promise<ActionResult<{ project: FeedbackProjectView }>> {
  return await runAction<{ project: FeedbackProjectView }>("create feedback project", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const body = parse(createFeedbackProjectBody, input);
    await publicLinks(body.links);
    const project = await createProject(prisma, viewer.oid, body);
    revalidatePath("/assistant", "layout");
    return { ok: true, project };
  });
}

export async function addFeedbackLink(input: { projectId: unknown; link: unknown }): Promise<ActionResult<{ link: FeedbackLinkView }>> {
  return await runAction<{ link: FeedbackLinkView }>("add feedback link", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const body = parse(feedbackLinkBody, input.link);
    await publicLinks([body]);
    const link = await addLink(prisma, viewer.oid, text(input.projectId), body);
    revalidatePath(PAGES, "layout");
    return { ok: true, link };
  });
}

export async function revokeFeedbackLink(input: { projectId: unknown; linkId: unknown }): Promise<ActionResult> {
  return await runAction("revoke feedback link", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await revokeLink(prisma, viewer.oid, text(input.projectId), text(input.linkId));
    revalidatePath(PAGES, "layout");
    return { ok: true };
  });
}

export async function rotateFeedbackLink(input: { projectId: unknown; linkId: unknown }): Promise<ActionResult<{ link: FeedbackLinkView }>> {
  return await runAction<{ link: FeedbackLinkView }>("rotate feedback link", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const link = await rotateLink(prisma, viewer.oid, text(input.projectId), text(input.linkId));
    revalidatePath(PAGES, "layout");
    return { ok: true, link };
  });
}

export async function setFeedbackMembers(input: { projectId: unknown; memberOids: unknown }): Promise<ActionResult<{ members: FeedbackPerson[] }>> {
  return await runAction<{ members: FeedbackPerson[] }>("set feedback members", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const { memberOids } = parse(feedbackMembersBody, { member_oids: input.memberOids });
    const members = await setMembers(prisma, viewer.oid, text(input.projectId), memberOids);
    revalidatePath("/assistant", "layout");
    return { ok: true, members };
  });
}

export async function updateFeedbackSettings(input: { projectId: unknown; settings: unknown }): Promise<ActionResult<{ project: FeedbackProjectView }>> {
  return await runAction<{ project: FeedbackProjectView }>("update feedback settings", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const settings = parse(feedbackSettingsBody, input.settings);
    const project = await updateSettings(prisma, viewer.oid, text(input.projectId), settings);
    revalidatePath(PAGES, "layout");
    return { ok: true, project };
  });
}

export async function archiveFeedbackProject(input: { projectId: unknown }): Promise<ActionResult> {
  return await runAction("archive feedback project", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await archiveProject(prisma, viewer.oid, text(input.projectId));
    revalidatePath("/assistant", "layout");
    return { ok: true };
  });
}

export async function replyToFeedbackThread(input: {
  projectId: unknown;
  threadId: unknown;
  body: unknown;
}): Promise<ActionResult<{ comment: FeedbackCommentView }>> {
  return await runAction<{ comment: FeedbackCommentView }>("reply to feedback thread", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const { body } = parse(feedbackReplyBody, { body: input.body });
    const comment = await replyToThread(prisma, viewer.oid, { projectId: text(input.projectId) }, text(input.threadId), body);
    revalidatePath(PAGES, "layout");
    return { ok: true, comment };
  });
}

export async function setFeedbackThreadStatus(input: {
  projectId: unknown;
  threadId: unknown;
  status: unknown;
}): Promise<ActionResult<{ thread: FeedbackThreadView }>> {
  return await runAction<{ thread: FeedbackThreadView }>("set feedback thread status", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    if (input.status !== "open" && input.status !== "resolved") {
      return { ok: false, error: "status: must be open or resolved" };
    }
    const thread = await patchThread(prisma, viewer.oid, { projectId: text(input.projectId) }, text(input.threadId), { status: input.status });
    revalidatePath(PAGES, "layout");
    return { ok: true, thread };
  });
}

/** For the setup wizard: whether an address will work as a link, before anything is saved. */
export async function probeFeedbackLink(input: { url: unknown }): Promise<ActionResult<{ probe: ProbeOutcome }>> {
  return await runAction<{ probe: ProbeOutcome }>("probe feedback link", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    await requireViewer();
    return { ok: true, probe: await probeTarget(text(input.url)) };
  });
}

/** Pins the project in the viewer's own sidebar, or unpins it. */
export async function pinFeedbackProject(input: { projectId: unknown; pinned: unknown }): Promise<ActionResult> {
  return await runAction("pin feedback project", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await pinProject(prisma, viewer.oid, text(input.projectId), input.pinned);
    revalidatePath("/assistant", "layout");
    return { ok: true };
  });
}

/**
 * Marks the project seen by the viewer, which clears its count in their sidebar. Called by the project's page once it
 * is on screen rather than as the page renders, so a prefetch of the page marks nothing.
 */
export async function markFeedbackProjectSeen(input: { projectId: unknown }): Promise<ActionResult> {
  return await runAction("mark feedback project seen", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await markProjectSeen(prisma, viewer.oid, text(input.projectId));
    revalidatePath("/assistant", "layout");
    return { ok: true };
  });
}

/**
 * Marks the mentions the viewer's Mentions list showed them as seen, which takes them off the sidebar's count. Only
 * those it showed, so one that arrived since is still counted; called once the list is on screen, as a project's seen is.
 */
export async function markFeedbackMentionsSeen(input: { commentIds: unknown }): Promise<ActionResult> {
  return await runAction("mark feedback mentions seen", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const ids = Array.isArray(input.commentIds) ? input.commentIds.filter((id): id is string => typeof id === "string") : [];
    if ((await markMentionsSeen(prisma, viewer.oid, ids)) > 0) {
      revalidatePath("/assistant", "layout");
    }
    return { ok: true };
  });
}

/** The strings of an argument that should be a list of them; anything else in it, or anything else at all, is dropped. */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** Gives the team's chosen threads a theme, or clears it; a reviewer's link reaches none of this. */
export async function setFeedbackTheme(input: { projectId: unknown; threadIds: unknown; theme: unknown }): Promise<ActionResult<{ changed: number }>> {
  return await runAction<{ changed: number }>("set feedback theme", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const theme = checkTheme(input.theme);
    if (theme === undefined) {
      return { ok: false, error: typeof input.theme === "string" ? `Keep the theme to ${MAX_THEME} characters` : "theme: must be text, or null to clear it" };
    }
    const changed = await setThreadsTheme(prisma, viewer.oid, text(input.projectId), strings(input.threadIds), theme);
    revalidatePath(PAGES, "layout");
    return { ok: true, changed };
  });
}

/**
 * Starts a conversation that refines the team's chosen threads into one Jira story (`mode` "one") or, comment by
 * comment, into as many as they need ("each"), and records that it
 * does, so the threads show the issue once it is exported. The conversation is started as any is, so it is refused
 * the same way while the Workspace is off or the person has accounts still to connect.
 */
export async function refineFeedback(input: { projectId: unknown; threadIds: unknown; mode: unknown }): Promise<ActionResult<{ id: string }>> {
  return await runAction<{ id: string }>("refine feedback", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    if (!isRefineMode(input.mode)) {
      return { ok: false, error: "mode: must be one or each" };
    }
    const mode = input.mode;
    const viewer = await requireViewer();
    const projectId = text(input.projectId);
    const ids = await refinableThreads(prisma, viewer.oid, projectId, strings(input.threadIds));
    const [project, all] = await Promise.all([getProject(prisma, viewer.oid, projectId), listThreads(prisma, viewer.oid, { projectId })]);
    const labels = new Map(project.links.map((link) => [link.id, link.label]));
    const request = refinementRequest({
      projectName: project.name,
      mode,
      threads: all.filter((thread) => ids.includes(thread.id)),
      linkLabel: labels.size > 1 ? (linkId) => labels.get(linkId) ?? "a removed link" : null,
      now: new Date()
    });
    const { threadIds, ...first } = request;
    const started = await startConversation(first);
    if (!started.ok) {
      return started;
    }
    try {
      // Only the threads the message listed: one left out to keep it short is not in the stories it leads to.
      await recordRefinement(prisma, viewer.oid, projectId, started.id, threadIds);
    } catch (error) {
      // The project changed under the click (archived, its threads gone): a chat its threads never hear of is no use,
      // and a second click would only start another, so it goes.
      await deleteConversation({ conversationId: started.id });
      throw error;
    }
    revalidatePath(PAGES, "layout");
    return { ok: true, id: started.id };
  });
}

/** One story as the Assistant is given it: heading, text and acceptance criteria. */
function storyBlock(story: { title: string; jiraKey: string | null; story: string; acceptanceCriteria: { title: string; gherkin: string }[] }): string {
  const heading = `### ${story.title}${story.jiraKey === null ? "" : ` (${story.jiraKey})`}`;
  const criteria = story.acceptanceCriteria.map((criterion) => `#### ${criterion.title}\n${criterion.gherkin}`);
  return [heading, story.story, ...criteria].join("\n\n");
}

/**
 * The stories of one epic that have no set-up, as the text a generation is given and the epic it is scoped to. As many
 * as fit in `MAX_STORIES` are included, the rest counted as `omitted` for the team to generate next.
 */
async function storiesWithoutSetUp(
  viewerOid: string,
  projectId: string,
  groupId: string
): Promise<{ stories: string; omitted: number; epic: { title: string; jiraKey?: string } } | { error: string }> {
  const group = (await listScenarioGroups(prisma, viewerOid, projectId)).find((candidate) => candidate.id === groupId);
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
    if (length + block.length > MAX_STORIES && included.length > 0) {
      break;
    }
    included.push(block);
    length += block.length + 2;
  }
  return {
    stories: included.join("\n\n").slice(0, MAX_STORIES),
    omitted: blocks.length - included.length,
    epic: { title: group.title, ...(group.jiraKey === null ? {} : { jiraKey: group.jiraKey }) }
  };
}

export interface StoriesAdded {
  added: number;
  skipped: number;
  truncated: boolean;
}

/** Reads an epic's stories from Jira as the viewer and adds those the project does not have to the epic. */
async function importStories(viewerOid: string, groupId: string, key: string): Promise<ActionResult<StoriesAdded>> {
  const epic = await readEpic(jiraLookupFor(prisma, viewerOid), key);
  if (!epic.ok) {
    return { ok: false, error: epic.error };
  }
  const counts = await addScenarios(prisma, viewerOid, groupId, epic.value.stories.map(storyFromJira));
  return { ok: true, ...counts, truncated: epic.value.truncated === true };
}

/**
 * Adds an epic, named or by its Jira link or key; a key with no name takes the epic's summary, and with
 * `importStories` its stories are added in the same step. Nothing is added when Jira cannot be read.
 */
export async function addFeedbackEpic(input: {
  projectId: unknown;
  title: unknown;
  jira: unknown;
  importStories: unknown;
}): Promise<ActionResult<{ id: string; imported: StoriesAdded | null }>> {
  return await runAction<{ id: string; imported: StoriesAdded | null }>("add feedback epic", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const projectId = text(input.projectId);
    const link = typeof input.jira === "string" ? input.jira.trim() : "";
    const key = link === "" ? undefined : (jiraKeyFrom(link) ?? undefined);
    if (link !== "" && key === undefined) {
      return { ok: false, error: "That is not a Jira link or key. Use a link such as https://hmcts.atlassian.net/browse/HDPI-123, or a key such as HDPI-123." };
    }
    const typed = typeof input.title === "string" && input.title.trim() !== "" ? input.title : undefined;
    const body = parseLines(addScenarioGroupBody, { ...(typed === undefined ? {} : { title: typed }), ...(key === undefined ? {} : { jiraKey: key }) });
    const wantStories = key !== undefined && input.importStories === true;
    let title = body.title;
    let epic: Awaited<ReturnType<typeof readEpic>> | null = null;
    if (key !== undefined && (wantStories || title === undefined)) {
      epic = await readEpic(jiraLookupFor(prisma, viewer.oid), key);
      if (!epic.ok) {
        return { ok: false, error: epic.error };
      }
      title ??= epic.value.summary;
    }
    const { id } = await addScenarioGroup(prisma, viewer.oid, projectId, { ...body, title: title as string });
    let imported: StoriesAdded | null = null;
    if (wantStories && epic?.ok) {
      const counts = await addScenarios(prisma, viewer.oid, id, epic.value.stories.map(storyFromJira));
      imported = { ...counts, truncated: epic.value.truncated === true };
    }
    revalidatePath(PAGES, "layout");
    return { ok: true, id, imported };
  });
}

/** Adds the stories of an epic that has a Jira key which the project does not have yet; it can be run again. */
export async function importFeedbackEpicStories(input: { groupId: unknown }): Promise<ActionResult<StoriesAdded>> {
  return await runAction<StoriesAdded>("import feedback epic stories", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const groupId = text(input.groupId);
    const group = await scenarioGroupDetails(prisma, viewer.oid, groupId);
    if (group.jiraKey === null) {
      return { ok: false, error: "that epic has no Jira key to import stories from" };
    }
    const result = await importStories(viewer.oid, groupId, group.jiraKey);
    revalidatePath(PAGES, "layout");
    return result;
  });
}

export async function renameFeedbackEpic(input: { groupId: unknown; title: unknown }): Promise<ActionResult> {
  return await runAction("rename feedback epic", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const body = parseLines(renameScenarioGroupBody, { title: input.title });
    await renameScenarioGroup(prisma, viewer.oid, text(input.groupId), body.title);
    revalidatePath(PAGES, "layout");
    return { ok: true };
  });
}

export async function deleteFeedbackEpic(input: { groupId: unknown }): Promise<ActionResult> {
  return await runAction("delete feedback epic", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await deleteScenarioGroup(prisma, viewer.oid, text(input.groupId));
    revalidatePath(PAGES, "layout");
    return { ok: true };
  });
}

export async function moveFeedbackEpic(input: { groupId: unknown; direction: unknown }): Promise<ActionResult> {
  return await runAction("move feedback epic", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    if (input.direction !== "up" && input.direction !== "down") {
      return { ok: false, error: "direction: must be up or down" };
    }
    const viewer = await requireViewer();
    await moveScenarioGroup(prisma, viewer.oid, text(input.groupId), input.direction);
    revalidatePath(PAGES, "layout");
    return { ok: true };
  });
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
export async function fetchFeedbackStory(input: { projectId: unknown; jira: unknown }): Promise<ActionResult<{ story: FetchedStory }>> {
  return await runAction<{ story: FetchedStory }>("fetch feedback story", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const project = await getProject(prisma, viewer.oid, text(input.projectId));
    if (!canEditFeedbackScenarios(project.access)) {
      throw new HttpError(403, "only the project's team can change its scenarios");
    }
    const key = typeof input.jira === "string" ? jiraKeyFrom(input.jira) : null;
    if (key === null) {
      return { ok: false, error: "That is not a Jira link or key. Use a link such as https://hmcts.atlassian.net/browse/HDPI-123, or a key such as HDPI-123." };
    }
    const issue = await readIssue(jiraLookupFor(prisma, viewer.oid), key);
    if (!issue.ok) {
      return { ok: false, error: issue.error };
    }
    const { title, story, acceptanceCriteria } = storyFromJira(issue.value);
    return { ok: true, story: { jiraKey: key, title, story, acceptanceCriteria: acceptanceCriteria ?? [], epicKey: issue.value.parent_key } };
  });
}

/** Adds one story to an epic, with whatever recipe, background and criteria it is given; a Jira key already in the project is refused. */
export async function addFeedbackScenario(input: { groupId: unknown; scenario: unknown }): Promise<ActionResult> {
  return await runAction("add feedback scenario", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const raw = typeof input.scenario === "object" && input.scenario !== null ? { ...(input.scenario as Record<string, unknown>) } : {};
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
        return { ok: false, error: "jiraKey: that is not a Jira link or key" };
      }
      raw.jiraKey = key;
    }
    const body = parseLines(addScenarioBody, raw);
    const { added } = await addScenarios(prisma, viewer.oid, text(input.groupId), [body]);
    if (added === 0) {
      return { ok: false, error: `${body.jiraKey} is already a story in this project` };
    }
    revalidatePath(PAGES, "layout");
    return { ok: true };
  });
}

/**
 * Starts a conversation that writes the project's scenarios from Jira epics and pasted stories, and records that it
 * does, which is what lets its pod push and try them. The conversation is started as any is, so it is refused the same
 * way while the Workspace is off or the person has accounts still to connect.
 */
export async function generateFeedbackScenarios(input: {
  projectId: unknown;
  jiraKeys: unknown;
  stories: unknown;
  linkLabel?: unknown;
  sources?: unknown;
  groupId?: unknown;
}): Promise<ActionResult<{ id: string; omitted: number }>> {
  return await runAction<{ id: string; omitted: number }>("generate feedback scenarios", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const projectId = text(input.projectId);
    const scoped = typeof input.groupId === "string" && input.groupId !== "" ? await storiesWithoutSetUp(viewer.oid, projectId, input.groupId) : null;
    if (scoped !== null && "error" in scoped) {
      return { ok: false, error: scoped.error };
    }
    const body = parseLines(generateScenariosBody, {
      jiraKeys: strings(input.jiraKeys),
      stories: scoped === null ? (typeof input.stories === "string" ? input.stories : "") : scoped.stories,
      ...(typeof input.linkLabel === "string" && input.linkLabel.trim() !== "" ? { linkLabel: input.linkLabel } : {}),
      sources: strings(input.sources),
      ...(scoped === null ? {} : { epic: scoped.epic })
    });
    const project = await getProject(prisma, viewer.oid, projectId);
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
      secretNames: await listScenarioSecretNames(prisma, viewer.oid, project.id),
      input: body,
      now: new Date()
    });
    if ("error" in request) {
      return { ok: false, error: request.error };
    }
    // Recorded before the first message is sent, so the pod's first command already has its grant.
    const started = await startConversation({
      ...request,
      beforeSend: (conversationId) => recordGeneration(prisma, viewer.oid, project.id, conversationId, inputsOf(body))
    });
    if (!started.ok) {
      return started;
    }
    revalidatePath(PAGES, "layout");
    return { ok: true, id: started.id, omitted: scoped?.omitted ?? 0 };
  });
}

/** `value` as JSON, or a 400 saying what is wrong with it, for text a person pasted or typed. */
function jsonText(value: unknown, field: string): unknown {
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
function parseLines<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HttpError(400, issueLines(result.error).join("\n"));
  }
  return result.data;
}

/** Replaces the project's scenarios with those in `json`, the team's alone. Refused whole, listing what is wrong with it. */
export async function importFeedbackScenarios(input: { projectId: unknown; json: unknown }): Promise<ActionResult<{ groups: number; scenarios: number }>> {
  return await runAction<{ groups: number; scenarios: number }>("import feedback scenarios", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const body = parseLines(scenarioImportBody, jsonText(input.json, "import"));
    const counts = await replaceScenarios(prisma, viewer.oid, text(input.projectId), body);
    revalidatePath(PAGES, "layout");
    return { ok: true, ...counts };
  });
}

/** Changes a scenario; `patch.acceptanceCriteria` and `patch.recipe` may be JSON text, as the editor holds them. */
export async function updateFeedbackScenario(input: { scenarioId: unknown; patch: unknown }): Promise<ActionResult> {
  return await runAction("update feedback scenario", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const raw = typeof input.patch === "object" && input.patch !== null ? { ...(input.patch as Record<string, unknown>) } : {};
    for (const field of ["recipe", "acceptanceCriteria"]) {
      if (typeof raw[field] === "string") {
        raw[field] = jsonText(raw[field], field);
      }
    }
    await updateScenario(prisma, viewer.oid, text(input.scenarioId), parseLines(updateScenarioBody, raw));
    revalidatePath(PAGES, "layout");
    return { ok: true };
  });
}

export async function deleteFeedbackScenario(input: { scenarioId: unknown }): Promise<ActionResult> {
  return await runAction("delete feedback scenario", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await deleteScenario(prisma, viewer.oid, text(input.scenarioId));
    revalidatePath(PAGES, "layout");
    return { ok: true };
  });
}

export async function moveFeedbackScenario(input: { scenarioId: unknown; direction: unknown }): Promise<ActionResult> {
  return await runAction("move feedback scenario", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    if (input.direction !== "up" && input.direction !== "down") {
      return { ok: false, error: "direction: must be up or down" };
    }
    const viewer = await requireViewer();
    await moveScenario(prisma, viewer.oid, text(input.scenarioId), input.direction);
    revalidatePath(PAGES, "layout");
    return { ok: true };
  });
}

/**
 * Runs a scenario's recipe on the runner against its link's prototype, as the team's check that it still works, and
 * keeps how it went. What it signs in is discarded. The runner being unavailable is an error to show, not a result.
 */
export async function testFeedbackScenario(input: { scenarioId: unknown }): Promise<ActionResult<{ result: ScenarioTestResult }>> {
  return await runAction<{ result: ScenarioTestResult }>("test feedback scenario", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const scenarioId = text(input.scenarioId);
    const { projectId, ...scenario } = await scenarioForTest(prisma, viewer.oid, scenarioId);
    const result = await testScenario(scenario);
    await recordScenarioTest(prisma, projectId, scenarioId, result);
    revalidatePath(PAGES, "layout");
    return { ok: true, result };
  });
}

/** Stores a named secret the project's recipes read as `{{secret:<name>}}`; its value is never shown again. */
export async function setFeedbackScenarioSecret(input: { projectId: unknown; name: unknown; value: unknown }): Promise<ActionResult<{ names: string[] }>> {
  return await runAction<{ names: string[] }>("set feedback scenario secret", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const body = parseLines(scenarioSecretBody, { name: input.name, value: input.value });
    const names = await changeScenarioSecret(prisma, viewer.oid, text(input.projectId), body.name, body.value);
    revalidatePath(PAGES, "layout");
    return { ok: true, names };
  });
}

export async function clearFeedbackScenarioSecret(input: { projectId: unknown; name: unknown }): Promise<ActionResult<{ names: string[] }>> {
  return await runAction<{ names: string[] }>("clear feedback scenario secret", async () => {
    if (!feedbackEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const body = parseLines(scenarioSecretNameBody, { name: input.name });
    const names = await changeScenarioSecret(prisma, viewer.oid, text(input.projectId), body.name, null);
    revalidatePath(PAGES, "layout");
    return { ok: true, names };
  });
}
