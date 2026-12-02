import { describe, expect, it } from "vitest";
import { HttpError } from "../agent-api/http.ts";
import {
  daysLabel,
  daysOf,
  nextRun,
  parseScheduledPrompt,
  runBody,
  runInstant,
  runStatusLabel,
  runTitle,
  runWindows,
  SCHEDULED_BODY_MAX,
  SCHEDULED_NAME_MAX,
  SCHEDULED_TEMPLATES,
  scheduledTemplate,
  scheduledViews,
  sinceFor,
  unattendedNote
} from "./scheduled.ts";

const SEVEN_PM = { hour: 19, minute: 0 };
/** Monday 26 October 2026, 08:10 GMT: the clocks went back the day before. */
const MONDAY = new Date("2026-10-26T08:10:00.000Z");
const SATURDAY = new Date("2026-10-24T09:00:00.000Z");

const VALID = { name: "Digest", body: "/m365:morning-briefing", product: "pcs", folderId: "", days: ["1", "3"], runTime: "08:00" };

function refusal(raw: Record<string, unknown>): string {
  try {
    parseScheduledPrompt({ ...VALID, ...raw }, SEVEN_PM);
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    return (error as HttpError).message;
  }
  throw new Error("not refused");
}

describe("parseScheduledPrompt", () => {
  it("should answer the prompt checked when every field is one the form offers", () => {
    expect(parseScheduledPrompt({ ...VALID, name: "  Daily   digest " }, SEVEN_PM)).toEqual({
      name: "Daily digest",
      body: "/m365:morning-briefing",
      product: "pcs",
      folderId: null,
      days: [1, 3],
      runTime: "08:00"
    });
  });

  it("should default the product and keep the folder when they are left out and given", () => {
    expect(parseScheduledPrompt({ ...VALID, product: undefined, folderId: "f1" }, SEVEN_PM)).toMatchObject({ product: "general", folderId: "f1" });
  });

  it("should refuse a name that is empty or too long", () => {
    expect(refusal({ name: " " })).toContain("a name is 1 to");
    expect(refusal({ name: "x".repeat(SCHEDULED_NAME_MAX + 1) })).toContain("a name is 1 to");
    expect(refusal({ name: 4 })).toContain("a name is 1 to");
  });

  it("should refuse a prompt that is empty or too long", () => {
    expect(refusal({ body: "" })).toContain("a prompt is 1 to");
    expect(refusal({ body: "x".repeat(SCHEDULED_BODY_MAX + 1) })).toContain("a prompt is 1 to");
    expect(refusal({ body: null })).toContain("a prompt is 1 to");
  });

  it("should refuse a product, day or time the form does not offer", () => {
    expect(refusal({ product: "nope" })).toBe("pick a product from the list");
    expect(refusal({ days: ["6", "7"] })).toBe("pick at least one weekday");
    expect(refusal({ runTime: "07:00" })).toBe("pick a time from the list");
    expect(refusal({ runTime: "18:45" })).toBe("pick a time from the list");
  });
});

describe("daysOf", () => {
  it("should keep each weekday once, in order, when given strings, numbers or one value", () => {
    expect(daysOf(["5", 1, "1", "x", 6])).toEqual([1, 5]);
    expect(daysOf("2")).toEqual([2]);
    expect(daysOf(undefined)).toEqual([]);
  });
});

describe("daysLabel", () => {
  it("should say every weekday when all five are picked, and name them otherwise", () => {
    expect(daysLabel([1, 2, 3, 4, 5])).toBe("Every weekday");
    expect(daysLabel([5, 1])).toBe("Mon, Fri");
  });
});

describe("runWindows", () => {
  it("should put a time open from its start for 30 minutes and closed after", () => {
    const windows = runWindows(MONDAY, SEVEN_PM);
    expect(windows.weekday).toBe(1);
    expect(windows.open).toEqual(["08:00"]);
    expect(windows.closed).toEqual(["07:30"]);
  });

  it("should have nothing open or closed at the weekend", () => {
    expect(runWindows(SATURDAY, SEVEN_PM)).toEqual({ weekday: 6, open: [], closed: [] });
  });

  it("should read times as UK clocks when the date is in British Summer Time", () => {
    expect(runWindows(new Date("2026-07-01T07:05:00.000Z"), SEVEN_PM).open).toEqual(["08:00"]);
    expect(runInstant(new Date("2026-07-01T07:05:00.000Z"), "08:00").toISOString()).toBe("2026-07-01T07:00:00.000Z");
  });
});

