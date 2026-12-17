import { describe, expect, it } from "vitest";
import { MAX_BATCH_ACTIONS, MAX_INPUT_BYTES, MAX_SUMMARY } from "./limits.ts";
import { actionsBody } from "./schema.ts";

const AT = "2026-12-14T09:00:00.000Z";

function action(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: "abc-123_DEF",
    tool_use_id: "toolu_01:a-b",
    tool_name: "Bash",
    summary: "yarn test",
    input: { command: "yarn test" },
    is_error: false,
    cwd: "/work/apps/pcs/pcs-api",
    repo: "apps/pcs/pcs-api",
    host: "laptop",
    occurred_at: AT,
    ...overrides
  };
}

function failure(actions: unknown[]): { path: string; message: string } {
  const result = actionsBody.safeParse({ actions });
  if (result.success) {
    throw new Error("expected the body to be refused");
  }
  const issue = result.error.issues[0]!;
  return { path: issue.path.join("."), message: issue.message };
}

describe("actionsBody", () => {
  it("should read the time as a date when an action is valid", () => {
    const result = actionsBody.parse({ actions: [action()] });

    expect(result.actions[0]?.occurred_at).toEqual(new Date(AT));
  });

  it("should accept null for cwd, repo and host and any JSON for input when the client has nothing to say", () => {
    const result = actionsBody.parse({
      actions: [action({ cwd: null, repo: null, host: null, input: { redacted: "ghp_[A-Za-z0-9]+" } }), action({ tool_use_id: "b", input: [1, "x", null] })]
    });

    expect(result.actions).toHaveLength(2);
  });

  it("should refuse an empty batch", () => {
    expect(failure([]).path).toBe("actions");
  });

  it("should refuse a batch over the cap", () => {
    expect(failure(Array.from({ length: MAX_BATCH_ACTIONS + 1 }, () => action())).path).toBe("actions");
  });

  it("should accept a batch at the cap", () => {
    expect(actionsBody.safeParse({ actions: Array.from({ length: MAX_BATCH_ACTIONS }, () => action()) }).success).toBe(true);
  });

  it.each([
    ["session_id", ""],
    ["session_id", "has space"],
    ["session_id", "a".repeat(129)],
    ["tool_use_id", ""],
    ["tool_use_id", "bad/id"],
    ["tool_use_id", "a".repeat(201)],
    ["tool_name", ""],
    ["tool_name", "a".repeat(201)],
    ["summary", "a".repeat(MAX_SUMMARY + 1)],
    ["is_error", "no"],
    ["cwd", "a".repeat(1025)],
    ["repo", "a".repeat(201)],
    ["host", "a".repeat(256)],
    ["occurred_at", "yesterday"],
    ["occurred_at", "2026-12-14T09:00:00"],
    ["occurred_at", "1999-12-31T23:59:59Z"],
    ["occurred_at", "3000-01-01T00:00:00Z"],
    ["occurred_at", "2999-12-31T23:59:59-05:00"]
  ])("should name %s when it is %j", (field, value) => {
    expect(failure([action({ [field]: value })]).path).toBe(`actions.0.${field}`);
  });

  it.each(["summary", "tool_name", "cwd", "repo", "host"])("should name %s when it holds a NUL character or half of a surrogate pair", (field) => {
    expect(failure([action({ [field]: "a\u0000b" })])).toEqual({
      path: `actions.0.${field}`,
      message: "must not contain a NUL character or half of a surrogate pair"
    });
    expect(failure([action({ [field]: "a\ud800b" })]).path).toBe(`actions.0.${field}`);
  });

  it.each([
    ["a NUL character", "x\u0000"],
    ["a lone surrogate", "\udc00"],
    ["a NUL in an object key", { "k\u0000": 1 }],
    ["a lone surrogate nested in an array", [{ a: ["\ud83d"] }]]
  ])("should refuse an input holding %s", (_, input) => {
    expect(failure([action({ input })]).path).toBe("actions.0.input");
  });

  it("should accept a paired surrogate in text and input", () => {
    expect(actionsBody.safeParse({ actions: [action({ summary: "😀", input: { text: "😀" } })] }).success).toBe(true);
  });

  it("should accept the first and last moments of the years allowed", () => {
    expect(
      actionsBody.safeParse({ actions: [action({ occurred_at: "2000-01-01T00:00:00Z" }), action({ tool_use_id: "b", occurred_at: "2999-12-31T23:59:59Z" })] })
        .success
    ).toBe(true);
  });

  it("should hold an input nested far deeper than the size limit allows as too large, not as an error", () => {
    let input: unknown = "x";
    for (let depth = 0; depth < 5000; depth += 1) {
      input = [input];
    }

    expect(failure([action({ input })]).path).toBe("actions.0.input");
  });

  it("should hold an input too deep for JSON.stringify as too large", () => {
    let input: unknown = "x";
    for (let depth = 0; depth < 200_000; depth += 1) {
      input = [input];
    }

    expect(failure([action({ input })]).path).toBe("actions.0.input");
  });

  it("should refuse an array of 150,000 elements as too large, not as an error", () => {
    const input = Array.from({ length: 150_000 }, () => 0);

    expect(failure([action({ input })]).path).toBe("actions.0.input");
  });

  it("should read input_json as the input when an action sends its input as a string of JSON", () => {
    const { input: _input, ...rest } = action();
    const answers = { "Leaving V077-V079 free is unsafe, or any of them?": "Yes" };
    const result = actionsBody.parse({ actions: [{ ...rest, input_json: JSON.stringify({ answers }) }] });
    expect(result.actions[0]?.input).toEqual({ answers });
    expect("input_json" in (result.actions[0] ?? {})).toBe(false);
  });

  it.each([
    ["input as well", { input: { a: 1 }, input_json: "{}" }, "cannot be sent with input"],
    ["something that is not a string", { input_json: { a: 1 } }, "must be a string of JSON"],
    ["text that is not JSON", { input_json: "{nope" }, "is not JSON"]
  ])("should refuse input_json naming the field when it comes with %s", (_label, fields, message) => {
    const { input: _input, ...rest } = action();
    const issue = failure([{ ...rest, ...fields }]);
    expect(issue.path).toBe("actions.0.input_json");
    expect(issue.message).toContain(message);
  });

  it("should measure input_json by the JSON it parses to, as it measures input, when the string escapes what it holds", () => {
    const { input: _input, ...rest } = action();
    const escaped = JSON.stringify({ a: "é".repeat(1000) }).replace(/é/g, "\\u00e9");
    expect(Buffer.byteLength(escaped, "utf8")).toBeGreaterThan(MAX_INPUT_BYTES);
    expect(actionsBody.safeParse({ actions: [{ ...rest, input_json: escaped }] }).success).toBe(true);
    expect(failure([{ ...rest, input_json: JSON.stringify({ a: "x".repeat(MAX_INPUT_BYTES) }) }]).path).toBe("actions.0.input");
  });

  it("should refuse a NUL character that input_json escapes, as it does in input", () => {
    const { input: _input, ...rest } = action();
    expect(failure([{ ...rest, input_json: JSON.stringify({ text: "a\u0000b" }) }]).path).toBe("actions.0.input");
  });

  it("should accept an empty summary", () => {
    expect(actionsBody.safeParse({ actions: [action({ summary: "" })] }).success).toBe(true);
  });

  it("should refuse an input over the byte limit when counted as UTF-8", () => {
    const fits = "é".repeat((MAX_INPUT_BYTES - 2) / 2);

    expect(actionsBody.safeParse({ actions: [action({ input: fits })] }).success).toBe(true);
    expect(failure([action({ input: `${fits}é` })]).path).toBe("actions.0.input");
  });

  it("should refuse a missing input", () => {
    const { input: _input, ...without } = action();

    expect(failure([without]).path).toBe("actions.0.input");
  });
});
