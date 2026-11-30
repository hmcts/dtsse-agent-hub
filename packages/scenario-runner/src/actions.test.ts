import { describe, expect, it } from "vitest";
import { fakePage } from "./__fixtures__/fakes.ts";
import { describeAction, looksLikeSelector, runBrowserAction } from "./actions.ts";
import { createOriginAllowlist } from "./origins.ts";
import { createScope } from "./template.ts";

const allowed = createOriginAllowlist(["https://a.test"]);
const scope = () => {
  const s = createScope({ target: "https://a.test", signIn: {}, secrets: { pw: "hunter2" } });
  s.set("ref", "42");
  return s;
};
const run = (action: Parameters<typeof runBrowserAction>[0], options?: Parameters<typeof fakePage>[0]) => {
  const { page, calls } = fakePage(options);
  return { done: runBrowserAction(action, page, scope(), "https://a.test", allowed, 100), calls };
};

describe("looksLikeSelector", () => {
  it.each(["#go", ".btn", "[data-x]", "button", "a.link", "form > input", "text=Hi", "//div", "input[name=x]"])("should treat %s as a selector", (value) => {
    expect(looksLikeSelector(value)).toBe(true);
  });

  it.each(["Continue", "Save and continue", "Sign in", "Start now"])("should treat %s as a name", (value) => {
    expect(looksLikeSelector(value)).toBe(false);
  });
});

describe("runBrowserAction", () => {
  it("should goto an address relative to the target", async () => {
    const { done, calls } = run({ goto: "/case/{{ref}}" });
    await done;
    expect(calls).toEqual([["goto", "https://a.test/case/42"]]);
  });

  it("should refuse to goto another origin", async () => {
    const { done, calls } = run({ goto: "https://evil.test/" });
    await expect(done).rejects.toThrow("not an origin this run may reach");
    expect(calls).toEqual([]);
  });

  it("should fill, check and select with templated values", async () => {
    const filled = run({ fill: "#pw", value: "{{secret:pw}}" });
    await filled.done;
    expect(filled.calls).toEqual([["fill", "#pw", "hunter2"]]);
    const checked = run({ check: "#agree" });
    await checked.done;
    expect(checked.calls).toEqual([["check", "#agree"]]);
    const selected = run({ select: "#type", value: "{{ref}}" });
    await selected.done;
    expect(selected.calls).toEqual([["select", "#type", "42"]]);
  });

  it("should render names into selectors", async () => {
    const filled = run({ fill: "#case-{{ref}}", value: "x" });
    await filled.done;
    const clicked = run({ click: "#case-{{ref}}" });
    await clicked.done;
    const waited = run({ waitFor: "#c-{{ref}}" });
    await waited.done;
    const expected = run({ expect: "#c-{{ref}}" });
    await expected.done;
    expect([filled.calls[0], clicked.calls[0], waited.calls[0], expected.calls[0]]).toEqual([
      ["fill", "#case-42", "x"],
      ["click", "#case-42"],
      ["waitFor", "#c-42"],
      ["waitFor", "#c-42"]
    ]);
  });

  it("should click a selector directly", async () => {
    const { done, calls } = run({ click: "#go" });
    await done;
    expect(calls).toEqual([["click", "#go"]]);
  });

  it("should click a name as a button, then a link, then text", async () => {
    const button = run({ click: "Continue" });
    await button.done;
    expect(button.calls.at(-1)).toEqual(["click", "button:Continue"]);

    const link = run({ click: "Continue" }, { counts: { "button:Continue": 0 } });
    await link.done;
    expect(link.calls.at(-1)).toEqual(["click", "link:Continue"]);

    const text = run({ click: "Continue" }, { counts: { "button:Continue": 0, "link:Continue": 0 } });
    await text.done;
    expect(text.calls.at(-1)).toEqual(["click", "text:Continue"]);
  });

  it("should not click a name that never appears", async () => {
    const { done, calls } = run({ click: "Continue" }, { counts: { "button:Continue": 0, "link:Continue": 0, "text:Continue": 0 } });
    await done;
    expect(calls.filter(([name]) => name === "click")).toEqual([]);
  });

  it("should wait for a selector", async () => {
    const { done, calls } = run({ waitFor: "#ready" });
    await done;
    expect(calls).toEqual([["waitFor", "#ready"]]);
  });

  it("should expect visibility, with text when given", async () => {
    const plain = run({ expect: "h1" });
    await plain.done;
    expect(plain.calls).toEqual([["waitFor", "h1"]]);
    const texty = run({ expect: "h1", text: "Case {{ref}}" });
    await texty.done;
    expect(texty.calls).toEqual([["waitFor", "h1[Case 42]"]]);
  });

  it("should say what was expected when it never appears", async () => {
    await expect(run({ expect: "h1" }, { failing: ["waitFor"] }).done).rejects.toThrow("expected h1 to be visible");
    await expect(run({ expect: "h1", text: "Done" }, { failing: ["waitFor"] }).done).rejects.toThrow('expected h1 to be visible and contain "Done"');
  });
});

describe("describeAction", () => {
  it("should name the action and its subject, never a value", () => {
    expect(describeAction({ fill: "#pw", value: "{{secret:pw}}" })).toBe("fill #pw");
    expect(describeAction({ goto: "/x" })).toBe("goto /x");
  });
});
