import { HttpError } from "../agent-api/http.ts";
import { londonDay, londonInstant } from "../virtual-agents/cleanup.ts";
import { AUTO_START_WINDOW_MINUTES, autoStartTimes, isAutoStartTime, wallClockOf } from "../virtual-agents/schedule.ts";
import type { WallClock } from "../virtual-agents/settings.ts";
import { instant, ukIsoDate, ukLongDate } from "../web/format.ts";
import { DEFAULT_PRODUCT, isProduct } from "./products.ts";

/**
 * Scheduled prompts: a prompt a person's Assistant is sent, in a new chat of its own, at a time on the weekdays they
 * chose. Pure, so the one list of what may be chosen is shared by the page that offers it, the store that refuses
 * everything else and the sweep that acts on it.
 *
 * The times are auto start's (`autoStartTimes`): half hours from 07:30 whose 30-minute window ends by the evening
 * stop, because a run outside them would wake a pod only for the evening stop to take it straight back. Weekdays only,
 * for the same reason.
 */

export const MAX_SCHEDULED_PROMPTS = 10;
export const SCHEDULED_NAME_MAX = 80;
/** Below a message's 32,000, to leave room for the note `runBody` adds. */
export const SCHEDULED_BODY_MAX = 30_000;
/** How long runs are kept, which is as far back as the page's history goes. */
export const SCHEDULED_RUN_KEEP_DAYS = 30;
/** A run still making its chat after this has lost the process that was making it, and is failed. */
export const SCHEDULED_STARTING_TIMEOUT_MS = 10 * 60_000;
/** The shortest gap between two runs of one prompt by Run now, so a double click does not make two chats. */
export const RUN_NOW_GAP_MS = 60_000;
/** How many of a prompt's runs the page shows. */
export const SCHEDULED_HISTORY = 10;

const DAY_MS = 24 * 60 * 60_000;

export type ScheduledRunStatus = "starting" | "sent" | "failed" | "missed" | "skipped";

export interface Weekday {
  value: number;
  label: string;
  short: string;
}

/** The days a prompt may run on, as ISO weekdays, in the order the form offers them. */
export const WEEKDAYS: readonly Weekday[] = [
  { value: 1, label: "Monday", short: "Mon" },
  { value: 2, label: "Tuesday", short: "Tue" },
  { value: 3, label: "Wednesday", short: "Wed" },
  { value: 4, label: "Thursday", short: "Thu" },
  { value: 5, label: "Friday", short: "Fri" }
];

export interface ScheduledPromptInput {
  name: string;
  body: string;
  product: string;
  folderId: string | null;
  days: number[];
  runTime: string;
}

/**
 * What the form sent, checked, or a 400 naming the first thing wrong. The folder is only shaped here; whether it is
 * the person's own is the store's to check, as it is for a new chat.
 */
export function parseScheduledPrompt(
  raw: { name: unknown; body: unknown; product: unknown; folderId: unknown; days: unknown; runTime: unknown },
  stop: WallClock
): ScheduledPromptInput {
  const name = typeof raw.name === "string" ? raw.name.trim().replace(/\s+/g, " ") : "";
  if (name === "" || name.length > SCHEDULED_NAME_MAX) {
    throw new HttpError(400, `a name is 1 to ${SCHEDULED_NAME_MAX} characters`);
  }
  const body = typeof raw.body === "string" ? raw.body.trim() : "";
  if (body === "" || body.length > SCHEDULED_BODY_MAX) {
    throw new HttpError(400, `a prompt is 1 to ${SCHEDULED_BODY_MAX.toLocaleString("en-GB")} characters`);
  }
  const product = raw.product === undefined || raw.product === "" ? DEFAULT_PRODUCT : raw.product;
  if (!isProduct(product)) {
    throw new HttpError(400, "pick a product from the list");
  }
  const days = daysOf(raw.days);
  if (days.length === 0) {
    throw new HttpError(400, "pick at least one weekday");
  }
  if (!isAutoStartTime(raw.runTime, stop)) {
    throw new HttpError(400, "pick a time from the list");
  }
  const folderId = typeof raw.folderId === "string" && raw.folderId !== "" ? raw.folderId : null;
  return { name, body, product, folderId, days, runTime: raw.runTime };
}

