import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { scenarioDemo, scenarioImportBody, scenarioRecipe } from "./schemas.ts";

const SKILL = fs.readFileSync(new URL("../../packages/agent-hub/plugins/feedback-scenarios/skills/feedback-scenarios/SKILL.md", import.meta.url), "utf8");

/** The fenced json blocks of the skill, in order. */
function jsonBlocks(): string[] {
  return [...SKILL.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => match[1] as string);
}

describe("the feedback-scenarios skill", () => {
  it("should show a file the import accepts", () => {
    const file = JSON.parse(jsonBlocks()[0] as string);

    expect(scenarioImportBody.safeParse(file).success).toBe(true);
  });

  it("should show a worked example the recipe schema accepts", () => {
    const worked = jsonBlocks().find((block) => block.includes("testing-support/accounts")) as string;

    const result = scenarioRecipe.safeParse(JSON.parse(worked));

    expect(result.error?.issues).toBeUndefined();
    expect(result.success).toBe(true);
    expect(JSON.parse(worked).steps[0].http.json.roles).toEqual([{ code: "citizen" }]);
  });

  it("should show a demo script the demo schema accepts, with pictures named as the upload takes them", () => {
    const demo = jsonBlocks().find((block) => block.includes('"goLive"')) as string;

    const result = scenarioDemo.safeParse(JSON.parse(demo));

    expect(result.error?.issues).toBeUndefined();
    expect(JSON.parse(demo).sections[0].steps[0].images[0].name).toBe("s01-start.png");
  });
});
