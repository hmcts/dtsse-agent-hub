import { describe, expect, it } from "vitest";
import { createScope, scrub } from "./template.ts";

const scope = () => createScope({ target: "https://a.test", signIn: { "idam.test": "https://idam.test" }, secrets: { password: "hunter2", empty: "" } });

describe("Scope", () => {
  it("should supply the built-ins", () => {
    const s = scope();
    expect(s.render("{{target}}/x")).toBe("https://a.test/x");
    expect(s.render("{{signIn:idam.test}}")).toBe("https://idam.test");
    expect(s.render("{{ secret:password }}")).toBe("hunter2");
    expect(s.render("{{uuid}}")).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.render("{{now}}")).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(s.render("{{uuid}}")).not.toBe(s.render("{{uuid}}"));
  });

  it("should declare vars in order, each able to use the ones before", () => {
    const s = scope();
    s.declare({ email: "{{uuid}}@x.test", greeting: "hi {{email}}" });
    expect(s.render("{{greeting}}")).toBe(`hi ${s.render("{{email}}")}`);
  });

  it("should take declare of nothing", () => {
    expect(() => scope().declare(undefined)).not.toThrow();
  });

  it("should hold captured values", () => {
    const s = scope();
    s.set("ref", "123");
    expect(s.render("/case/{{ref}}")).toBe("/case/123");
  });

  it("should refuse a name with no value", () => {
    expect(() => scope().render("{{missing}}")).toThrow("{{missing}} has no value");
    expect(() => scope().render("{{secret:nope}}")).toThrow("has no value");
    expect(() => scope().render("{{signIn:nope}}")).toThrow("has no value");
  });

  it("should render every string inside nested values", () => {
    const s = scope();
    s.set("a", "1");
    expect(s.renderDeep({ x: ["{{a}}", 2, { y: "{{a}}" }], z: null, w: true })).toEqual({ x: ["1", 2, { y: "1" }], z: null, w: true });
  });

  it("should list the secret values that are not empty", () => {
    expect(scope().secretValues()).toEqual(["hunter2"]);
  });
});

describe("scrub", () => {
  it("should replace every occurrence of every secret", () => {
    expect(scrub("bad hunter2 and hunter2 and tok", ["hunter2", "tok"])).toBe("bad *** and *** and ***");
  });
});
