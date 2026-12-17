import { type JiraEpicResult, type JiraIssueResult, type JiraStoryAnswer, type LookupKind, type LookupResponse, MAX_EPIC_PAGES } from "../assistant/lookups.ts";
import { jiraKey } from "./jira-key.ts";
import type { NewStory } from "./scenario-store.ts";

/**
 * Reading Jira for the Scenarios page: an epic or story link or key to a key, the person's own assistant's answer to
 * the sentence a person is shown when there is none, and a Jira story to the scenario that is made from it. Pure; the
 * lookup itself is passed in, so what asks the pod is one place (`jira-lookup-store.ts`).
 */

/** Asks for one Jira issue, or an epic and a page of its stories (the one `after` is the pod's token for, else the first), by key, as the signed-in person. */
export type JiraLookup = (kind: Extract<LookupKind, "jira_epic" | "jira_issue">, key: string, after?: string) => Promise<LookupResponse>;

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

async function read<T extends JiraEpicResult | JiraIssueResult>(
  lookup: JiraLookup,
  kind: "jira_epic" | "jira_issue",
  key: string,
  after?: string
): Promise<Read<T>> {
  const response = await lookup(kind, key, after);
  if (response.status !== "done") {
    return { ok: false, error: lookupFailure(response) };
  }
  const [found] = response.results;
  return found === undefined || !("key" in found) || found.key !== key ? { ok: false, error: lookupFailure(response) } : { ok: true, value: found as T };
}

/** An epic read in full, or as far as it could be: `incomplete` when a later page could not be read, which importing again can put right. */
export type EpicRead = JiraEpicResult & { incomplete?: boolean };

/** An epic and the first page of its stories, for when the stories themselves are not wanted. */
export const readEpicFirstPage = (lookup: JiraLookup, key: string) => read<EpicRead>(lookup, "jira_epic", key);

/**
 * An epic with all its stories, read a page at a time for as long as the pod gives a token to resume from. A pod that
 * cannot page never gives one, and a pod that gives one it cannot be resumed from, or past `MAX_EPIC_PAGES`, leaves
 * the epic `truncated` with the stories read so far. A later page that cannot be read leaves it `incomplete` instead.
 */
export async function readEpic(lookup: JiraLookup, key: string): Promise<Read<EpicRead>> {
  const first = await read<EpicRead>(lookup, "jira_epic", key);
  if (!first.ok) {
    return first;
  }
  const { next: firstNext, ...epic } = first.value;
  const stories = [...epic.stories];
  let truncated = epic.truncated === true;
  let incomplete = false;
  let next = firstNext;
  const seen = new Set<string>();
  for (let pages = 1; next !== undefined; pages++) {
    if (pages >= MAX_EPIC_PAGES || seen.has(next)) {
      truncated = true;
      break;
    }
    seen.add(next);
    const page = await read<JiraEpicResult>(lookup, "jira_epic", key, next).catch((): Read<JiraEpicResult> => ({ ok: false, error: "" }));
    if (!page.ok) {
      incomplete = true;
      break;
    }
    stories.push(...page.value.stories);
    truncated ||= page.value.truncated === true;
    next = page.value.next;
  }
  return { ok: true, value: { ...epic, stories, ...(truncated ? { truncated } : {}), ...(incomplete ? { incomplete } : {}) } };
}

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
