import { describe, expect, it } from "vitest";
import { encodeEvent, runRequestSchema } from "./protocol.ts";

const recipe = { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/start" };

describe("encodeEvent", () => {
  it("should frame an event as one line of JSON", () => {
    expect(encodeEvent({ type: "step", index: 0, label: "Open" })).toBe('{"type":"step","index":0,"label":"Open"}\n');
  });
});

describe("runRequestSchema", () => {
  it("should default the sign-in origins and secrets to none", () => {
    expect(runRequestSchema.parse({ recipe, target: "https://a.test" })).toMatchObject({ signIn: {}, secrets: {} });
  });

  it.each([
    ["a recipe step with neither shape of its own", { recipe: { ...recipe, start: "nowhere" }, target: "https://a.test" }],
    ["an unknown field", { recipe, target: "https://a.test", extra: 1 }],
    ["a time over the cap", { recipe, target: "https://a.test", timeoutMs: 999_999 }],
    ["an unknown browser action", { recipe: { ...recipe, steps: [{ label: "x", browser: [{ hover: "#a" }] }] }, target: "https://a.test" }]
  ])("should refuse %s", (_name, body) => {
    expect(runRequestSchema.safeParse(body).success).toBe(false);
  });
});
