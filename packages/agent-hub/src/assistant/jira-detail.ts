// What the supervisor makes of `twg jira workitem` answers for the jira_epic and jira_issue lookups: Jira's rich-text
// description as plain text, the acceptance criteria found in it, and an epic's stories, cut down to what the hub
// accepts. Pure. See "Atlassian lookups" in dtsse-agent-hub's docs/agent-api.md.
import type { JiraEpicFound, JiraIssueFound, JiraStoryFound } from "../wire.ts";

export const JIRA_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;
export const MAX_EPIC_STORIES = 200;
export const MAX_RESUME_TOKEN = 2000;
// A page's resume token: how many of the stories of the page that starts at the cursor were already taken, then that
// cursor, which twg gives as base64 and is empty for the first page.
const RESUME_TOKEN_RE = /^(\d{1,4}):([A-Za-z0-9+/=_-]*)$/;
const MAX_SUMMARY = 200;
const MAX_STATUS = 100;
const MAX_DESCRIPTION = 4000;
const MAX_CRITERION = 2000;
const MAX_CRITERIA = 50;
// The hub reads at most 256 KiB of an answer; what the stories add up to is kept well inside it.
const MAX_ANSWER_BYTES = 200_000;
const FIELDS = "summary,description,issuetype,parent,status";
const JSON_OUTPUT = ["-o", "json", "--output-summary=none"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function oneLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.replace(/\s+/g, " ").trim();
  return text === "" ? null : cut(text, max);
}

/** The `twg` arguments that read one issue. */
export function issueArgs(key: string): string[] {
  return ["jira", "workitem", "get", key, `--fields=${FIELDS}`, ...JSON_OUTPUT];
}

/** What a resume token says: the cursor of the page to read and how many of its stories to pass over; null for one that is not a token. */
export function parseResumeToken(token: string): { cursor: string; skip: number } | null {
  const match = token.length > MAX_RESUME_TOKEN ? null : RESUME_TOKEN_RE.exec(token);
  return match === null ? null : { skip: Number(match[1]), cursor: match[2] as string };
}

/** The `twg` arguments that read a page of an epic's stories in Jira's rank order, from the page `after` names (a resume token) or the first. */
export function storiesArgs(epicKey: string, after: string | null = null): string[] {
  const cursor = after === null ? "" : (parseResumeToken(after)?.cursor ?? "");
  return [
    "jira",
    "workitem",
    "query",
    `--jql=parent = ${epicKey} AND issuetype = Story ORDER BY Rank ASC`,
    `--first=${MAX_EPIC_STORIES}`,
    ...(cursor === "" ? [] : [`--after=${cursor}`]),
    "--fields=summary,description,status",
    ...JSON_OUTPUT
  ];
}

type Block = Record<string, unknown>;

const INLINE = new Set(["text", "hardBreak", "mention", "emoji", "inlineCard"]);

function inline(node: unknown): string {
  const record = asRecord(node);
  if (record === null) {
    return "";
  }
  switch (record.type) {
    case "text":
      return typeof record.text === "string" ? record.text : "";
    case "hardBreak":
      return "\n";
    case "mention":
      return typeof asRecord(record.attrs)?.text === "string" ? (asRecord(record.attrs)?.text as string) : "";
    case "emoji":
      return typeof asRecord(record.attrs)?.text === "string" ? (asRecord(record.attrs)?.text as string) : "";
    case "inlineCard":
      return typeof asRecord(record.attrs)?.url === "string" ? (asRecord(record.attrs)?.url as string) : "";
    default:
      return children(record).map(inline).join("");
  }
}

function children(node: Block): unknown[] {
  return Array.isArray(node.content) ? node.content : [];
}

function listLines(node: Block, ordered: boolean, depth: number): string[] {
  const lines: string[] = [];
  for (const [index, item] of children(node).entries()) {
    const marker = ordered ? `${index + 1}.` : "-";
    const parts = children(asRecord(item) ?? {});
    const [first, ...rest] = parts.map((part) => blockLines(part, depth + 1));
    const indent = "  ".repeat(depth);
    lines.push(`${indent}${marker} ${(first ?? []).join(" ").trim()}`);
    for (const more of rest) {
      lines.push(...more);
    }
  }
  return lines;
}

