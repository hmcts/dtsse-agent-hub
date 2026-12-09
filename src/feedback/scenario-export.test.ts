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
    demo: null,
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

const LIVE = [{ id: "l1", label: "Prototype" }];

describe("scenarioImportJson", () => {
  it("should leave out empty optional fields, and keep the link, when a scenario has none", () => {
    const json = scenarioImportJson([group()], LIVE);

    expect(json.groups[0]).toEqual({
      title: "Make a claim",
      scenarios: [expect.not.objectContaining({ jiraKey: expect.anything(), background: expect.anything() })]
    });
    expect(json.groups[0]?.scenarios[0]?.linkLabel).toBe("Prototype");
  });

  it("should keep keys, background and acceptance criteria when they are set", () => {
    const criteria = [{ title: "It starts", gherkin: "Given a landlord" }];
    const json = scenarioImportJson(
      [group({ jiraKey: "HDPI-1", scenarios: [scenario({ jiraKey: "HDPI-2", background: "Signed in", acceptanceCriteria: criteria })] })],
      LIVE
    );

    expect(json.groups[0]).toMatchObject({ jiraKey: "HDPI-1", scenarios: [{ jiraKey: "HDPI-2", background: "Signed in", acceptanceCriteria: criteria }] });
  });

  it("should be accepted by the import schema when it is put back", () => {
    const json = scenarioImportJson([group({ jiraKey: "HDPI-1", scenarios: [scenario({ jiraKey: "HDPI-2", background: "x" })] })], LIVE);

    expect(scenarioImportBody.safeParse(json).success).toBe(true);
  });
});

describe("scenarioImportJson for a story with no set-up", () => {
  it("should leave out the recipe, and be accepted by the import schema when it is put back", () => {
    const json = scenarioImportJson([group({ scenarios: [scenario({ recipe: null, startPath: null })] })], LIVE);

    expect(json.groups[0]?.scenarios[0]).not.toHaveProperty("recipe");
    expect(scenarioImportBody.safeParse(json).success).toBe(true);
  });

  it("should say in the index that the story has no set-up", () => {
    expect(scenarioIndex([group({ scenarios: [scenario({ recipe: null, startPath: null })] })])[0]?.has_set_up).toBe(false);
  });
});

describe("scenarioImportJson for a story with a demo", () => {
  const demo = { goLive: ["Sign in first"], sections: [{ title: "Walkthrough", steps: [{ say: "I start here.", images: [{ name: "s01.png" }] }] }] };

  it("should write the demo out, and be accepted by the import schema with it unchanged when it is put back", () => {
    const json = scenarioImportJson([group({ scenarios: [scenario({ demo })] })], LIVE);

    expect(json.groups[0]?.scenarios[0]?.demo).toEqual(demo);
    const parsed = scenarioImportBody.parse(json);
    expect(parsed.groups[0]?.scenarios[0]?.demo).toEqual(demo);
  });

  it("should leave out the demo of a story with none", () => {
    expect(scenarioImportJson([group()], LIVE).groups[0]?.scenarios[0]).not.toHaveProperty("demo");
  });

  it("should say in the index which stories have a demo", () => {
    expect(scenarioIndex([group({ scenarios: [scenario({ demo })] })])[0]?.has_demo).toBe(true);
  });
});

describe("scenarioImportJson for a link that cannot be named", () => {
  it("should leave out the label of a revoked link, so the file puts back unchanged on the first live link", () => {
    const json = scenarioImportJson([group({ scenarios: [scenario({ linkId: "revoked", linkLabel: "Old" })] })], LIVE);

    expect(json.groups[0]?.scenarios[0]).not.toHaveProperty("linkLabel");
    expect(scenarioImportBody.safeParse(json).success).toBe(true);
  });

  it("should leave out a label two live links share", () => {
    const shared = [
      { id: "l1", label: "Prototype" },
      { id: "l2", label: "Prototype" }
    ];

    expect(scenarioImportJson([group()], shared).groups[0]?.scenarios[0]).not.toHaveProperty("linkLabel");
  });
});

describe("scenarioIndex", () => {
  it("should list each scenario with its group and last result", () => {
    expect(scenarioIndex([group({ scenarios: [scenario({ lastRunStatus: "passed" })] })])).toEqual([
      { id: "s1", title: "Start a claim", group_title: "Make a claim", jira_key: null, has_set_up: true, has_demo: false, last_run_status: "passed" }
    ]);
  });
});
