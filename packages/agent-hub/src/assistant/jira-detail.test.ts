import { describe, expect, it } from "vitest";
import { descriptionText, issueArgs, MAX_EPIC_STORIES, parseEpic, parseIssue, splitStory, storiesArgs } from "./jira-detail.ts";

const text = (value: string, marks: unknown[] = []) => ({ type: "text", text: value, marks });
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });

// Cut down from what `twg jira workitem get -o json` (twg 1.4.5) prints: the description is Atlassian Document Format.
const DESCRIPTION = {
  type: "doc",
  version: 1,
  content: [
    paragraph(text("USER STORY", [{ type: "strong" }])),
    paragraph(text("AS a clerk"), { type: "hardBreak" }, text("I WANT to review risks"), { type: "hardBreak" }, text("SO THAT I can set a level")),
    { type: "rule" },
    paragraph(text("AC01: Tab visibility"), { type: "hardBreak" }, text("GIVEN a claimant has applied"), { type: "hardBreak" }, text("THEN the tab shows")),
    paragraph(text("AC02: Risk level"), { type: "hardBreak" }, text("GIVEN a clerk is on the tab"))
  ]
};

describe("descriptionText", () => {
  it("should put a blank line between blocks and a line break where Jira has one", () => {
    expect(descriptionText(DESCRIPTION)).toBe(
      "USER STORY\n\nAS a clerk\nI WANT to review risks\nSO THAT I can set a level\n\n---\n\nAC01: Tab visibility\nGIVEN a claimant has applied\nTHEN the tab shows\n\nAC02: Risk level\nGIVEN a clerk is on the tab"
    );
  });

  it("should write headings, lists, code, tables and mentions as plain text", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 3 }, content: [text("Notes")] },
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [paragraph(text("one"))] },
            { type: "listItem", content: [paragraph(text("two"))] }
          ]
        },
        { type: "orderedList", content: [{ type: "listItem", content: [paragraph(text("first"))] }] },
        { type: "codeBlock", content: [text("a\nb")] },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [paragraph(text("x"))] },
                { type: "tableCell", content: [paragraph(text("y"))] }
              ]
            }
          ]
        },
        paragraph({ type: "mention", attrs: { text: "@Sam" } }, text(" see "), { type: "inlineCard", attrs: { url: "https://x.example/1" } }),
        { type: "panel", content: [paragraph(text("inside a panel"))] }
      ]
    };

    expect(descriptionText(doc)).toBe("### Notes\n\n- one\n- two\n\n1. first\n\n```\na\nb\n```\n\nx | y\n\n@Sam see https://x.example/1\n\ninside a panel");
  });

  it("should write an emoji, a nested list and a bare value in the content as text and skip what is not a node", () => {
    const doc = {
      type: "doc",
      content: [
        paragraph({ type: "emoji", attrs: { text: ":)" } }, { type: "emoji", attrs: {} }, "stray", null, text(" ok")),
        "stray",
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [paragraph(text("outer")), { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("inner"))] }] }]
            }
          ]
        }
      ]
    };

    expect(descriptionText(doc)).toBe(":) ok\n\n- outer\n  - inner");
  });

  it("should take a plain string and read anything else as empty", () => {
    expect(descriptionText("  plain ")).toBe("plain");
    expect(descriptionText(null)).toBe("");
    expect(descriptionText([])).toBe("");
  });
});

