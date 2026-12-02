import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import type { Database, PrismaClient } from "../store/prisma.ts";
import { createConversation, deleteConversation } from "./conversation-store.ts";
import { ownedFolderId } from "./folder-store.ts";
import {
  MAX_SCHEDULED_PROMPTS,
  RUN_NOW_GAP_MS,
  runBody,
  runTitle,
  SCHEDULED_HISTORY,
  type ScheduledPromptInput,
  type ScheduledRunStatus
} from "./scheduled.ts";
import { sendToConversation } from "./send.ts";

/**
 * A person's scheduled prompts and their runs. The `owner_oid` in every query is what makes another person's
 * unreachable: one that is not theirs reads as not found. What may be stored is `scheduled.ts`'s, and when a run
 * happens on schedule is `scheduled-sweep.ts`'s; a run itself, on schedule or by Run now, is `performRun` here.
 */

export class ScheduledPromptNotFound extends HttpError {
  constructor() {
    super(404, "that scheduled prompt no longer exists");
  }
}

export interface ScheduledRunRow {
  id: string;
  manual: boolean;
  status: ScheduledRunStatus;
  detail: string | null;
  conversationId: string | null;
  openedAt: Date | null;
  createdAt: Date;
}

export interface ScheduledPromptRow {
  id: string;
  name: string;
  body: string;
  product: string;
  folderId: string | null;
  days: number[];
  runTime: string;
  pausedAt: Date | null;
  /** `YYYY-MM-DD`, the UK date of the last scheduled run the sweep acted on. */
  lastRunOn: string | null;
  createdAt: Date;
  /** The latest first, at most `SCHEDULED_HISTORY`. */
  runs: ScheduledRunRow[];
}

const PROMPT_SELECT = {
  id: true,
  name: true,
  body: true,
  product: true,
  folderId: true,
  days: true,
  runTime: true,
  pausedAt: true,
  lastRunOn: true,
  createdAt: true
} as const;

const RUN_SELECT = { id: true, manual: true, status: true, detail: true, conversationId: true, openedAt: true, createdAt: true } as const;

function isoDate(date: Date | null): string | null {
  return date === null ? null : date.toISOString().slice(0, 10);
}

function toRun(row: Omit<ScheduledRunRow, "status"> & { status: string }): ScheduledRunRow {
  return { ...row, status: row.status as ScheduledRunStatus };
}

export async function listScheduledPrompts(db: Database, ownerOid: string): Promise<ScheduledPromptRow[]> {
  const rows = await db.assistantScheduledPrompt.findMany({
    where: { ownerOid },
    select: { ...PROMPT_SELECT, runs: { select: RUN_SELECT, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: SCHEDULED_HISTORY } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }]
  });
  return rows.map((row) => ({ ...row, lastRunOn: isoDate(row.lastRunOn), runs: row.runs.map(toRun) }));
}

async function ownedPrompt(db: Database, ownerOid: string, id: string): Promise<{ id: string }> {
  if (!isUuid(id)) {
    throw new ScheduledPromptNotFound();
  }
  const row = await db.assistantScheduledPrompt.findFirst({ where: { id, ownerOid }, select: { id: true } });
  if (row === null) {
    throw new ScheduledPromptNotFound();
  }
  return row;
}

/** Refused past `MAX_SCHEDULED_PROMPTS`, and for a folder that is not the person's own. */
export async function createScheduledPrompt(
  prisma: PrismaClient,
  ownerOid: string,
  input: ScheduledPromptInput,
  now: Date = new Date()
): Promise<{ id: string }> {
  return await prisma.$transaction(async (tx) => {
    // The person's row, locked, so two creates at once are ordered and the second counts the first's prompt. Locking the
    // prompts would not: a row inserted after the count began is not seen, and with none there is nothing to lock.
    await tx.$queryRaw`SELECT 1 FROM "user" WHERE oid = ${ownerOid} FOR UPDATE`;
    const held = await tx.assistantScheduledPrompt.count({ where: { ownerOid } });
    if (held >= MAX_SCHEDULED_PROMPTS) {
      throw new HttpError(409, `you can have up to ${MAX_SCHEDULED_PROMPTS} scheduled prompts; delete one to add another`);
    }
    const folderId = await ownedFolderId(tx, ownerOid, input.folderId);
    return await tx.assistantScheduledPrompt.create({
      data: { ownerOid, ...input, folderId, createdAt: now, updatedAt: now },
      select: { id: true }
    });
  });
}

/**
 * Replaces what the prompt is and when it runs. The day of its last scheduled run is left alone, so moving its time
 * later on a day it has already run does not run it twice.
 */
export async function updateScheduledPrompt(
  prisma: PrismaClient,
  ownerOid: string,
  id: string,
  input: ScheduledPromptInput,
  now: Date = new Date()
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await ownedPrompt(tx, ownerOid, id);
    const folderId = await ownedFolderId(tx, ownerOid, input.folderId);
    await tx.assistantScheduledPrompt.update({ where: { id }, data: { ...input, folderId, updatedAt: now } });
  });
}

/** Pausing one already paused keeps when it was paused. */
export async function pauseScheduledPrompt(db: Database, ownerOid: string, id: string, paused: unknown, now: Date = new Date()): Promise<void> {
  if (typeof paused !== "boolean") {
    throw new HttpError(400, "say whether the prompt is paused");
  }
  await ownedPrompt(db, ownerOid, id);
  await db.assistantScheduledPrompt.updateMany({
    where: { id, ownerOid, pausedAt: paused ? null : { not: null } },
    data: { pausedAt: paused ? now : null, updatedAt: now }
  });
}

