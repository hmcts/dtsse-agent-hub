import { describe, expect, it, vi } from "vitest";
import type { JiraEpicResult, JiraIssueResult, LookupResponse } from "../assistant/lookups.ts";
import { type JiraLookup, jiraKeyFrom, lookupFailure, readEpic, readIssue, storyFromJira } from "./jira-source.ts";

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
    expect(lookup).toHaveBeenCalledWith("jira_epic", "HDPI-1");
  });

  it("should read an issue", async () => {
    const lookup: JiraLookup = vi.fn().mockResolvedValue({ status: "done", results: [ISSUE] });

    expect(await readIssue(lookup, "HDPI-2")).toEqual({ ok: true, value: ISSUE });
    expect(lookup).toHaveBeenCalledWith("jira_issue", "HDPI-2");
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
