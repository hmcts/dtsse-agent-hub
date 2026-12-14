import { describe, expect, it } from "vitest";
import { actionFilters, actionRange, actionsHref, cursorOf, MAX_PERSON, MAX_Q, parseCursor, pickedPerson } from "./filters.ts";

const WINTER = new Date("2026-12-14T09:00:00.000Z");
const SUMMER_LATE = new Date("2026-07-15T23:30:00.000Z");

describe("actionFilters", () => {
  it("should default to the last seven days ending today when the query is empty", () => {
    expect(actionFilters({}, WINTER)).toEqual({ person: "", fromDate: "2026-12-08", toDate: "2026-12-14", q: "", before: undefined });
  });

  it("should take today in UK time when it is already tomorrow's date in UTC", () => {
    expect(actionFilters({}, SUMMER_LATE)).toMatchObject({ fromDate: "2026-07-10", toDate: "2026-07-16" });
  });

  it("should use the dates and text when they are given", () => {
    expect(actionFilters({ from: "2026-11-01", to: "2026-11-30", q: "  pcs-api  ", person: "abc-123" }, WINTER)).toEqual({
      person: "abc-123",
      fromDate: "2026-11-01",
      toDate: "2026-11-30",
      q: "pcs-api",
      before: undefined
    });
  });

  it.each(["", "yesterday", "2026-13-01", "2026-02-30", "2026-1-1", "2026-12-14T00:00"])("should ignore the date %j when it is not a calendar date", (date) => {
    expect(actionFilters({ from: date, to: date }, WINTER)).toMatchObject({ fromDate: "2026-12-08", toDate: "2026-12-14" });
  });

  it("should start the default week from the end date when only the end is given", () => {
    expect(actionFilters({ to: "2026-03-10" }, WINTER)).toMatchObject({ fromDate: "2026-03-04", toDate: "2026-03-10" });
  });

  it("should end on the start date when the end is before it", () => {
    expect(actionFilters({ from: "2026-12-10", to: "2026-12-01" }, WINTER)).toMatchObject({ fromDate: "2026-12-01", toDate: "2026-12-01" });
  });

  it("should use the first value when a parameter repeats", () => {
    expect(actionFilters({ q: ["one", "two"] }, WINTER).q).toBe("one");
  });

  it("should cap the text when it is longer than the limit", () => {
    expect(actionFilters({ q: "x".repeat(MAX_Q + 50) }, WINTER).q).toHaveLength(MAX_Q);
  });

  it.each(["has space", "a|b", "x".repeat(MAX_PERSON + 1), "../etc"])("should ignore the person %j when it is not a valid id", (person) => {
    expect(actionFilters({ person }, WINTER).person).toBe("");
  });

  it("should read a cursor when it is well formed", () => {
    expect(actionFilters({ before: "2026-12-14T09:00:00.123Z_42" }, WINTER).before).toEqual({ occurredAt: new Date("2026-12-14T09:00:00.123Z"), id: "42" });
  });
});

describe("years", () => {
  it.each(["9999-12-31", "0050-06-01", "1999-12-31", "3000-01-01"])("should ignore the date %j when it is outside 2000 to 2999", (date) => {
    const filters = actionFilters({ from: date, to: date }, WINTER);

    expect(filters).toMatchObject({ fromDate: "2026-12-08", toDate: "2026-12-14" });
    expect(Number.isNaN(actionRange(filters).to.getTime())).toBe(false);
  });

  it.each(["2000-01-01", "2999-12-31"])("should accept %s and give a valid range when it is the edge of the years allowed", (date) => {
    const range = actionRange(actionFilters({ from: date, to: date }, WINTER));

    expect(Number.isNaN(range.from.getTime()) || Number.isNaN(range.to.getTime())).toBe(false);
  });
});

describe("pickedPerson", () => {
  it("should be the person found when the hub knows them", () => {
    expect(pickedPerson({ oid: "a", name: "Ada" }, "a")).toEqual({ oid: "a", name: "Ada" });
  });

  it("should keep the filter, as an unknown person, when nobody has that oid", () => {
    expect(pickedPerson(undefined, "ghost")).toEqual({ oid: "ghost", name: "Unknown person (ghost)" });
  });

  it("should be nobody when no person is named", () => {
    expect(pickedPerson(undefined, "")).toBeNull();
  });
});

describe("parseCursor", () => {
  it.each([
    "",
    "42",
    "2026-12-14T09:00:00Z_42",
    "2026-12-14T09:00:00.123Z_",
    "2026-12-14T09:00:00.123Z_4x",
    "2026-12-14T09:00:00.123Z_1234567890123456789",
    "2026-13-14T09:00:00.123Z_1",
    "2026-02-30T09:00:00.123Z_1"
  ])("should refuse the cursor %j when it is malformed", (value) => {
    expect(parseCursor(value)).toBeUndefined();
  });

  it("should read back the cursor when cursorOf made it", () => {
    const row = { occurredAt: new Date("2026-07-01T12:34:56.789Z"), id: "9007199254740993" };

    expect(parseCursor(cursorOf(row))).toEqual(row);
  });
});

describe("actionRange", () => {
  it("should cover the whole of each UK day when the days are in winter", () => {
    expect(actionRange({ fromDate: "2026-12-08", toDate: "2026-12-14" })).toEqual({
      from: new Date("2026-12-08T00:00:00.000Z"),
      to: new Date("2026-12-15T00:00:00.000Z")
    });
  });

  it("should start and end at UK midnight when the days are in British Summer Time", () => {
    expect(actionRange({ fromDate: "2026-07-15", toDate: "2026-07-15" })).toEqual({
      from: new Date("2026-07-14T23:00:00.000Z"),
      to: new Date("2026-07-15T23:00:00.000Z")
    });
  });

  it("should include the evening of the last day when it is in summer and already tomorrow in UTC", () => {
    const { to } = actionRange({ fromDate: "2026-07-15", toDate: "2026-07-15" });

    expect(new Date("2026-07-15T22:59:59.999Z") < to).toBe(true);
    expect(new Date("2026-07-15T23:00:00.000Z") < to).toBe(false);
  });

  it("should run across the clock change when the days span it", () => {
    expect(actionRange({ fromDate: "2026-10-24", toDate: "2026-10-25" })).toEqual({
      from: new Date("2026-10-23T23:00:00.000Z"),
      to: new Date("2026-10-26T00:00:00.000Z")
    });
  });

  it("should carry the end over a month and year boundary when the last day is 31 December", () => {
    expect(actionRange({ fromDate: "2026-12-31", toDate: "2026-12-31" }).to).toEqual(new Date("2027-01-01T00:00:00.000Z"));
  });
});

describe("actionsHref", () => {
  it("should keep every filter and add the cursor when one is given", () => {
    expect(actionsHref({ person: "abc", fromDate: "2026-12-01", toDate: "2026-12-07", q: "pcs api" }, "2026-12-05T10:00:00.000Z_7")).toBe(
      "/hub/actions?person=abc&from=2026-12-01&to=2026-12-07&q=pcs+api&before=2026-12-05T10%3A00%3A00.000Z_7"
    );
  });

  it("should leave out the person and text when they are empty", () => {
    expect(actionsHref({ person: "", fromDate: "2026-12-01", toDate: "2026-12-07", q: "" })).toBe("/hub/actions?from=2026-12-01&to=2026-12-07");
  });
});
