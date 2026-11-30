import { describe, expect, it } from "vitest";
import { MAX_BODY } from "../messages/limits.ts";
import {
  type GenerateScenariosInput,
  generateScenariosBody,
  generationRequest,
  inputsOf,
  MAX_JIRA_KEYS,
  MAX_STORIES,
  parseJiraKeys
} from "./scenario-generation.ts";

const NOW = new Date("2026-11-30T10:00:00.000Z");

function input(over: Partial<GenerateScenariosInput> = {}): GenerateScenariosInput {
  return { jiraKeys: [], stories: "", linkLabel: null, sources: [], epic: null, ...over };
}

function request(over: Partial<Parameters<typeof generationRequest>[0]> = {}) {
  return generationRequest({
    projectId: "p1",
    projectName: "Claims",
    links: [{ label: "Version 1", origin: "https://claims.example.com" }],
    signInOrigins: ["https://idam-sim.example.com"],
    secretNames: ["PASSWORD"],
    input: input({ jiraKeys: ["HDPI-10"] }),
    now: NOW,
    ...over
  });
}

function bodyOf(over: Partial<Parameters<typeof generationRequest>[0]> = {}): string {
  const made = request(over);
  if ("error" in made) {
    throw new Error(made.error);
  }
  return made.body;
}

describe("generateScenariosBody", () => {
  it("should accept epics alone, and stories alone", () => {
    expect(generateScenariosBody.safeParse({ jiraKeys: ["HDPI-1"] }).success).toBe(true);
    expect(generateScenariosBody.safeParse({ stories: "Feature: x" }).success).toBe(true);
  });

  it("should refuse a request with neither epics nor stories", () => {
    const result = generateScenariosBody.safeParse({ jiraKeys: [], stories: "  " });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("give at least one Jira epic key or some stories");
  });

  it("should refuse a key that is not a Jira key, too many keys, and stories past the limit", () => {
    expect(generateScenariosBody.safeParse({ jiraKeys: ["nope"] }).success).toBe(false);
    expect(generateScenariosBody.safeParse({ jiraKeys: Array.from({ length: MAX_JIRA_KEYS + 1 }, (_, i) => `A-${i + 1}`) }).success).toBe(false);
    expect(generateScenariosBody.safeParse({ stories: "x".repeat(MAX_STORIES + 1) }).success).toBe(false);
  });

  it("should drop repeated keys, trim the stories and take no link label as null", () => {
    expect(generateScenariosBody.parse({ jiraKeys: ["HDPI-1", "HDPI-1"], stories: " Feature " })).toEqual({
      jiraKeys: ["HDPI-1"],
      stories: "Feature",
      linkLabel: null,
      sources: [],
      epic: null
    });
  });
});

describe("inputsOf", () => {
  it("should keep the epics, file names and link, and not the stories", () => {
    expect(inputsOf(input({ jiraKeys: ["HDPI-1"], stories: "secret text", sources: ["a.feature"], linkLabel: "V1" }))).toEqual({
      jiraKeys: ["HDPI-1"],
      sources: ["a.feature"],
      linkLabel: "V1"
    });
  });
});

describe("parseJiraKeys", () => {
  it("should split on commas, spaces and lines, upper-case, and drop repeats", () => {
    expect(parseJiraKeys("hdpi-1, HDPI-2\nhdpi-1;ABC-3")).toEqual({ keys: ["HDPI-1", "HDPI-2", "ABC-3"], invalid: [] });
  });

  it("should list what is not a key", () => {
    expect(parseJiraKeys("HDPI-1 oops 12")).toEqual({ keys: ["HDPI-1"], invalid: ["oops", "12"] });
  });

  it("should answer nothing for blank text", () => {
    expect(parseJiraKeys("  ")).toEqual({ keys: [], invalid: [] });
  });
});