function blockLines(node: unknown, depth = 0): string[] {
  const record = asRecord(node);
  if (record === null) {
    return [];
  }
  switch (record.type) {
    case "paragraph":
      return inline(record).split("\n");
    case "heading": {
      const level = Number(asRecord(record.attrs)?.level);
      return [`${"#".repeat(Number.isInteger(level) && level >= 1 && level <= 6 ? level : 2)} ${inline(record)}`];
    }
    case "bulletList":
      return listLines(record, false, depth);
    case "orderedList":
      return listLines(record, true, depth);
    case "rule":
      return ["---"];
    case "codeBlock":
      return ["```", ...inline(record).split("\n"), "```"];
    case "table":
      return children(record).flatMap((row) => [
        children(asRecord(row) ?? {})
          .map((cell) =>
            children(asRecord(cell) ?? {})
              .map((part) => blockLines(part, depth).join(" "))
              .join(" ")
          )
          .join(" | ")
      ]);
    default: {
      const inner = children(record);
      return inner.some((child) => INLINE.has(String(asRecord(child)?.type))) ? inline(record).split("\n") : inner.flatMap((child) => blockLines(child, depth));
    }
  }
}

/** A description as plain text: Jira's rich text (a string already, for an older site) with a blank line between blocks. */
export function descriptionText(description: unknown): string {
  if (typeof description === "string") {
    return description.trim();
  }
  const doc = asRecord(description);
  if (doc === null) {
    return "";
  }
  const blocks = children(doc).map((block) => blockLines(block).join("\n").trim());
  return blocks.filter((block) => block !== "").join("\n\n");
}

export type Criterion = { title: string; gherkin: string };

const CRITERIA_HEADING = /^(?:#{1,6}\s*)?\**acceptance criteria\**:?\s*$/i;
const CRITERION_LABEL = /^(?:AC\s?\d+|scenario(?: outline)?(?:\s+\d+)?)/i;
const LEADING_SEPARATORS = /^[\s:.\-–—)]+/;

/**
 * The label and the rest of a line that starts a criterion, such as `AC01: Title`, `**Scenario 2**: Title` or
 * `### Scenario Outline`: any markdown heading marks and bold asterisks around the label are skipped. Null for any other line.
 */
function criterionStart(line: string): { label: string; rest: string } | null {
  let at = 0;
  while (at < 6 && line[at] === "#") {
    at++;
  }
  if (at > 0) {
    while (/\s/.test(line[at] ?? "")) {
      at++;
    }
  }
  while (line[at] === "*") {
    at++;
  }
  const label = CRITERION_LABEL.exec(line.slice(at))?.[0];
  if (label === undefined) {
    return null;
  }
  at += label.length;
  while (line[at] === "*") {
    at++;
  }
  return { label, rest: line.slice(at) };
}

/** `text` without the horizontal rules, and blank lines, that end it: a line scan, since a pattern for them backtracks. */
function withoutTrailingRules(text: string): string {
  const lines = text.split("\n");
  let end = lines.length;
  while (end > 1) {
    const line = (lines[end - 1] as string).trim();
    if (line !== "" && line !== "---") {
      break;
    }
    end--;
  }
  return lines.slice(0, end).join("\n");
}

function trimmedBody(lines: readonly string[]): string {
  return cut(withoutTrailingRules(lines.join("\n")).trim(), MAX_CRITERION);
}

/**
 * The story and its acceptance criteria out of a description. A criterion starts at a line such as `AC01: Title` or
 * `Scenario: Title`, and runs to the next; its title is the rest of that line, or the whole of it when nothing
 * follows, and its Gherkin the lines after. Under an "Acceptance criteria" heading with no such lines the section is
 * one criterion. A description with neither is all story.
 */
export function splitStory(text: string): { story: string; criteria: Criterion[] } {
  const lines = text.split("\n");
  const heading = lines.findIndex((line) => CRITERIA_HEADING.test(line.trim()));
  const firstStart = lines.findIndex((line, index) => index > heading && criterionStart(line.trim()) !== null);
  let storyEnd = heading;
  if (heading === -1) {
    storyEnd = firstStart === -1 ? lines.length : firstStart;
  }
  const story = withoutTrailingRules(lines.slice(0, storyEnd).join("\n")).trim();
  const found: { title: string; body: string[] }[] = [];
  for (const line of lines.slice(heading === -1 ? storyEnd : heading + 1)) {
    const start = criterionStart(line.trim());
    const last = found.at(-1);
    if (start !== null) {
      const rest = start.rest.replace(LEADING_SEPARATORS, "").trim();
      found.push({ title: rest === "" ? start.label.trim() : rest, body: [] });
    } else if (last !== undefined) {
      last.body.push(line);
    } else if (line.trim() !== "") {
      found.push({ title: "Acceptance criteria", body: [line] });
    }
  }
  return { story, criteria: found.slice(0, MAX_CRITERIA).map(({ title, body }) => ({ title: cut(title, MAX_SUMMARY), gherkin: trimmedBody(body) })) };
}

