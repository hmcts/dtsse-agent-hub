"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import type { FetchedStory, StoriesAdded } from "@/app/_actions/feedback";
import { jiraKeyFrom } from "@/feedback/jira-source";
import type { ScenarioGroupView } from "@/feedback/scenario-store";
import type { ActionResult } from "@/web/action";
import { FIELD, PRIMARY, plural, SECONDARY } from "./look";
import { call } from "./parts";

/** What the two forms do, handed down from the server like the rest of the page's actions. */
export interface ScenarioFormActions {
  addEpic: (input: {
    projectId: unknown;
    title: unknown;
    jira: unknown;
    importStories: unknown;
  }) => Promise<ActionResult<{ id: string; imported: StoriesAdded | null }>>;
  fetchStory: (input: { projectId: unknown; jira: unknown }) => Promise<ActionResult<{ story: FetchedStory }>>;
  addScenario: (input: { groupId: unknown; scenario: unknown }) => Promise<ActionResult>;
}

/** What importing an epic's stories came to, in a sentence for a status line. */
export function importedText(counts: StoriesAdded): string {
  const added = plural(counts.added, "story", "stories");
  const untouched = counts.skipped === 0 && counts.left === 0 && !counts.truncated && !counts.incomplete;
  let head = untouched ? "Nothing changed in Jira" : "No stories were updated or added";
  if (counts.updated > 0) {
    head = `Updated ${plural(counts.updated, "story", "stories")}${counts.added > 0 ? ` and added ${counts.added}` : ""} from Jira`;
  } else if (counts.added > 0) {
    head = `Added ${added} from Jira`;
  }
  const skipped = counts.skipped === 0 ? "" : `; ${counts.skipped} ${counts.skipped === 1 ? "was" : "were"} already in another epic`;
  const left = counts.left === 0 ? "" : ` ${plural(counts.left, "story", "stories")} did not fit in the epic or the project; make room, then import again.`;
  const cut = counts.truncated ? " The epic has more stories than can be imported at once." : "";
  const unread = counts.incomplete ? " Jira could not be read for the rest of the epic's stories; import again to add them." : "";
  return `${head}${skipped}.${left}${cut}${unread}`;
}

/** What importing into a newly created epic came to: it has nothing to update, so an empty import is said plainly. */
function newEpicImportedText(counts: StoriesAdded): string {
  if (counts.added === 0 && counts.updated === 0 && counts.left === 0 && !counts.truncated && !counts.incomplete) {
    return counts.skipped === 0
      ? "No stories were found in Jira."
      : `Its ${plural(counts.skipped, "story", "stories")} ${counts.skipped === 1 ? "is" : "are"} already in other epics.`;
  }
  return importedText(counts);
}

/** What an action came to, announced to a screen reader as a status when it worked and as an alert when it did not. */
export function Message({ id, ok, children }: Readonly<{ id: string; ok: boolean; children: React.ReactNode }>) {
  const className = `whitespace-pre-wrap text-[13px] ${ok ? "text-asst-ok" : "text-asst-error"}`;
  return ok ? (
    <output id={id} className={`block ${className}`}>
      {children}
    </output>
  ) : (
    <p id={id} role="alert" className={className}>
      {children}
    </p>
  );
}

