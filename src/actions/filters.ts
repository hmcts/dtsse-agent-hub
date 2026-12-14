import { DAY_MS, ukDayStart, ukIsoDate } from "../web/format.ts";

/** What the action log page reads from its query string, and the address that reproduces it. */

export const ACTIONS_PAGE_SIZE = 100;
export const DEFAULT_DAYS = 7;
export const MAX_Q = 100;
export const MAX_PERSON = 64;

const MIN_YEAR = 2000;
const MAX_YEAR = 2999;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PERSON = /^[A-Za-z0-9_-]+$/;
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_(\d{1,18})$/;

export type Query = Record<string, string | string[] | undefined>;

export interface Cursor {
  occurredAt: Date;
  id: string;
}

export interface ActionFilters {
  /** Who the request named, before the viewer's rights are applied; empty is everyone. */
  person: string;
  /** UK calendar days, inclusive at both ends. */
  fromDate: string;
  toDate: string;
  q: string;
  before: Cursor | undefined;
}

/** The first value of a parameter that may repeat, or "" when it is absent. */
function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function realDate(value: string): boolean {
  const year = Number(value.slice(0, 4));
  const parsed = ISO_DATE.test(value) && year >= MIN_YEAR && year <= MAX_YEAR ? new Date(`${value}T00:00:00.000Z`) : undefined;
  return parsed !== undefined && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** ISO dates order correctly as strings. */
function startsAfter(from: string, to: string): boolean {
  return from > to;
}

/** A date the person typed, or `fallback` for one that is absent, malformed or not on the calendar. */
function dateOr(value: string, fallback: string): string {
  return realDate(value) ? value : fallback;
}

export function parseCursor(value: string): Cursor | undefined {
  const match = CURSOR.exec(value);
  const occurredAt = match === null ? undefined : new Date(match[1] as string);
  if (match === null || occurredAt === undefined || Number.isNaN(occurredAt.getTime()) || occurredAt.toISOString() !== match[1]) {
    return undefined;
  }
  return { occurredAt, id: match[2] as string };
}

/** Who the picker shows for `oid`, a name when the hub knows them and the oid itself when it does not, so the filter is never hidden. */
export function pickedPerson(found: { oid: string; name: string } | undefined, oid: string): { oid: string; name: string } | null {
  if (found !== undefined) {
    return found;
  }
  return oid === "" ? null : { oid, name: `Unknown person (${oid})` };
}

export function cursorOf(row: { occurredAt: Date; id: string }): string {
  return `${row.occurredAt.toISOString()}_${row.id}`;
}

/**
 * The filters a query string asks for, with anything unusable replaced rather than refused: the last
 * `DEFAULT_DAYS` days when a date is missing or not a date, the end no earlier than the start, text and person
 * capped. An unusable cursor is no cursor, which is the first page.
 */
export function actionFilters(query: Query, now: Date): ActionFilters {
  const today = ukIsoDate(now);
  const toDate = dateOr(single(query.to), today);
  const requestedFrom = dateOr(single(query.from), addDays(toDate, 1 - DEFAULT_DAYS));
  const person = single(query.person).trim();
  return {
    person: person.length <= MAX_PERSON && PERSON.test(person) ? person : "",
    fromDate: startsAfter(requestedFrom, toDate) ? toDate : requestedFrom,
    toDate,
    q: single(query.q).trim().slice(0, MAX_Q),
    before: parseCursor(single(query.before))
  };
}

/** The instants the days cover: from the start of the first UK day up to, not including, the start of the day after the last. */
export function actionRange(filters: Pick<ActionFilters, "fromDate" | "toDate">): { from: Date; to: Date } {
  return { from: ukDayStart(filters.fromDate), to: ukDayStart(addDays(filters.toDate, 1)) };
}

/** The address of the page with `filters`, and the page after `before` when given, so "Older" keeps every other filter. */
export function actionsHref(filters: Pick<ActionFilters, "person" | "fromDate" | "toDate" | "q">, before?: string): string {
  const params = new URLSearchParams();
  if (filters.person !== "") {
    params.set("person", filters.person);
  }
  params.set("from", filters.fromDate);
  params.set("to", filters.toDate);
  if (filters.q !== "") {
    params.set("q", filters.q);
  }
  if (before !== undefined) {
    params.set("before", before);
  }
  return `/hub/actions?${params.toString()}`;
}
