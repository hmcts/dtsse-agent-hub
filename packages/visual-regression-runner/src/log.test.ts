import { describe, expect, it, vi } from "vitest";
import { createRunLog, LOG_TAIL_CHARS } from "./log.ts";

const AT = () => new Date("2026-12-03T10:00:00.000Z");

describe("createRunLog", () => {
  it("should write each line with its time, and keep it for the hub", () => {
    // Arrange
    const written: string[] = [];
    const log = createRunLog(
      () => [],
      (text) => written.push(text),
      AT
    );

    // Act
    log.line("pages (3)");

    // Assert
    expect(written).toEqual(["2026-12-03T10:00:00.000Z pages (3)\n"]);
    expect(log.tail()).toBe("2026-12-03T10:00:00.000Z pages (3)\n");
  });

  it("should replace every secret, including one learnt after the log began", () => {
    // Arrange
    const secrets = ["hunter2"];
    const written: string[] = [];
    const log = createRunLog(
      () => secrets,
      (text) => written.push(text),
      AT
    );

    // Act
    log.line("signing in with hunter2");
    secrets.push("s3cret");
    log.line("token s3cret");

    // Assert
    expect(written.join("")).not.toMatch(/hunter2|s3cret/);
    expect(log.tail()).not.toMatch(/hunter2|s3cret/);
  });

  it("should keep only the end of a long log", () => {
    // Arrange
    const log = createRunLog(
      () => [],
      () => undefined,
      AT
    );

    // Act
    log.line("first");
    log.line("x".repeat(LOG_TAIL_CHARS));

    // Assert
    expect(log.tail()).toHaveLength(LOG_TAIL_CHARS);
    expect(log.tail()).not.toContain("first");
  });

  it("should write to standard output with the time now when given nowhere else", () => {
    // Arrange
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const log = createRunLog(() => []);

    // Act
    log.line("started");
    const calls = write.mock.calls.map(([text]) => text);
    write.mockRestore();

    // Assert
    expect(calls).toContainEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z started\n$/));
  });
});