/** Adds an epic by name, or by its Jira link or key, and with a key can bring its user stories in as scenarios. */
export function AddEpicForm({ projectId, first, actions }: Readonly<{ projectId: string; first: boolean; actions: ScenarioFormActions }>) {
  const router = useRouter();
  const ids = useId();
  const [title, setTitle] = useState("");
  const [jira, setJira] = useState("");
  const [importStories, setImportStories] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const linked = jira.trim() !== "";
  const keyed = linked && jiraKeyFrom(jira) !== null;
  const problem = linked && !keyed ? "Enter a Jira link such as https://hmcts.atlassian.net/browse/HDPI-123, or a key such as HDPI-123." : null;

  async function submit(): Promise<void> {
    if (!linked && title.trim() === "") {
      setMessage({ ok: false, text: "Name the epic, or give its Jira link or key." });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await call(() => actions.addEpic({ projectId, title, jira, importStories: keyed && importStories }));
    setBusy(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    setTitle("");
    setJira("");
    setMessage({ ok: true, text: result.imported === null ? "Epic added." : `Epic added. ${newEpicImportedText(result.imported)}` });
    router.refresh();
  }

  const errorId = `${ids}-error`;
  const hintId = `${ids}-hint`;
  const linkProblem = problem !== null;
  const submitLabel = importStories && keyed ? "Adding and importing…" : "Adding…";
  return (
    <form
      method="post"
      noValidate
      aria-labelledby={`${ids}-heading`}
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 id={`${ids}-heading`} className="text-[15px] font-semibold">
        {first ? "Add an epic to start" : "Add an epic"}
      </h2>
      {first ? (
        <p className="text-[13px] text-asst-muted">Stories are grouped under epics, so a project needs at least one before you can add a story.</p>
      ) : null}
      <div className="flex flex-wrap items-start gap-3">
        <label className="flex min-w-[16rem] flex-col gap-1 text-[13px]" htmlFor={`${ids}-name`}>
          <span>Name</span>
          <input id={`${ids}-name`} value={title} autoComplete="off" onChange={(event) => setTitle(event.target.value)} className={FIELD} />
        </label>
        <div className="flex min-w-[16rem] flex-1 flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-jira`}>Jira epic link or key</label>
          <input
            id={`${ids}-jira`}
            value={jira}
            autoComplete="off"
            aria-invalid={linkProblem}
            aria-describedby={linkProblem ? `${hintId} ${errorId}` : hintId}
            onChange={(event) => setJira(event.target.value)}
            className={FIELD}
          />
          <span id={hintId} className="text-[12px] text-asst-muted">
            Optional. With a link, the name can be left blank and is taken from the epic.
          </span>
          {linkProblem ? (
            <span id={errorId} className="text-[12px] text-asst-error">
              {problem}
            </span>
          ) : null}
        </div>
      </div>
      {keyed ? (
        <label className="flex items-center gap-2 text-[13px]" htmlFor={`${ids}-import`}>
          <input id={`${ids}-import`} type="checkbox" checked={importStories} onChange={(event) => setImportStories(event.target.checked)} />
          <span>Import its user stories as scenarios</span>
        </label>
      ) : null}
      {message === null ? null : (
        <Message id={`${ids}-message`} ok={message.ok}>
          {message.text}
        </Message>
      )}
      <div>
        <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy}>
          {busy ? submitLabel : "Add epic"}
        </button>
      </div>
    </form>
  );
}

interface CriterionRow {
  key: number;
  title: string;
  gherkin: string;
}

/** Adds one user story to an epic, by hand or filled in from its Jira issue. */
export function AddStoryForm({
  projectId,
  groups,
  links,
  actions
}: Readonly<{ projectId: string; groups: readonly ScenarioGroupView[]; links: readonly { id: string; label: string }[]; actions: ScenarioFormActions }>) {
  const router = useRouter();
  const ids = useId();
  const [groupId, setGroupId] = useState(groups[0]?.id ?? "");
  const [jira, setJira] = useState("");
  const [title, setTitle] = useState("");
  const [story, setStory] = useState("");
  const [background, setBackground] = useState("");
  const [criteria, setCriteria] = useState<CriterionRow[]>([]);
  const [linkId, setLinkId] = useState("");
  const [nextKey, setNextKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const selected = groups.some((group) => group.id === groupId) ? groupId : (groups[0]?.id ?? "");

  async function fetchFromJira(): Promise<void> {
    setFetching(true);
    setMessage(null);
    const result = await call(() => actions.fetchStory({ projectId, jira }));
    setFetching(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    const fetched = result.story;
    setJira(fetched.jiraKey);
    setTitle(fetched.title);
    setStory(fetched.story);
    setCriteria(fetched.acceptanceCriteria.map((criterion, index) => ({ key: nextKey + index, ...criterion })));
    setNextKey(nextKey + fetched.acceptanceCriteria.length);
    const epic = groups.find((group) => group.jiraKey !== null && group.jiraKey === fetched.epicKey);
    if (epic !== undefined) {
      setGroupId(epic.id);
    }
    setMessage({ ok: true, text: `Filled in from ${fetched.jiraKey}. Check it before adding.` });
  }

  async function submit(): Promise<void> {
    if (title.trim() === "" || story.trim() === "") {
      setMessage({ ok: false, text: "Give the story a title and its text." });
      return;
    }
    setBusy(true);
    setMessage(null);
    const scenario = {
      title,
      jiraKey: jira,
      story,
      background,
      linkId,
      acceptanceCriteria: criteria
        .filter((row) => row.title.trim() !== "" || row.gherkin.trim() !== "")
        .map(({ title: name, gherkin }) => ({ title: name, gherkin }))
    };
    const result = await call(() => actions.addScenario({ groupId: selected, scenario }));
    setBusy(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    setJira("");
    setTitle("");
    setStory("");
    setBackground("");
    setCriteria([]);
    setMessage({ ok: true, text: "Story added. It has no set-up yet." });
    router.refresh();
  }

  return (
    <form
      method="post"
      noValidate
      aria-labelledby={`${ids}-heading`}
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 id={`${ids}-heading`} className="text-[15px] font-semibold">
        Add a user story
      </h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-[14rem] flex-col gap-1 text-[13px]" htmlFor={`${ids}-epic`}>
          <span>Epic (required)</span>
          <select id={`${ids}-epic`} value={selected} required onChange={(event) => setGroupId(event.target.value)} className={FIELD}>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.title}
              </option>
            ))}
          </select>
        </label>
        {links.length < 2 ? null : (
          <label className="flex min-w-[10rem] flex-col gap-1 text-[13px]" htmlFor={`${ids}-link`}>
            <span>Link to try it on</span>
            <select id={`${ids}-link`} value={linkId} onChange={(event) => setLinkId(event.target.value)} className={FIELD}>
              <option value="">The first link</option>
              {links.map((link) => (
                <option key={link.id} value={link.id}>
                  {link.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[16rem] flex-1 flex-col gap-1 text-[13px]" htmlFor={`${ids}-jira`}>
          <span>Jira story link or key (optional)</span>
          <input id={`${ids}-jira`} value={jira} autoComplete="off" onChange={(event) => setJira(event.target.value)} className={FIELD} />
        </label>
        <button type="button" className={SECONDARY} disabled={fetching || jira.trim() === ""} aria-busy={fetching} onClick={() => void fetchFromJira()}>
          {fetching ? "Fetching…" : "Fetch"}
        </button>
      </div>
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-title`}>
        <span>Title</span>
        <input id={`${ids}-title`} value={title} required onChange={(event) => setTitle(event.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-story`}>
        <span>Story</span>
        <textarea id={`${ids}-story`} value={story} required rows={4} onChange={(event) => setStory(event.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-background`}>
        <span>Background</span>
        <textarea id={`${ids}-background`} value={background} rows={3} onChange={(event) => setBackground(event.target.value)} className={FIELD} />
      </label>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-[13px] font-medium">Acceptance criteria</legend>
        {criteria.map((row, index) => (
          <div key={row.key} className="flex flex-col gap-1 rounded-lg border border-asst-line p-2">
            <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-ac-${row.key}-title`}>
              <span>Criterion {index + 1} title</span>
              <input
                id={`${ids}-ac-${row.key}-title`}
                value={row.title}
                onChange={(event) => setCriteria(criteria.map((other) => (other.key === row.key ? { ...other, title: event.target.value } : other)))}
                className={FIELD}
              />
            </label>
            <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-ac-${row.key}-gherkin`}>
              <span>Criterion {index + 1} Gherkin</span>
              <textarea
                id={`${ids}-ac-${row.key}-gherkin`}
                value={row.gherkin}
                rows={4}
                spellCheck={false}
                onChange={(event) => setCriteria(criteria.map((other) => (other.key === row.key ? { ...other, gherkin: event.target.value } : other)))}
                className={`${FIELD} font-mono`}
              />
            </label>
            <div>
              <button type="button" className={SECONDARY} onClick={() => setCriteria(criteria.filter((other) => other.key !== row.key))}>
                Remove criterion {index + 1}
              </button>
            </div>
          </div>
        ))}
        <div>
          <button
            type="button"
            className={SECONDARY}
            onClick={() => {
              setCriteria([...criteria, { key: nextKey, title: "", gherkin: "" }]);
              setNextKey(nextKey + 1);
            }}
          >
            Add a criterion
          </button>
        </div>
      </fieldset>
      {message === null ? null : (
        <Message id={`${ids}-message`} ok={message.ok}>
          {message.text}
        </Message>
      )}
      <div>
        <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy}>
          {busy ? "Adding…" : "Add story"}
        </button>
      </div>
    </form>
  );
}
