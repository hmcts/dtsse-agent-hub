import { describe, expect, it, vi } from "vitest";
import type { JiraEpicResult, JiraIssueResult, LookupResponse } from "../assistant/lookups.ts";
import { MAX_EPIC_PAGES } from "../assistant/lookups.ts";
import { type JiraLookup, jiraKeyFrom, lookupFailure, readEpic, readEpicFirstPage, readIssue, storyFromJira } from "./jira-source.ts";

describe("jiraKeyFrom", () => {
  it.each([
    ["HDPI-123", "HDPI-123"],
    ["  hdpi-123 ", "HDPI-123"],
    ["https://hmcts.atlassian.net/browse/HDPI-123", "HDPI-123"],
    ["https://hmcts.atlassian.net/browse/HDPI-123?focusedCommentId=5", "HDPI-123"],
    ["https://hmcts.atlassian.net/browse/hdpi-123/", "HDPI-123"],
    ["https://hmcts.atlassian.net/jira/software/c/projects/HDPI/boards/720?selectedIssue=HDPI-77", "HDPI-77"],
    ["https://hmcts.atlassian.net/browse/HDPI-1?selectedIssue=HDPI-2", "HDPI-2"]
  ])("should read the key from %s", (input, key) => {
    expect(jiraKeyFrom(input)).toBe(key);
  });

  it.each([
    "",
    "HDPI",
    "123",
    "not a key",
    "http://hmcts.atlassian.net/browse/HDPI-1",
    "https://hmcts.atlassian.net/wiki/spaces/X",
    "https://x.example/?selectedIssue=bad"
  ])("should read no key from %j", (input) => {
    expect(jiraKeyFrom(input)).toBeNull();
  });
});

describe("lookupFailure", () => {
  it.each<[LookupResponse, RegExp]>([
    [{ status: "waking" }, /starting/],
    [{ status: "unsupported" }, /needs an update/],
    [{ status: "signed_out" }, /not signed in to Atlassian/],
    [{ status: "signing_in" }, /not signed in to Atlassian/],
    [{ status: "timeout" }, /did not answer in time/],
    [{ status: "failed", detail: "Jira has no HDPI-1" }, /Jira has no HDPI-1/],
    [{ status: "done", results: [] }, /no answer/]
  ])("should say what happened for %j", (response, words) => {
    expect(lookupFailure(response)).toMatch(words);
  });
});

const EPIC = { key: "HDPI-1", summary: "Claims", stories: [], url: "https://hmcts.atlassian.net/browse/HDPI-1" } satisfies JiraEpicResult;
const ISSUE = {
  key: "HDPI-2",
  summary: "Start",
  type: "Story",
  description: "As a landlord",
  acceptance_criteria: [],
  parent_key: "HDPI-1",
  status: null,
  url: "https://hmcts.atlassian.net/browse/HDPI-2"
} satisfies JiraIssueResult;

describe("readEpic and readIssue", () => {
  it("should ask for the kind and key and answer what was found", async () => {
    const lookup: JiraLookup = vi.fn().mockResolvedValue({ status: "done", results: [EPIC] });

    expect(await readEpic(lookup, "HDPI-1")).toEqual({ ok: true, value: EPIC });
    expect(lookup).toHaveBeenCalledWith("jira_epic", "HDPI-1", undefined);
  });

  it("should read an issue", async () => {
    const lookup: JiraLookup = vi.fn().mockResolvedValue({ status: "done", results: [ISSUE] });

    expect(await readIssue(lookup, "HDPI-2")).toEqual({ ok: true, value: ISSUE });
    expect(lookup).toHaveBeenCalledWith("jira_issue", "HDPI-2", undefined);
  });

  it("should say why when the assistant cannot answer", async () => {
    const lookup: JiraLookup = vi.fn().mockResolvedValue({ status: "signed_out" });

    expect(await readEpic(lookup, "HDPI-1")).toEqual({ ok: false, error: expect.stringContaining("not signed in to Atlassian") });
  });

  it("should treat no result, or another issue's, as no answer", async () => {
    const none: JiraLookup = vi.fn().mockResolvedValue({ status: "done", results: [] });
    const other: JiraLookup = vi.fn().mockResolvedValue({ status: "done", results: [ISSUE] });

    expect((await readIssue(none, "HDPI-2")).ok).toBe(false);
    expect((await readIssue(other, "HDPI-9")).ok).toBe(false);
  });
});