/** The weekdays among `raw`, numbers or the strings a form sends, once each and in order. Anything else is dropped. */
export function daysOf(raw: unknown): number[] {
  const values = Array.isArray(raw) ? raw : [raw];
  const picked = new Set(values.map(Number));
  return WEEKDAYS.map((day) => day.value).filter((value) => picked.has(value));
}

/** How the page names a prompt's days. */
export function daysLabel(days: readonly number[]): string {
  const picked = WEEKDAYS.filter((day) => days.includes(day.value));
  if (picked.length === WEEKDAYS.length) {
    return "Every weekday";
  }
  return picked.map((day) => day.short).join(", ");
}

/**
 * Which of today's run times have a window open at `now`, and which have a window that has closed, for a prompt on
 * today's weekday. Nothing at the weekend, and only the times `autoStartTimes` offers for `stop`, so a prompt left on
 * a time the evening stop no longer leaves room for is never run.
 */
export function runWindows(now: Date, stop: WallClock): { weekday: number; open: string[]; closed: string[] } {
  const today = londonDay(now);
  if (today.weekday > 5) {
    return { weekday: today.weekday, open: [], closed: [] };
  }
  const open: string[] = [];
  const closed: string[] = [];
  for (const time of autoStartTimes(stop)) {
    const from = londonInstant(today.year, today.month, today.day, wallClockOf(time)).getTime();
    const to = from + AUTO_START_WINDOW_MINUTES * 60_000;
    if (now.getTime() >= to) {
      closed.push(time);
    } else if (now.getTime() >= from) {
      open.push(time);
    }
  }
  return { weekday: today.weekday, open, closed };
}

/** The instant UK clocks read `time` on the UK date `now` falls on. */
export function runInstant(now: Date, time: string): Date {
  const today = londonDay(now);
  return londonInstant(today.year, today.month, today.day, wallClockOf(time));
}

/**
 * When the prompt next runs on schedule, or `undefined`: paused, or on a time the evening stop no longer leaves room
 * for. Today's run counts while its window is open and it has not run, so the page gives today's date through the window.
 */
export function nextRun(
  prompt: { days: readonly number[]; runTime: string; pausedAt: Date | null; lastRunOn: string | null },
  now: Date,
  stop: WallClock
): Date | undefined {
  if (prompt.pausedAt !== null || !isAutoStartTime(prompt.runTime, stop)) {
    return undefined;
  }
  for (let ahead = 0; ahead < 8; ahead += 1) {
    const day = new Date(now.getTime() + ahead * DAY_MS);
    const { weekday } = londonDay(day);
    if (!prompt.days.includes(weekday)) {
      continue;
    }
    const at = runInstant(day, prompt.runTime);
    const windowEnd = at.getTime() + AUTO_START_WINDOW_MINUTES * 60_000;
    if (ahead === 0 && (prompt.lastRunOn === ukIsoDate(now) || now.getTime() >= windowEnd)) {
      continue;
    }
    return at;
  }
  return undefined;
}

/** Where "since the last run" starts for a run: the last run whose message was sent, or a day before `now` for the first. */
export function sinceFor(lastSentAt: Date | null, now: Date): Date {
  return lastSentAt ?? new Date(now.getTime() - DAY_MS);
}

