import { describe, expect, it } from "vitest";
import { scenarioImportJson, scenarioIndex } from "./scenario-export.ts";
import type { ScenarioGroupView, ScenarioView } from "./scenario-store.ts";
import { scenarioImportBody } from "./schemas.ts";

function scenario(over: Partial<ScenarioView> = {}): ScenarioView {
  return {
    id: "s1",
    groupId: "g1",
    linkId: "l1",
    linkLabel: "Prototype",
    title: "Start a claim",
    jiraKey: null,
    story: "As a landlord I want a claim.",
    background: "",
    acceptanceCriteria: [],
    recipe: { steps: [{ label: "Open", browser: [{ goto: "{{target}}/" }] }], start: "/start" },
    startPath: "/start",
    position: 0,
    lastRunStatus: null,
    lastRunAt: null,
    lastRunError: null,
    ...over
  };
}

const group = (over: Partial<ScenarioGroupView> = {}): ScenarioGroupView => ({
  id: "g1",
  title: "Make a claim",
  jiraKey: null,
  position: 0,
  scenarios: [scenario()],
  ...over
});

describe("scenarioImportJson", () => {
  it("should leave out empty optional fields, and keep the link, when a scenario has none", () => {
    const json = scenarioImportJson([group()]);

    expect(json.groups[0]).toEqual({
      title: "Make a claim",
      scenarios: [expect.not.objectContaining({ jiraKey: expect.anything(), background: expect.anything() })]
    });
    expect(json.groups[0]?.scenarios[0]?.linkLabel).toBe("Prototype");
  });

  it("should keep keys, background and acceptance criteria when they are set", () => {
    const criteria = [{ title: "It starts", gherkin: "Given a landlord" }];
    const json = scenarioImportJson([
      group({ jiraKey: "HDPI-1", scenarios: [scenario({ jiraKey: "HDPI-2", background: "Signed in", acceptanceCriteria: criteria })] })
    ]);

    expect(json.groups[0]).toMatchObject({ jiraKey: "HDPI-1", scenarios: [{ jiraKey: "HDPI-2", background: "Signed in", acceptanceCriteria: criteria }] });
  });

  it("should be accepted by the import schema when it is put back", () => {
    const json = scenarioImportJson([group({ jiraKey: "HDPI-1", scenarios: [scenario({ jiraKey: "HDPI-2", background: "x" })] })]);

    expect(scenarioImportBody.safeParse(json).success).toBe(true);
  });
});

describe("scenarioIndex", () => {
  it("should list each scenario with its group and last result", () => {
    expect(scenarioIndex([group({ scenarios: [scenario({ lastRunStatus: "passed" })] })])).toEqual([
      { id: "s1", title: "Start a claim", group_title: "Make a claim", jira_key: null, last_run_status: "passed" }
    ]);
  });
});
