// Removes what is known to differ between captures without meaning anything: IDs issued at seed
// time, dates and times derived from when the data was seeded, live-region announcements caught
// mid-update, and link hosts. Measured on two fresh pip baseline runs: after these rules only
// row order in unsorted tables differs, which the comparison handles separately.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_CY = ["Ionawr", "Chwefror", "Mawrth", "Ebrill", "Mai", "Mehefin", "Gorffennaf", "Awst", "Medi", "Hydref", "Tachwedd", "Rhagfyr"];
const DAY_MS = 24 * 60 * 60 * 1000;
// Dates this close to the seed date come from "now" (display windows, created and audit dates);
// fixture dates are years earlier and are compared as they are
const RUN_DATE_WINDOW_DAYS = 45;
// Times this close to the time of day the data was seeded at come from "now" too (created and audit
// times during the run, display windows a whole number of days away); others, such as hearing times,
// are the fixture's and are compared as they are
const RUN_TIME_WINDOW_MINUTES = 3 * 60;
const DAY_MINUTES = 24 * 60;
// Both apps show dates in London time, whatever time zone the comparison runs in
const LONDON_DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "numeric", day: "numeric" });
const LONDON_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "numeric", minute: "numeric", hourCycle: "h23" });

export interface NormaliseContext {
  // When the data shown was seeded (provenance.source.seededAt), in ISO form
  seededAt?: string | null;
  // Known IDs to replace with stable names, e.g. { "<artefact:civil-and-family>": "d1c4…" }
  knownIds?: Record<string, string>;
  // What a recording in a shared environment put before the names and emails it seeded, so they
  // were its own and could be cleaned up (pip/run.ts): "uib3f9a2c Oxford Combined Court Centre" is
  // compared as "Oxford Combined Court Centre", and "uib3f9a2c.parity@example.com" as "parity@example.com"
  runToken?: string | null;
}

export function normalise(text: string, context: NormaliseContext = {}): string {
  let result = context.runToken ? text.replace(new RegExp(`\\b${context.runToken}[ .]`, "gi"), "") : text;
  for (const [token, id] of Object.entries(context.knownIds ?? {})) {
    if (id) {
      result = result.split(id).join(token);
    }
  }
  result = result.replace(UUID, "<ID>");
  if (context.seededAt) {
    result = maskRunDates(result, new Date(context.seededAt));
  }
  result = result
    // Curly and straight quotes read the same; templates and locale files mix them freely
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201F\u2033]/g, '"')
    // Screen-reader status regions (e.g. "1 result is available") are captured mid-update
    .replace(/^(\s*- status)(:.*)?$/gm, "$1")
    // Hosts differ between apps and environments; paths and queries are what matter
    .replace(/https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/g, "")
    // The language is a parameter wherever it comes in the query: ?lng=cy&x=1 is ?x=1, and ?lng=cy is nothing
    .replace(/([?&])lng=(?:en|cy)\b(&?)/g, (_match, separator: string, next: string) => (next ? separator : ""));
  return result;
}