describe("splitStory", () => {
  it("should start a criterion at a bold or heading label, with or without a number, and at most six hashes", () => {
    expect(splitStory("Story\n**Scenario 2**: Hides it\nGiven x\n##### Scenario Outline\nGiven y\n####### AC3: not one\nThen z")).toEqual({
      story: "Story",
      criteria: [
        { title: "Hides it", gherkin: "Given x" },
        { title: "Scenario Outline", gherkin: "Given y\n####### AC3: not one\nThen z" }
      ]
    });
  });

  it("should end the story where the first AC line is, and make a criterion of each AC with its lines", () => {
    const { story, criteria } = splitStory(descriptionText(DESCRIPTION));

    expect(story).toBe("USER STORY\n\nAS a clerk\nI WANT to review risks\nSO THAT I can set a level");
    expect(criteria).toEqual([
      { title: "Tab visibility", gherkin: "GIVEN a claimant has applied\nTHEN the tab shows" },
      { title: "Risk level", gherkin: "GIVEN a clerk is on the tab" }
    ]);
  });

  it("should read Scenario lines and markdown headings as criteria", () => {
    const { story, criteria } = splitStory("As a clerk\n\n## Acceptance criteria\n\n### Scenario: Sees it\nGiven x\nThen y\n### Scenario: Hides it\nGiven z");

    expect(story).toBe("As a clerk");
    expect(criteria).toEqual([
      { title: "Sees it", gherkin: "Given x\nThen y" },
      { title: "Hides it", gherkin: "Given z" }
    ]);
  });

  it("should keep the section under an Acceptance criteria heading as one criterion when it has no AC lines", () => {
    expect(splitStory("As a clerk\n\nAcceptance criteria:\n- it shows\n- it hides")).toEqual({
      story: "As a clerk",
      criteria: [{ title: "Acceptance criteria", gherkin: "- it shows\n- it hides" }]
    });
  });

  it("should title a criterion by its label when nothing follows it on the line", () => {
    expect(splitStory("Story\n\nAC1\nGiven x").criteria).toEqual([{ title: "AC1", gherkin: "Given x" }]);
  });

  it("should keep all of a description with no criteria as the story, cutting the criteria it lists past the limits", () => {
    expect(splitStory("Just a story")).toEqual({ story: "Just a story", criteria: [] });
    const many = Array.from({ length: 60 }, (_, index) => `AC${index + 1}: t\nGiven x`).join("\n");

    expect(splitStory(many).criteria).toHaveLength(50);
    expect(splitStory(`AC1: ${"t".repeat(300)}\n${"g".repeat(3000)}`).criteria[0]).toEqual({ title: `${"t".repeat(199)}…`, gherkin: `${"g".repeat(1999)}…` });
  });

  it("should drop the rules and blank lines that end the story and each criterion", () => {
    expect(splitStory("Story\n\n---\n\n  ---  \nAC1: One\nGiven x\n---\n\n")).toEqual({ story: "Story", criteria: [{ title: "One", gherkin: "Given x" }] });
  });

  it("should read a description of many blank and rule lines in linear time", () => {
    const lines = Array.from({ length: 20_000 }, (_, index) => (index % 2 === 0 ? "   " : " --- ")).join("\n");
    const started = Date.now();

    expect(splitStory(`Story\n${lines}x`).story.startsWith("Story")).toBe(true);
    expect(splitStory(`Story\n${lines}`).story).toBe("Story");
    expect(splitStory(`AC1: t\n${"\n".repeat(50_000)}${" ".repeat(50_000)}x`).criteria).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

function issueOutput(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    apiVersion: "v2",
    command: "jira.workitem.get",
    data: [
      {
        id: "1",
        key: "HDPI-7350",
        summary: "Display tab",
        status: { name: "In Progress" },
        issuetype: { name: "Story" },
        parent: { key: "HDPI-9833", fields: { summary: "Assess" } },
        description: DESCRIPTION,
        ...over
      }
    ]
  });
}

describe("parseIssue", () => {
  it("should read the key, summary, type, parent, status, story and criteria", () => {
    expect(parseIssue(issueOutput())).toEqual({
      key: "HDPI-7350",
      summary: "Display tab",
      type: "Story",
      parent_key: "HDPI-9833",
      status: "In Progress",
      description: "USER STORY\n\nAS a clerk\nI WANT to review risks\nSO THAT I can set a level",
      acceptance_criteria: [
        { title: "Tab visibility", gherkin: "GIVEN a claimant has applied\nTHEN the tab shows" },
        { title: "Risk level", gherkin: "GIVEN a clerk is on the tab" }
      ]
    });
  });

  it("should read an issue with no parent, status or description, and one whose fields are under fields", () => {
    expect(parseIssue(issueOutput({ parent: undefined, status: undefined, description: null }))).toMatchObject({
      parent_key: null,
      status: null,
      description: ""
    });
    const nested = JSON.stringify({ data: { key: "HDPI-1", fields: { summary: "S", issuetype: { name: "Epic" } } } });

    expect(parseIssue(nested)).toMatchObject({ key: "HDPI-1", type: "Epic" });
  });

  it.each([
    ["not JSON", "oops"],
    ["twg's error", JSON.stringify({ ok: false, error: { statusCode: 404 } })],
    ["no issue", JSON.stringify({ data: [] })],
    ["a bad key", issueOutput({ key: "nope" })],
    ["no summary", issueOutput({ summary: " " })],
    ["no type", issueOutput({ issuetype: {} })]
  ])("should read nothing from %s", (_name, stdout) => {
    expect(parseIssue(stdout)).toBeNull();
  });
});

const EPIC = parseIssue(issueOutput({ key: "HDPI-9833", summary: "Assess Risk level", issuetype: { name: "Epic" } })) as NonNullable<
  ReturnType<typeof parseIssue>
>;

function storiesOutput(count: number, description = "As a clerk"): string {
  return JSON.stringify({
    data: {
      issues: Array.from({ length: count }, (_, index) => ({ key: `HDPI-${index + 1}`, summary: `Story ${index + 1}`, status: { name: "To Do" }, description }))
    }
  });
}

describe("parseEpic", () => {
  it("should keep the epic's key and summary and its stories in order", () => {
    const epic = parseEpic(EPIC, storiesOutput(3));

    expect(epic?.key).toBe("HDPI-9833");
    expect(epic?.summary).toBe("Assess Risk level");
    expect(epic?.stories.map((story) => story.key)).toEqual(["HDPI-1", "HDPI-2", "HDPI-3"]);
    expect(epic?.stories[0]).toEqual({ key: "HDPI-1", summary: "Story 1", description: "As a clerk", acceptance_criteria: [], status: "To Do" });
    expect(epic).not.toHaveProperty("truncated");
  });

  it("should say it is cut when Jira answers more stories than are kept", () => {
    const epic = parseEpic(EPIC, storiesOutput(MAX_EPIC_STORIES + 1));

    expect(epic?.stories).toHaveLength(MAX_EPIC_STORIES);
    expect(epic?.truncated).toBe(true);
  });

  it("should stop adding stories once the answer would be too large for the hub to read", () => {
    const epic = parseEpic(EPIC, storiesOutput(200, "x".repeat(3900)));

    expect(epic?.truncated).toBe(true);
    expect(epic?.stories.length).toBeLessThan(200);
    expect(epic?.stories.length).toBeGreaterThan(20);
  });

  it("should skip an issue that is not a story and read nothing from an answer that is not a list", () => {
    const stdout = JSON.stringify({ data: { issues: [{ key: "bad" }, { key: "HDPI-5", summary: "Kept" }] } });

    expect(parseEpic(EPIC, stdout)?.stories.map((story) => story.key)).toEqual(["HDPI-5"]);
    expect(parseEpic(EPIC, JSON.stringify({ data: {} }))).toBeNull();
    expect(parseEpic(EPIC, JSON.stringify({ ok: false }))).toBeNull();
    expect(parseEpic(EPIC, "oops")).toBeNull();
  });
});

describe("the twg arguments", () => {
  it("should pass the key as its own argument and ask for the fields it reads", () => {
    expect(issueArgs("HDPI-1")).toEqual([
      "jira",
      "workitem",
      "get",
      "HDPI-1",
      "--fields=summary,description,issuetype,parent,status",
      "-o",
      "json",
      "--output-summary=none"
    ]);
  });

  it("should query an epic's Stories in rank order, one more than are kept", () => {
    expect(storiesArgs("HDPI-1")).toContain("--jql=parent = HDPI-1 AND issuetype = Story ORDER BY Rank ASC");
    expect(storiesArgs("HDPI-1")).toContain("--limit=201");
  });
});
