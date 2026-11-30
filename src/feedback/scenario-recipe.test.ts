import { describe, expect, it } from "vitest";
import { checkRecipeTemplates, isBuiltin, referencedNames, renderTemplate, templateNames } from "./scenario-recipe.ts";

describe("renderTemplate", () => {
  it("should replace every reference with its value", () => {
    expect(renderTemplate("{{target}}/cases/{{ id }}?a={{id}}", { target: "https://x.test", id: "7" })).toBe("https://x.test/cases/7?a=7");
  });

  it("should leave a string with no references as it is", () => {
    expect(renderTemplate("/start", {})).toBe("/start");
  });

  it("should read a built-in with a colon in its name", () => {
    expect(renderTemplate("{{signIn:judge}}", { "signIn:judge": "cookie" })).toBe("cookie");
  });

  it("should throw for a name it was not given", () => {
    expect(() => renderTemplate("/a/{{missing}}", { other: "1" })).toThrow("{{missing}} is not defined");
  });

  it("should not read a name off the object's prototype", () => {
    expect(() => renderTemplate("{{toString}}", {})).toThrow("is not defined");
  });
});

describe("referencedNames", () => {
  it("should list names in order with repeats", () => {
    expect(referencedNames("{{a}} {{ b }} {{a}} {single} {{}}")).toEqual(["a", "b", "a"]);
  });
});

describe("isBuiltin", () => {
  it.each(["uuid", "now", "target", "signIn:judge", "secret:api-key"])("should accept %s", (name) => {
    expect(isBuiltin(name)).toBe(true);
  });

  it.each(["signIn:", "secret:a b", "other", "UUID", "signIn"])("should refuse %s", (name) => {
    expect(isBuiltin(name)).toBe(false);
  });
});

const recipe = {
  vars: { user: "{{uuid}}", email: "{{user}}@example.com" },
  steps: [
    { http: { method: "POST", url: "{{target}}/api/{{user}}", json: { email: "{{email}}", nested: ["{{now}}"] } }, capture: { caseId: { json: "id" } } },
    { browser: [{ goto: "/cases/{{caseId}}" }, { fill: "#a", value: "{{secret:pw}}" }] }
  ],
  start: "/cases/{{caseId}}"
};

describe("templateNames", () => {
  it("should find each use with where it is and its step", () => {
    const uses = templateNames(recipe);
    expect(uses).toContainEqual({ name: "uuid", path: "vars.user", step: null });
    expect(uses).toContainEqual({ name: "user", path: "vars.email", step: null });
    expect(uses).toContainEqual({ name: "now", path: "steps.0.http.json.nested.0", step: 0 });
    expect(uses).toContainEqual({ name: "caseId", path: "steps.1.browser.0.goto", step: 1 });
    expect(uses.at(-1)).toEqual({ name: "caseId", path: "start", step: null });
  });

  it("should find uses in a step's capture sources", () => {
    const uses = templateNames({ steps: [{ http: { url: "/" }, capture: { id: { text: { selector: "#{{a}}", regex: "{{b}}" } } } }], start: "/" });
    expect(uses.map((use) => [use.name, use.path])).toEqual([
      ["a", "steps.0.capture.id.text.selector"],
      ["b", "steps.0.capture.id.text.regex"]
    ]);
  });

  it("should find nothing in a recipe with no references", () => {
    expect(templateNames({ steps: [{ browser: [{ click: "Go" }] }], start: "/" })).toEqual([]);
  });
});

describe("checkRecipeTemplates", () => {
  it("should accept built-ins, declared vars and names captured by an earlier step", () => {
    expect(checkRecipeTemplates(recipe)).toEqual([]);
  });

  it("should report a name nothing defines", () => {
    expect(checkRecipeTemplates({ steps: [{ http: { url: "/{{nope}}" } }], start: "/" })).toEqual([{ name: "nope", path: "steps.0.http.url", step: 0 }]);
  });

  it("should report a name captured only by a later step", () => {
    const later = { steps: [{ browser: [{ goto: "/{{late}}" }] }, { http: { url: "/x" }, capture: { late: { json: "a" } } }], start: "/" };
    expect(checkRecipeTemplates(later).map((use) => use.name)).toEqual(["late"]);
  });

  it("should not let a step use what it captures itself", () => {
    const self = { steps: [{ http: { url: "/{{x}}" }, capture: { x: { json: "a" } } }], start: "/" };
    expect(checkRecipeTemplates(self).map((use) => use.name)).toEqual(["x"]);
  });

  it("should report a var that refers to one declared after it, or to itself", () => {
    const vars = { first: "{{second}}", second: "{{second}}" };
    expect(checkRecipeTemplates({ vars, steps: [], start: "/" }).map((use) => use.path)).toEqual(["vars.first", "vars.second"]);
  });

  it("should report a start path that uses an unknown name", () => {
    expect(checkRecipeTemplates({ steps: [], start: "/{{who}}" })).toEqual([{ name: "who", path: "start", step: null }]);
  });

  it("should let the start path use a name any step captured", () => {
    expect(checkRecipeTemplates({ steps: [{ http: { url: "/" }, capture: { id: { json: "a" } } }], start: "/{{id}}" })).toEqual([]);
  });
});