/** An instant as an ISO time to the second, which `gh` and Jira searches both read. */
function isoSecond(at: Date): string {
  return at.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Told to every free-text run, because nobody is there when it runs: a question would wait all day, and a change made
 * on the strength of a prompt written weeks ago is not one the person has looked at. It also says what day it is and
 * when the prompt last ran, so a prompt can ask for "what has changed since the last run" in words, with nothing to
 * fill in.
 */
export function unattendedNote(name: string, now: Date, lastSentAt: Date | null): string {
  const since = sinceFor(lastSentAt, now);
  const window =
    lastSentAt === null
      ? `This is its first run, so "since the last run" means the last 24 hours, from ${isoSecond(since)}.`
      : `It last ran ${instant(since.toISOString(), now.getTime())} UK time, so "since the last run" means from ${isoSecond(since)}.`;
  return (
    `This is my scheduled prompt "${name}", run on ${ukLongDate(now)}. ${window} I am not watching while it runs, so do not ask me questions: ` +
    "make a sensible choice and say what it was. Only read and report. Do not comment, open or merge pull requests, move Jira issues " +
    "or change anything else. If a sign-in or credential you need is missing, say which, and stop."
  );
}

/**
 * The message a run sends: the prompt as written, with the unattended note after it. Not for a prompt that is a
 * skill's invocation: a skill takes what follows its name as its arguments, and its own procedure already says what
 * it covers.
 */
export function runBody(body: string, values: { name: string; now: Date; lastSentAt: Date | null }): string {
  if (body.startsWith("/")) {
    return body;
  }
  return `${body}\n\n${unattendedNote(values.name, values.now, values.lastSentAt)}`;
}

/** What a run's chat is called: the prompt's name and the day, so a week of them can be told apart in the sidebar. */
export function runTitle(name: string, now: Date): string {
  return `${name}, ${ukLongDate(now)}`;
}

export function runStatusLabel(status: ScheduledRunStatus): string {
  switch (status) {
    case "starting":
      return "Starting";
    case "sent":
      return "Ran";
    case "failed":
      return "Failed";
    case "missed":
      return "Missed";
    case "skipped":
      return "Skipped";
  }
}

export interface ScheduledTemplate {
  id: string;
  label: string;
  hint: string;
  name: string;
  body: string;
}

/** What the form can start from. Each fills the form in; nothing about a template is stored. */
export const SCHEDULED_TEMPLATES: readonly ScheduledTemplate[] = [
  {
    id: "digest",
    label: "Daily digest",
    hint: "Your morning briefing from Microsoft 365. Connect Microsoft 365 first.",
    name: "Daily digest",
    body: "/m365:morning-briefing"
  },
  {
    id: "github",
    label: "GitHub issue movements",
    hint: "What moved on issues and pull requests in the repositories you name.",
    name: "GitHub issue movements",
    body:
      "Review what has moved on GitHub since the last run in these repositories:\n\n- hmcts/REPOSITORY\n\n" +
      "Use gh with my own sign-in. For each repository, list the issues and pull requests opened, closed, merged, relabelled, " +
      "assigned or commented on since then, grouped by repository, with a link and one line on what changed. " +
      "Finish with anything that looks stuck or needs my attention."
  }
];

export function scheduledTemplate(id: unknown): ScheduledTemplate | undefined {
  return SCHEDULED_TEMPLATES.find((template) => template.id === id);
}

export interface ScheduledRunView {
  id: string;
  manual: boolean;
  status: ScheduledRunStatus;
  label: string;
  detail: string | null;
  conversationId: string | null;
  /** Whether its owner has opened the chat it made; true for a run that made none, which has nothing to open. */
  opened: boolean;
  at: string;
}

export interface ScheduledPromptView {
  id: string;
  name: string;
  body: string;
  product: string;
  folderId: string | null;
  days: number[];
  daysLabel: string;
  runTime: string;
  /** False for a time the evening stop no longer leaves room for: it never runs until a new one is picked. */
  timeOffered: boolean;
  paused: boolean;
  /** ISO, or `null` while it is paused or its time is not offered. */
  nextRun: string | null;
  runs: ScheduledRunView[];
}

/** The page's view of the person's prompts, as the store read them, at `now`. */
export function scheduledViews(
  rows: readonly {
    id: string;
    name: string;
    body: string;
    product: string;
    folderId: string | null;
    days: number[];
    runTime: string;
    pausedAt: Date | null;
    lastRunOn: string | null;
    runs: readonly {
      id: string;
      manual: boolean;
      status: ScheduledRunStatus;
      detail: string | null;
      conversationId: string | null;
      openedAt: Date | null;
      createdAt: Date;
    }[];
  }[],
  now: Date,
  stop: WallClock
): ScheduledPromptView[] {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    body: row.body,
    product: row.product,
    folderId: row.folderId,
    days: row.days,
    daysLabel: daysLabel(row.days),
    runTime: row.runTime,
    timeOffered: isAutoStartTime(row.runTime, stop),
    paused: row.pausedAt !== null,
    nextRun: nextRun(row, now, stop)?.toISOString() ?? null,
    runs: row.runs.map((run) => ({
      id: run.id,
      manual: run.manual,
      status: run.status,
      label: runStatusLabel(run.status),
      detail: run.detail,
      conversationId: run.conversationId,
      opened: run.conversationId === null || run.openedAt !== null,
      at: run.createdAt.toISOString()
    }))
  }));
}