function maskRunDates(text: string, seededAt: Date): string {
  // A date as written (year, month from 0, day), days from the London day the data was seeded on
  const seededDay = londonDay(seededAt);
  const seededMinutes = londonMinutes(seededAt);
  const isRunTime = (minutes: number | null) => {
    if (minutes === null) {
      return false;
    }
    const apart = Math.abs(minutes - seededMinutes) % DAY_MINUTES;
    return Math.min(apart, DAY_MINUTES - apart) <= RUN_TIME_WINDOW_MINUTES;
  };
  // The written time, or the time as written, after a date already masked
  const withTime = (token: string, time: string | undefined) => (time ? `${token}${isRunTime(writtenMinutes(time)) ? " <RUN_TIME>" : time}` : token);
  const offsetToken = (year: number, month: number, day: number) => {
    const days = Math.round((Date.UTC(year, month, day) - seededDay) / DAY_MS);
    return Math.abs(days) <= RUN_DATE_WINDOW_DAYS ? `<RUN_DATE${days === 0 ? "" : days > 0 ? `+${days}` : days}>` : null;
  };
  let result = text
    // 2026-10-23T10:12:16, optionally with fractions and zone. One ending Z is an instant, so its
    // date is the London date it falls on; one without is already a London wall-clock time.
    .replace(/\b(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?/g, (m, y, mo, d) => {
      const day = m.endsWith("Z") ? londonDay(new Date(m)) : Date.UTC(Number(y), Number(mo) - 1, Number(d));
      const date = new Date(day);
      const token = offsetToken(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
      if (!token) {
        return m;
      }
      const minutes = m.endsWith("Z") ? londonMinutes(new Date(m)) : writtenMinutes(m.slice(11));
      return isRunTime(minutes) ? `${token} <RUN_TIME>` : `${token}${m.slice(10)}`;
    })
    // 23/10/2026 and 23/10/2026 10:12:16, also URL-encoded as 23%2F10%2F2026+10%3A12%3A16
    .replace(/\b(\d{2})(?:\/|%2F)(\d{2})(?:\/|%2F)(\d{4})((?:\s|\+)\d{2}(?::|%3A)\d{2}(?:(?::|%3A)\d{2})?)?/g, (m, d, mo, y, time) => {
      const token = offsetToken(Number(y), Number(mo) - 1, Number(d));
      return token ? withTime(token, time) : m;
    });

  // 23 October 2026 / 23rd October 2026 / 23 Oct 2026 / 23 Hydref 2026, optionally followed by a time
  const names = [...MONTHS_EN, ...MONTHS_EN.map((m) => m.slice(0, 3)), "Sept", ...MONTHS_CY].join("|");
  result = result.replace(
    // The time is after ", at ", " at " (" am " in Welsh), ", " or a space, and a space after it is only
    // taken with "am", "pm", "yb" or "yh", so a time at the end of a line never joins it to the next
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? (${names}) (\\d{4})((?:,? (?:at|am) |,? )\\d{1,2}[:.]\\d{2}(?::\\d{2})?(?: ?(?:am|pm|yb|yh))?)?`, "gi"),
    (m, d, month, y, time) => {
      const index = monthIndex(month);
      const token = index === null ? null : offsetToken(Number(y), index, Number(d));
      return token ? withTime(token, time) : m;
    }
  );
  return result;
}

function monthIndex(name: string): number | null {
  const lower = name.toLowerCase();
  const en = MONTHS_EN.findIndex((m) => m.toLowerCase() === lower || m.slice(0, 3).toLowerCase() === lower || (lower === "sept" && m === "September"));
  if (en >= 0) {
    return en;
  }
  const cy = MONTHS_CY.findIndex((m) => m.toLowerCase() === lower);
  return cy >= 0 ? cy : null;
}

// Minutes into the day of a time as written: "10:12:16", "10%3A12", "9.15 pm", "10:30yb"
function writtenMinutes(time: string): number | null {
  const match = time.match(/(\d{1,2})(?::|%3A|\.)(\d{2})(?:.*?(am|pm|yb|yh)\s*$)?/i);
  if (!match) {
    return null;
  }
  const hours = (Number(match[1]) % 12) + (/^(pm|yh)$/i.test(match[3] ?? "") ? 12 : 0);
  return (match[3] ? hours : Number(match[1])) * 60 + Number(match[2]);
}

// Minutes into the London day of an instant
function londonMinutes(instant: Date): number {
  const part = (type: string) => Number(LONDON_TIME.formatToParts(instant).find((p) => p.type === type)?.value);
  return part("hour") * 60 + part("minute");
}

// The London date an instant falls on, as a UTC midnight to count days from
function londonDay(instant: Date): number {
  const part = (type: string) => Number(LONDON_DAY.formatToParts(instant).find((p) => p.type === type)?.value);
  return Date.UTC(part("year"), part("month") - 1, part("day"));
}
