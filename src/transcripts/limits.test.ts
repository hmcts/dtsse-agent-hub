import { describe, expect, it } from "vitest";
import { MAX_BATCH_ENTRIES, MAX_ENTRIES_PER_AGENT, MAX_ENTRY_CONTENT_BYTES, RETENTION_DAYS } from "./limits.ts";

describe("transcript limits", () => {
  it("should hold the limits the contract documents when read", () => {
    expect({ MAX_BATCH_ENTRIES, MAX_ENTRY_CONTENT_BYTES, RETENTION_DAYS, MAX_ENTRIES_PER_AGENT }).toEqual({
      MAX_BATCH_ENTRIES: 100,
      MAX_ENTRY_CONTENT_BYTES: 16_384,
      RETENTION_DAYS: 30,
      MAX_ENTRIES_PER_AGENT: 20_000
    });
  });
});
