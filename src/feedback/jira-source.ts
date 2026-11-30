import type { JiraEpicResult, JiraIssueResult, JiraStoryAnswer, LookupKind, LookupResponse } from "../assistant/lookups.ts";
import { jiraKey } from "./jira-key.ts";
import type { NewStory } from "./scenario-store.ts";

/**
 * Reading Jira for the Scenarios page: an epic or story link or key to a key, the person's own assistant's answer to
 * the sentence a person is shown when there is none, and a Jira story to the scenario that is made from it. Pure; the
 * lookup itself is passed in, so what asks the pod is one place (`jira-lookup-store.ts`).
 */

/** Asks for one Jira issue, or an epic and its stories, by key, as the signed-in person. */
export type JiraLookup = (kind: Extract<LookupKind, "jira_epic" | "jira_issue">, key: string) => Promise<LookupResponse>;

export type Read<T> = { ok: true; value: T } | { ok: false; error: string };

const BROWSE_PATH = /\/browse\/([A-Za-z][A-Za-z0-9]+-\d+)(?:[/?#]|$)/;

/**
 * The issue key in what was typed or pasted: a bare key in either case, a `/browse/KEY` link, or any Jira link with
 * `selectedIssue=KEY` (a board or a backlog with the issue open). Null for anything else.
 */
export function jiraKeyFrom(input: string): string | null {
  const text = input.trim();
  const bare = jiraKey.safeParse(text.toUpperCase());
  if (bare.success) {
    return bare.data;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") {
    return null;
  }
  const candidate = url.searchParams.get("selectedIssue") ?? BROWSE_PATH.exec(url.pathname)?.[1];
  const parsed = candidate === undefined || candidate === null ? undefined : jiraKey.safeParse(candidate.toUpperCase());
  return parsed?.success ? parsed.data : null;
}

/** What to tell the person when their assistant could not give the answer. */
export function lookupFailure(response: LookupResponse): string {
  switch (response.status) {
    case "waking":
      return "Your assistant is starting so that it can read Jira as you. Wait a minute or two and try again.";
    case "unsupported":
      return "Your assistant needs an update before it can read Jira. It gets one the next time it restarts.";
    case "signed_out":
    case "signing_in":
      return "Your assistant is not signed in to Atlassian, so it cannot read Jira as you. Search for a Jira project in the Assistant's export settings to sign in, then try again.";
    case "timeout":
      return "Jira did not answer in time. Try again in a moment.";
    case "failed":
      return response.detail;
    case "done":
      return "Jira gave no answer. Try again.";
  }
}

async function read<T extends JiraEpicResult | JiraIssueResult>(lookup: JiraLookup, kind: "jira_epic" | "jira_issue", key: string): Promise<Read<T>> {
  const response = await lookup(kind, key);
  if (response.status !== "done") {
    return { ok: false, error: lookupFailure(response) };
  }
  const [found] = response.results;
  return found === undefined || !("key" in found) || found.key !== key ? { ok: false, error: lookupFailure(response) } : { ok: true, value: found as T };
}

export const readEpic = (lookup: JiraLookup, key: string) => read<JiraEpicResult>(lookup, "jira_epic", key);

export const readIssue = (lookup: JiraLookup, key: string) => read<JiraIssueResult>(lookup, "jira_issue", key);

/** The scenario a Jira story makes: its summary is the title, and a story with no description is its summary. */
export function storyFromJira(story: Pick<JiraStoryAnswer, "key" | "summary" | "description" | "acceptance_criteria">): NewStory {
  return {
    title: story.summary,
    jiraKey: story.key,
    story: story.description.trim() === "" ? story.summary : story.description,
    acceptanceCriteria: story.acceptance_criteria
  };
}