describe("readEpic over several pages", () => {
  const story = (n: number) => ({ key: `HDPI-${n}`, summary: `Story ${n}`, description: "", acceptance_criteria: [], status: null });
  const page = (stories: number[], next?: string): LookupResponse => ({
    status: "done",
    results: [{ ...EPIC, stories: stories.map(story), ...(next === undefined ? {} : { next }) }]
  });

  it("should ask for each page from the token the one before gave, and join the stories into one epic", async () => {
    const lookup = vi
      .fn<JiraLookup>()
      .mockResolvedValueOnce(page([1, 2], "2:a"))
      .mockResolvedValueOnce(page([3], "0:b"))
      .mockResolvedValueOnce(page([4]));

    const read = await readEpic(lookup, "HDPI-1");

    expect(read).toEqual({ ok: true, value: { ...EPIC, stories: [1, 2, 3, 4].map(story) } });
    expect(lookup.mock.calls).toEqual([
      ["jira_epic", "HDPI-1", undefined],
      ["jira_epic", "HDPI-1", "2:a"],
      ["jira_epic", "HDPI-1", "0:b"]
    ]);
  });

  it("should read one page and no more from a pod that gives no token, as an older pod does", async () => {
    const lookup = vi.fn<JiraLookup>().mockResolvedValue({ status: "done", results: [{ ...EPIC, stories: [story(1)], truncated: true }] });

    expect(await readEpic(lookup, "HDPI-1")).toEqual({ ok: true, value: { ...EPIC, stories: [story(1)], truncated: true } });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("should keep the stories read and say the rest could not be read when a later page cannot be read", async () => {
    const unsupported = vi
      .fn<JiraLookup>()
      .mockResolvedValueOnce(page([1], "1:a"))
      .mockResolvedValueOnce({ status: "unsupported" });
    const refused = vi
      .fn<JiraLookup>()
      .mockResolvedValueOnce(page([1], "1:a"))
      .mockRejectedValueOnce(new Error("429"));

    expect(await readEpic(unsupported, "HDPI-1")).toEqual({ ok: true, value: { ...EPIC, stories: [story(1)], incomplete: true } });
    expect(await readEpic(refused, "HDPI-1")).toEqual({ ok: true, value: { ...EPIC, stories: [story(1)], incomplete: true } });
  });

  it("should read only the first page for readEpicFirstPage, token or not", async () => {
    const lookup = vi.fn<JiraLookup>().mockResolvedValue(page([1], "1:a"));

    expect(await readEpicFirstPage(lookup, "HDPI-1")).toMatchObject({ ok: true, value: { summary: EPIC.summary } });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("should fail when the first page cannot be read", async () => {
    expect(await readEpic(vi.fn<JiraLookup>().mockResolvedValue({ status: "timeout" }), "HDPI-1")).toMatchObject({ ok: false });
  });

  it("should stop at a repeated token, and at the most pages, and say the epic is cut", async () => {
    const same = vi.fn<JiraLookup>().mockResolvedValue(page([1], "1:a"));
    const endless = vi.fn<JiraLookup>().mockImplementation(async (_kind, _key, after) => page([1], `${Number(after?.split(":")[0] ?? 0) + 1}:a`));

    expect(await readEpic(same, "HDPI-1")).toMatchObject({ ok: true, value: { stories: [story(1), story(1)], truncated: true } });
    expect(same).toHaveBeenCalledTimes(2);
    expect(await readEpic(endless, "HDPI-1")).toMatchObject({ ok: true, value: { truncated: true } });
    expect(endless).toHaveBeenCalledTimes(MAX_EPIC_PAGES);
  });
});

describe("storyFromJira", () => {
  it("should make the title of the summary and the story of the description", () => {
    expect(
      storyFromJira({ key: "HDPI-2", summary: "Start", description: "As a landlord", acceptance_criteria: [{ title: "AC1", gherkin: "Given x" }] })
    ).toEqual({
      title: "Start",
      jiraKey: "HDPI-2",
      story: "As a landlord",
      acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }]
    });
  });

  it("should use the summary as the story when the description is empty", () => {
    expect(storyFromJira({ key: "HDPI-2", summary: "Start", description: " ", acceptance_criteria: [] }).story).toBe("Start");
  });
});
