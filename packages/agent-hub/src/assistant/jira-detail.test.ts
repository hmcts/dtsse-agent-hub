import { describe, expect, it } from "vitest";
import { descriptionText, issueArgs, MAX_EPIC_STORIES, parseEpic, parseIssue, parseResumeToken, splitStory, storiesArgs } from "./jira-detail.ts";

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

function storiesOutput(count: number, description = "As a clerk", pageInfo?: { hasNextPage: boolean; nextCursor?: string }, first = 1): string {
  return JSON.stringify({
    data: {
      issues: Array.from({ length: count }, (_, index) => ({
        key: `HDPI-${first + index}`,
        summary: `Story ${first + index}`,
        status: { name: "To Do" },
        description
      }))
    },
    ...(pageInfo === undefined ? {} : { pageInfo })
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

  it("should give the next page's cursor as the token when Jira says another page follows", () => {
    const epic = parseEpic(EPIC, storiesOutput(3, "As a clerk", { hasNextPage: true, nextCursor: "Q3Vyc29yMg==" }));

    expect(epic?.stories).toHaveLength(3);
    expect(epic?.next).toBe("0:Q3Vyc29yMg==");
    expect(epic).not.toHaveProperty("truncated");
  });

  it("should give no token and no truncation when the page is the last", () => {
    const epic = parseEpic(EPIC, storiesOutput(3, "As a clerk", { hasNextPage: false, nextCursor: "Q3Vyc29yMg==" }));

    expect(epic).not.toHaveProperty("next");
    expect(epic).not.toHaveProperty("truncated");
  });

  it("should say the epic is truncated when stories remain that no token can be given for", () => {
    for (const pageInfo of [
      { hasNextPage: true },
      { hasNextPage: true, nextCursor: "" },
      { hasNextPage: true, nextCursor: "a b;" },
      { hasNextPage: true, nextCursor: "A".repeat(2000) }
    ]) {
      const epic = parseEpic(EPIC, storiesOutput(3, "As a clerk", pageInfo));

      expect(epic).not.toHaveProperty("next");
      expect(epic?.truncated).toBe(true);
    }
  });

  it("should answer truncated with no token when the caller cannot page", () => {
    const epic = parseEpic(EPIC, storiesOutput(MAX_EPIC_STORIES + 1), null, false);
    const more = parseEpic(EPIC, storiesOutput(3, "As a clerk", { hasNextPage: true, nextCursor: "Q3Vyc29yMg==" }), null, false);

    expect(epic?.stories).toHaveLength(MAX_EPIC_STORIES);
    expect(epic).not.toHaveProperty("next");
    expect(epic?.truncated).toBe(true);
    expect(more).not.toHaveProperty("next");
    expect(more?.truncated).toBe(true);
    expect(parseEpic(EPIC, storiesOutput(3), null, false)).not.toHaveProperty("truncated");
  });

  it("should resume at the story after the last kept when a page holds more than the most kept", () => {
    const first = parseEpic(EPIC, storiesOutput(MAX_EPIC_STORIES + 1, "As a clerk", { hasNextPage: true, nextCursor: "TmV4dA==" }), "0:Q3Vyc29y");

    expect(first?.stories).toHaveLength(MAX_EPIC_STORIES);
    expect(first?.next).toBe(`${MAX_EPIC_STORIES}:Q3Vyc29y`);
  });

  it("should stop adding stories and resume exactly after the last kept when the answer would be too large for the hub to read", () => {
    const stdout = storiesOutput(200, "x".repeat(3900), { hasNextPage: true, nextCursor: "TmV4dA==" });
    const first = parseEpic(EPIC, stdout);
    const kept = first?.stories.length ?? 0;

    expect(kept).toBeLessThan(200);
    expect(kept).toBeGreaterThan(20);
    expect(first?.next).toBe(`${kept}:`);
    const second = parseEpic(EPIC, stdout, first?.next);
    expect(second?.stories[0]?.key).toBe(`HDPI-${kept + 1}`);
    expect(second?.next).toBe(`${kept + (second?.stories.length ?? 0)}:`);
  });

  it("should go on to the cursor after the page when the resume token takes the last of a cut page", () => {
    const stdout = storiesOutput(5, "As a clerk", { hasNextPage: true, nextCursor: "TmV4dA==" });

    const epic = parseEpic(EPIC, stdout, "3:Q3Vyc29y");

    expect(epic?.stories.map((story) => story.key)).toEqual(["HDPI-4", "HDPI-5"]);
    expect(epic?.next).toBe("0:TmV4dA==");
  });

  it("should count an issue as taken when it is skipped, so a resume does not read it again", () => {
    const stdout = JSON.stringify({ data: { issues: [{ key: "bad" }, { key: "HDPI-5", summary: "Kept" }, { key: "HDPI-6", summary: "Also" }] } });

    expect(parseEpic(EPIC, stdout, "2:")?.stories.map((story) => story.key)).toEqual(["HDPI-6"]);
  });

  it("should read nothing when the token is not one, and keep a story when it alone passes the size", () => {
    expect(parseEpic(EPIC, storiesOutput(2), "nope")).toBeNull();
    expect(parseEpic(EPIC, storiesOutput(2), "1:")?.stories).toHaveLength(1);
    expect(parseResumeToken("1:abc")).toEqual({ skip: 1, cursor: "abc" });
    expect(parseResumeToken("1:abc def")).toBeNull();
    expect(parseResumeToken(`1:${"A".repeat(2000)}`)).toBeNull();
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

  it("should query an epic's Stories in rank order a page at a time when given no token", () => {
    expect(storiesArgs("HDPI-1")).toContain("--jql=parent = HDPI-1 AND issuetype = Story ORDER BY Rank ASC");
    expect(storiesArgs("HDPI-1")).toContain("--first=200");
    expect(storiesArgs("HDPI-1").some((arg) => arg.startsWith("--after"))).toBe(false);
  });

  it("should start after the cursor of a resume token, and from the first page when the token has no cursor", () => {
    expect(storiesArgs("HDPI-1", "7:Q3Vyc29y")).toContain("--after=Q3Vyc29y");
    expect(storiesArgs("HDPI-1", "7:").some((arg) => arg.startsWith("--after"))).toBe(false);
    expect(storiesArgs("HDPI-1", "garbage").some((arg) => arg.startsWith("--after"))).toBe(false);
  });
});