describe("generationRequest", () => {
  it("should name the project, its id, links, sign-in origins and the secret names, never values", () => {
    const made = request();

    expect(made).toMatchObject({ product: "general", title: "Write scenarios: Claims, Monday 30 November" });
    const body = bodyOf();
    expect(body).toContain('"Claims"');
    expect(body).toContain("project id is p1");
    expect(body).toContain("- Version 1: https://claims.example.com");
    expect(body).toContain("- https://idam-sim.example.com");
    expect(body).toContain("- PASSWORD");
  });

  it("should ask for a group and a scenario per epic and story, and point at the skill, the CLI and the report", () => {
    const body = bodyOf();

    expect(body).toContain("Jira epics: HDPI-10");
    expect(body).toContain("one group per epic");
    expect(body).toContain("feedback-scenarios skill");
    expect(body).toContain("feedback scenarios put <project id>");
    expect(body).toContain("feedback scenarios test <project id>");
    expect(body).toContain("`{{uuid}}`");
    expect(body).toContain("which stories you could not script and why");
  });

  it("should include the pasted stories and the files they came from", () => {
    const body = bodyOf({ input: input({ stories: "Rule: A landlord can start", sources: ["claim.feature"] }) });

    expect(body).toContain("(from claim.feature)");
    expect(body).toContain("<stories>\nRule: A landlord can start\n</stories>");
    expect(body).not.toContain("Jira epics:");
  });

  it("should say so when no sign-in service or secret is set, and when the project has no live link", () => {
    const body = bodyOf({ signInOrigins: [], secretNames: [], links: [] });

    expect(body).toContain("none are configured");
    expect(body).toContain("(none)");
    expect(body).toContain("the project has no live link");
  });

  it("should tell the assistant to use the chosen link on every scenario", () => {
    const body = bodyOf({ input: input({ jiraKeys: ["HDPI-1"], linkLabel: "Version 1" }) });

    expect(body).toContain('set "linkLabel": "Version 1" on each');
  });

  it("should say a scenario names its link when the project has several and none was chosen", () => {
    const body = bodyOf({
      links: [
        { label: "A", origin: "https://a.example.com" },
        { label: "B", origin: "https://b.example.com" }
      ]
    });

    expect(body).toContain('A scenario says which link it is for with "linkLabel"');
  });

  it("should refuse a message that would not fit the limit", () => {
    const made = request({ secretNames: Array.from({ length: 1000 }, (_, i) => `SECRET_${i}_${"x".repeat(40)}`) });

    expect(made).toEqual({ error: expect.stringContaining("too long for one message") });
    expect(MAX_BODY).toBeGreaterThan(MAX_STORIES);
  });

  it("should fit the most stories a generation takes", () => {
    const made = request({ input: input({ stories: "x".repeat(MAX_STORIES) }) });

    expect("error" in made).toBe(false);
  });

  it("should scope the request to an epic's stories and say a push fills the existing ones in, when given an epic", () => {
    const body = bodyOf({ input: input({ stories: "### A story (HDPI-2)\n\nAs a landlord", epic: { title: "Claims", jiraKey: "HDPI-1" } }) });

    expect(body).toContain('under the epic "Claims", Jira key HDPI-1');
    expect(body).toContain("Do not add or remove stories");
    expect(body).toContain("### A story (HDPI-2)");
    expect(body).not.toContain("Stories I have pasted");
    expect(body).toContain("nothing is deleted");
  });

  it("should list the epic's key with the keys a generation was started from", () => {
    expect(inputsOf(input({ epic: { title: "Claims", jiraKey: "HDPI-1" } })).jiraKeys).toEqual(["HDPI-1"]);
    expect(inputsOf(input({ jiraKeys: ["HDPI-1"], epic: { title: "Claims", jiraKey: "HDPI-1" } })).jiraKeys).toEqual(["HDPI-1"]);
    expect(inputsOf(input({ epic: { title: "Claims", jiraKey: null } })).jiraKeys).toEqual([]);
  });

  it("should take an epic without a key in the request body", () => {
    const parsed = generateScenariosBody.parse({ stories: "s", epic: { title: "Claims" } });

    expect(parsed.epic).toEqual({ title: "Claims", jiraKey: null });
  });
});
