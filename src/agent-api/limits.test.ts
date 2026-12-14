import { describe, expect, it } from "vitest";
import { contentBytes, ENTRY_KEY_PATTERN } from "./limits.ts";

describe("ENTRY_KEY_PATTERN", () => {
  it.each([
    ["uuid-1:2", true],
    ["a_b-C9", true],
    ["has space", false],
    ["slash/in", false],
    ["", false]
  ])("should decide whether %j is an entry key", (key, expected) => {
    expect(ENTRY_KEY_PATTERN.test(key)).toBe(expected);
  });
});

describe("contentBytes", () => {
  it("should count the JSON in UTF-8 bytes when the content is not ASCII", () => {
    expect(contentBytes({ text: "a" })).toBe('{"text":"a"}'.length);
    expect(contentBytes({ text: "é" })).toBe('{"text":""}'.length + 2);
    expect(contentBytes({ text: "😀" })).toBe('{"text":""}'.length + 4);
  });
});