describe("nextRun", () => {
  const prompt = { days: [1, 2, 3, 4, 5], runTime: "08:00", pausedAt: null, lastRunOn: null };

  it("should be today while today's window is open and it has not run", () => {
    expect(nextRun(prompt, MONDAY, SEVEN_PM)?.toISOString()).toBe("2026-10-26T08:00:00.000Z");
  });

  it("should be the next of its days when today's run is done or its window has closed", () => {
    expect(nextRun({ ...prompt, lastRunOn: "2026-10-26" }, MONDAY, SEVEN_PM)?.toISOString()).toBe("2026-10-27T08:00:00.000Z");
    expect(nextRun({ ...prompt, runTime: "07:30" }, MONDAY, SEVEN_PM)?.toISOString()).toBe("2026-10-27T07:30:00.000Z");
    expect(nextRun({ ...prompt, days: [5] }, MONDAY, SEVEN_PM)?.toISOString()).toBe("2026-10-30T08:00:00.000Z");
  });

  it("should be Monday when it is the weekend", () => {
    expect(nextRun(prompt, SATURDAY, SEVEN_PM)?.toISOString()).toBe("2026-10-26T08:00:00.000Z");
  });

  it("should be nothing when it is paused or its time is not offered", () => {
    expect(nextRun({ ...prompt, pausedAt: MONDAY }, MONDAY, SEVEN_PM)).toBeUndefined();
    expect(nextRun({ ...prompt, runTime: "18:30" }, MONDAY, { hour: 18, minute: 0 })).toBeUndefined();
  });
});

describe("sinceFor", () => {
  it("should be the last sent run, or a day before when there is none", () => {
    expect(sinceFor(new Date("2026-10-23T08:00:00.000Z"), MONDAY).toISOString()).toBe("2026-10-23T08:00:00.000Z");
    expect(sinceFor(null, MONDAY).toISOString()).toBe("2026-10-25T08:10:00.000Z");
  });
});

describe("unattendedNote", () => {
  it("should say when the prompt last ran, to the second, when it has run before", () => {
    const note = unattendedNote("Issues", MONDAY, new Date("2026-10-23T08:00:12.345Z"));
    expect(note).toContain('"Issues", run on Monday 26 October.');
    expect(note).toContain('It last ran 23 Oct, 09:00 UK time, so "since the last run" means from 2026-10-23T08:00:12Z.');
    expect(note).toContain("do not ask me questions");
  });

  it("should say it is the first run and cover the last 24 hours when it has not run before", () => {
    expect(unattendedNote("Issues", MONDAY, null)).toContain(
      'This is its first run, so "since the last run" means the last 24 hours, from 2026-10-25T08:10:00Z.'
    );
  });
});

describe("runBody", () => {
  const values = { name: "Issues", now: MONDAY, lastSentAt: null };

  it("should send the prompt as written with the unattended note after it when the prompt is free text", () => {
    expect(runBody("What moved since the last run?", values)).toBe(`What moved since the last run?\n\n${unattendedNote("Issues", MONDAY, null)}`);
  });

  it("should send a skill's invocation as it is when the prompt starts with a slash", () => {
    expect(runBody("/m365:morning-briefing", values)).toBe("/m365:morning-briefing");
  });
});

describe("runTitle and runStatusLabel", () => {
  it("should name a run's chat after the prompt and the day", () => {
    expect(runTitle("Digest", MONDAY)).toBe("Digest, Monday 26 October");
  });

  it("should label every status", () => {
    expect(["starting", "sent", "failed", "missed", "skipped"].map((status) => runStatusLabel(status as never))).toEqual([
      "Starting",
      "Ran",
      "Failed",
      "Missed",
      "Skipped"
    ]);
  });
});

describe("templates", () => {
  it("should offer the daily digest and GitHub issue movements, each a valid prompt", () => {
    expect(SCHEDULED_TEMPLATES.map((template) => template.id)).toEqual(["digest", "github"]);
    for (const template of SCHEDULED_TEMPLATES) {
      expect(() => parseScheduledPrompt({ ...VALID, name: template.name, body: template.body }, SEVEN_PM)).not.toThrow();
    }
    expect(scheduledTemplate("github")?.body).toContain("since the last run");
    expect(SCHEDULED_TEMPLATES.some((template) => template.body.includes("{"))).toBe(false);
    expect(scheduledTemplate("nope")).toBeUndefined();
  });
});

describe("scheduledViews", () => {
  it("should show when each prompt next runs and its runs, and flag a time no longer offered", () => {
    const created = new Date("2026-10-23T08:00:00.000Z");
    const views = scheduledViews(
      [
        {
          id: "p1",
          name: "Digest",
          body: "b",
          product: "general",
          folderId: null,
          days: [1, 2, 3, 4, 5],
          runTime: "08:00",
          pausedAt: null,
          lastRunOn: null,
          runs: [
            { id: "r1", manual: true, status: "sent", detail: null, conversationId: "c1", openedAt: null, createdAt: created },
            { id: "r2", manual: false, status: "sent", detail: null, conversationId: "c2", openedAt: created, createdAt: created },
            { id: "r3", manual: false, status: "missed", detail: null, conversationId: null, openedAt: null, createdAt: created }
          ]
        },
        { id: "p2", name: "Late", body: "b", product: "general", folderId: "f", days: [1], runTime: "18:45", pausedAt: created, lastRunOn: null, runs: [] }
      ],
      MONDAY,
      SEVEN_PM
    );
    expect(views[0]).toMatchObject({
      daysLabel: "Every weekday",
      timeOffered: true,
      paused: false,
      nextRun: "2026-10-26T08:00:00.000Z",
      runs: [
        { id: "r1", manual: true, label: "Ran", conversationId: "c1", opened: false, at: created.toISOString() },
        { id: "r2", opened: true },
        { id: "r3", label: "Missed", opened: true }
      ]
    });
    expect(views[1]).toMatchObject({ timeOffered: false, paused: true, nextRun: null, folderId: "f" });
  });
});