function statusName(fields: Block): string | null {
  return oneLine(asRecord(fields.status)?.name, MAX_STATUS);
}

/** Jira's answers put an issue's fields at its top level or under `fields`, according to the command. */
function fieldsOf(issue: Block): Block {
  return asRecord(issue.fields) ?? issue;
}

function story(raw: unknown): JiraStoryFound | null {
  const issue = asRecord(raw);
  if (issue === null || typeof issue.key !== "string" || !JIRA_KEY_RE.test(issue.key)) {
    return null;
  }
  const fields = fieldsOf(issue);
  const summary = oneLine(fields.summary, MAX_SUMMARY);
  if (summary === null) {
    return null;
  }
  const split = splitStory(descriptionText(fields.description));
  return { key: issue.key, summary, description: cut(split.story, MAX_DESCRIPTION), acceptance_criteria: split.criteria, status: statusName(fields) };
}

/** The one issue in \`twg jira workitem get\`'s answer, or null when it is not one. */
export function parseIssue(stdout: string): JiraIssueFound | null {
  let data: unknown;
  try {
    const parsed = asRecord(JSON.parse(stdout));
    data = parsed?.ok === false ? undefined : parsed?.data;
  } catch {
    return null;
  }
  const issue = asRecord(Array.isArray(data) ? data[0] : data);
  const found = story(issue);
  if (issue === null || found === null) {
    return null;
  }
  const fields = fieldsOf(issue);
  const type = oneLine(asRecord(fields.issuetype)?.name, MAX_STATUS);
  if (type === null) {
    return null;
  }
  const parent = asRecord(fields.parent)?.key;
  return { ...found, type, parent_key: typeof parent === "string" && JIRA_KEY_RE.test(parent) ? parent : null };
}

/**
 * An epic and one page of its stories from the two answers. Stories are kept in the order Jira gave, from the one `after`
 * (the token a previous page ended with) names, until `MAX_EPIC_STORIES` or the answer's size is reached. With `paging`,
 * `next` is the token to read the rest from, exactly after the last story kept, and is left out when nothing remains.
 * Stories that remain when no token can be given, or when the caller cannot take one, leave the page `truncated`.
 */
export function parseEpic(
  epic: Pick<JiraIssueFound, "key" | "summary">,
  storiesStdout: string,
  after: string | null = null,
  paging = true
): JiraEpicFound | null {
  let issues: unknown;
  let pageInfo: Record<string, unknown> | null;
  try {
    const parsed = asRecord(JSON.parse(storiesStdout));
    issues = parsed?.ok === false ? undefined : asRecord(parsed?.data)?.issues;
    pageInfo = asRecord(parsed?.pageInfo);
  } catch {
    return null;
  }
  const resume = after === null ? { cursor: "", skip: 0 } : parseResumeToken(after);
  if (!Array.isArray(issues) || resume === null) {
    return null;
  }
  const stories: JiraStoryFound[] = [];
  let bytes = 0;
  let taken = resume.skip;
  for (const raw of issues.slice(resume.skip, resume.skip + MAX_EPIC_STORIES)) {
    const found = story(raw);
    if (found !== null) {
      bytes += Buffer.byteLength(JSON.stringify(found));
      if (bytes > MAX_ANSWER_BYTES && stories.length > 0) {
        break;
      }
      stories.push(found);
    }
    taken++;
  }
  const nextCursor = pageInfo?.hasNextPage === true && typeof pageInfo.nextCursor === "string" && pageInfo.nextCursor !== "" ? pageInfo.nextCursor : null;
  const cutShort = taken < issues.length;
  const candidate = cutShort ? `${taken}:${resume.cursor}` : nextCursor === null ? null : `0:${nextCursor}`;
  const next = paging && candidate !== null && parseResumeToken(candidate) !== null ? candidate : null;
  const more = cutShort || pageInfo?.hasNextPage === true;
  return { key: epic.key, summary: epic.summary, stories, ...(next !== null ? { next } : more ? { truncated: true } : {}) };
}
