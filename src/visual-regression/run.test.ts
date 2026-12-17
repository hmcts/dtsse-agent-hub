import { describe, expect, it } from "vitest";
import { canMove, durationText, hasEnded, isRunKind, isRunStatus, RUN_STATUSES, runExpiry } from "./run.ts";

describe("canMove", () => {
  it("should let a queued run start, be cancelled or be lost, and nothing else", () => {
    // Act
    const moves = RUN_STATUSES.filter((to) => canMove("queued", to));

    // Assert
    expect(moves).toEqual(["running", "cancelled", "interrupted"]);
  });

  it("should let a running run end any way", () => {
    // Act
    const moves = RUN_STATUSES.filter((to) => canMove("running", to));

    // Assert
    expect(moves).toEqual(["passed", "differs", "failed", "cancelled", "timed-out", "interrupted"]);
  });

  it("should keep an ended run as it is", () => {
    // Act
    const moves = RUN_STATUSES.filter((from) => hasEnded(from)).flatMap((from) => RUN_STATUSES.filter((to) => canMove(from, to)));

    // Assert
    expect(moves).toEqual([]);
  });
});

describe("runExpiry", () => {
  it("should expire a run its retention's days after it ended", () => {
    // Act
    const expiry = runExpiry(new Date("2026-12-03T10:00:00Z"), 30);

    // Assert
    expect(expiry.toISOString()).toBe("2027-01-02T10:00:00.000Z");
  });
});

describe("durationText", () => {
  const START = new Date("2026-12-03T10:00:00Z");

  it("should say nothing while a run has not started", () => {
    // Act
    const text = durationText(null, null);

    // Assert
    expect(text).toBeNull();
  });

  it("should count minutes under an hour", () => {
    // Act
    const text = durationText(START, new Date("2026-12-03T10:04:20Z"));

    // Assert
    expect(text).toBe("4 min");
  });

  it("should count hours and minutes from now while a run is running", () => {
    // Act
    const text = durationText(START, null, new Date("2026-12-03T11:12:00Z"));

    // Assert
    expect(text).toBe("1 h 12 min");
  });

  it("should leave out the minutes on a whole hour", () => {
    // Act
    const text = durationText(START, new Date("2026-12-03T12:00:00Z"));

    // Assert
    expect(text).toBe("2 h");
  });
});

describe("isRunKind and isRunStatus", () => {
  it("should know the kinds and statuses the migration allows, and nothing else", () => {
    // Act
    const known = [isRunKind("baseline"), isRunKind("check"), isRunKind("rerun"), isRunStatus("timed-out"), isRunStatus("done")];

    // Assert
    expect(known).toEqual([true, true, false, true, false]);
  });
});