/**
 * Deletes the prompt. The chats its runs made are the person's and stay, and so do its runs, unlinked, until
 * `SCHEDULED_RUN_KEEP_DAYS`: they are what tells `usedAssistantSince` that those chats are not the person's use.
 */
export async function deleteScheduledPrompt(db: Database, ownerOid: string, id: string): Promise<void> {
  await ownedPrompt(db, ownerOid, id);
  await db.assistantScheduledPrompt.delete({ where: { id } });
}

/** What `performRun` needs of a prompt, read when the run was claimed. */
export interface ClaimedRun {
  runId: string;
  ownerOid: string;
  name: string;
  body: string;
  product: string;
  folderId: string | null;
  /** When the prompt's last sent run sent its message, for the note saying when it last ran. */
  lastSentAt: Date | null;
}

/** When the prompt's last run that sent its message did, or `null` for none. */
export async function lastSentAt(db: Database, promptId: string): Promise<Date | null> {
  const row = await db.assistantScheduledRun.findFirst({
    where: { promptId, status: "sent", sentAt: { not: null } },
    select: { sentAt: true },
    orderBy: { sentAt: "desc" }
  });
  return row?.sentAt ?? null;
}

/**
 * Runs the prompt now, outside its schedule, and answers the run. Refused while one of its runs is starting, and
 * within `RUN_NOW_GAP_MS` of its last, so a double click makes one chat. It does not count as the day's scheduled run.
 */
export async function runScheduledPromptNow(prisma: PrismaClient, ownerOid: string, id: string, now: Date = new Date()): Promise<ScheduledRunRow> {
  const claimed = await prisma.$transaction(async (tx) => {
    if (!isUuid(id)) {
      throw new ScheduledPromptNotFound();
    }
    // Locked, so two Run nows at once are ordered and the second sees the first's run.
    const [prompt] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM assistant_scheduled_prompt WHERE id = ${id}::uuid AND owner_oid = ${ownerOid} FOR UPDATE
    `;
    if (prompt === undefined) {
      throw new ScheduledPromptNotFound();
    }
    const recent = await tx.assistantScheduledRun.findFirst({
      where: {
        promptId: id,
        // A missed or skipped run made no chat, so it is no reason to wait.
        OR: [{ status: "starting" }, { status: { in: ["sent", "failed"] }, createdAt: { gt: new Date(now.getTime() - RUN_NOW_GAP_MS) } }]
      },
      select: { id: true }
    });
    if (recent !== null) {
      throw new HttpError(409, "that prompt has only just run; wait a minute and try again");
    }
    const row = await tx.assistantScheduledPrompt.findUniqueOrThrow({ where: { id }, select: { name: true, body: true, product: true, folderId: true } });
    const run = await tx.assistantScheduledRun.create({
      data: { promptId: id, ownerOid, manual: true, status: "starting", createdAt: now },
      select: { id: true }
    });
    return { runId: run.id, ownerOid, ...row, lastSentAt: await lastSentAt(tx, id) };
  });
  await performRun(prisma, claimed, now);
  return toRun(await prisma.assistantScheduledRun.findUniqueOrThrow({ where: { id: claimed.runId }, select: RUN_SELECT }));
}

const MAX_DETAIL = 300;

/**
 * Makes the run's chat and sends its message, as the person, which wakes their pod if it is stopped; then records how
 * it went. Never throws: a run that fails is a failed run, with the reason the person would have been shown. A chat
 * made for a message that could not be sent is removed again, so the sidebar is not left an empty chat for it.
 */
export async function performRun(prisma: PrismaClient, run: ClaimedRun, now: Date = new Date()): Promise<void> {
  const title = runTitle(run.name, now);
  try {
    const conversation = await createConversation(prisma, run.ownerOid, { product: run.product, title, folderId: run.folderId });
    try {
      await sendToConversation(prisma, run.ownerOid, conversation, {
        body: runBody(run.body, { name: run.name, now, lastSentAt: run.lastSentAt }),
        title
      });
    } catch (error) {
      await deleteConversation(prisma, run.ownerOid, conversation.id).catch((cleanup: unknown) => {
        console.error(`a scheduled run's chat could not be removed: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`);
      });
      throw error;
    }
    await prisma.assistantScheduledRun.update({
      where: { id: run.runId },
      data: { status: "sent", sentAt: new Date(), conversationId: conversation.id, detail: null }
    });
  } catch (error) {
    const refusal = error instanceof HttpError ? error.message : undefined;
    if (refusal === undefined) {
      console.error(`a scheduled run failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
    await prisma.assistantScheduledRun
      .update({ where: { id: run.runId }, data: { status: "failed", detail: (refusal ?? "the chat could not be started").slice(0, MAX_DETAIL) } })
      .catch((record: unknown) => {
        console.error(`a scheduled run's failure could not be recorded: ${record instanceof Error ? record.message : String(record)}`);
      });
  }
}

/**
 * Records that the owner opened the chat a run made, the first time they do. Reading a scheduled run is using the
 * Assistant (`usedAssistantSince`), and the page says which runs have not been read. Nothing for any other chat.
 */
export async function markScheduledRunOpened(db: Database, ownerOid: string, conversationId: string, now: Date = new Date()): Promise<void> {
  await db.assistantScheduledRun.updateMany({ where: { conversationId, ownerOid, openedAt: null }, data: { openedAt: now } });
}
