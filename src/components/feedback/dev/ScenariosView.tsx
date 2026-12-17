"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import type { StoriesAdded } from "@/app/_actions/feedback";
import { jiraIssueUrl } from "@/assistant/jira";
import { scenarioImportJson } from "@/feedback/scenario-export";
import type { ScenarioGroupView, ScenarioView } from "@/feedback/scenario-store";
import type { ScenarioTestResult } from "@/feedback/scenario-test";
import type { ActionResult } from "@/web/action";
import type { FeedbackScenariosPageData } from "@/web/feedback-data";
import { Badge, DANGER, FIELD, LINK, PRIMARY, plural, SECONDARY, when } from "./look";
import { call } from "./parts";
import { AddEpicForm, AddStoryForm, importedText, Message, type ScenarioFormActions } from "./ScenarioForms";
import { draftError, draftInput, EMPTY_DRAFT, type GenerationDraft, ScenarioGenerationFields } from "./ScenarioGenerationFields";

/** What the scenarios page does, each handed down from the server so this stays a client component of one page. */
export interface ScenarioActions extends ScenarioFormActions {
  importStories: (input: { groupId: unknown }) => Promise<ActionResult<StoriesAdded>>;
  renameEpic: (input: { groupId: unknown; title: unknown }) => Promise<ActionResult>;
  removeEpic: (input: { groupId: unknown }) => Promise<ActionResult>;
  moveEpic: (input: { groupId: unknown; direction: unknown }) => Promise<ActionResult>;
  import: (input: { projectId: unknown; json: unknown }) => Promise<ActionResult<{ groups: number; scenarios: number }>>;
  update: (input: { scenarioId: unknown; patch: unknown }) => Promise<ActionResult>;
  remove: (input: { scenarioId: unknown }) => Promise<ActionResult>;
  move: (input: { scenarioId: unknown; direction: unknown }) => Promise<ActionResult>;
  test: (input: { scenarioId: unknown }) => Promise<ActionResult<{ result: ScenarioTestResult }>>;
  setSecret: (input: { projectId: unknown; name: unknown; value: unknown }) => Promise<ActionResult<{ names: string[] }>>;
  clearSecret: (input: { projectId: unknown; name: unknown }) => Promise<ActionResult<{ names: string[] }>>;
  generate: (input: {
    projectId: unknown;
    jiraKeys: unknown;
    stories: unknown;
    linkLabel?: unknown;
    sources?: unknown;
    groupId?: unknown;
    rewrite?: unknown;
  }) => Promise<ActionResult<{ id: string }>>;
}

const EXAMPLE = `{
  "groups": [
    {
      "title": "Make a claim",
      "jiraKey": "HDPI-100",
      "scenarios": [
        {
          "title": "A landlord starts a claim",
          "story": "As a landlord I want to start a claim so that I can recover my property.",
          "recipe": {
            "steps": [{ "label": "Sign in", "browser": [{ "goto": "{{target}}/login" }] }],
            "start": "/start"
          }
        }
      ]
    }
  ]
}`;

/**
 * The team's scenarios: the epics and the stories in each, forms to add either, and what the Assistant writes set-ups
 * with. Importing and exporting the whole set as JSON is kept under Advanced.
 */
export function ScenariosView({ data, actions }: Readonly<{ data: FeedbackScenariosPageData; actions: ScenarioActions }>) {
  const { project, groups } = data;
  const editable = project.archivedAt === null;
  const liveLinks = project.links.filter((link) => link.revokedAt === null).map((link) => ({ id: link.id, label: link.label }));
  return (
    <div className="flex flex-col gap-6">
      {editable ? <AddEpicForm projectId={project.id} first={groups.length === 0} actions={actions} /> : null}
      {groups.length === 0 && !editable ? <p className="text-[13px] text-asst-muted">No scenarios were written for this project.</p> : null}
      {groups.length === 0 ? null : (
        <section aria-labelledby="epics-heading" className="flex flex-col gap-3">
          <h2 id="epics-heading" className="text-[15px] font-semibold">
            Epics
          </h2>
          {groups.map((group, index) => (
            <Epic
              key={group.id}
              projectId={project.id}
              group={group}
              actions={actions}
              editable={editable}
              first={index === 0}
              last={index === groups.length - 1}
              canGenerate={liveLinks.length > 0}
            />
          ))}
        </section>
      )}
      {editable && groups.length > 0 ? <AddStoryForm projectId={project.id} groups={groups} links={liveLinks} actions={actions} /> : null}
      {editable && groups.length > 0 ? <Secrets projectId={project.id} names={data.secretNames} actions={actions} /> : null}
      <Generations generations={data.generations} />
      <details className="rounded-xl border border-asst-line px-4 py-3">
        <summary className="cursor-pointer text-[14px] font-medium">Advanced: import or export JSON</summary>
        <div className="mt-3 flex flex-col gap-6">
          {editable ? <Import projectId={project.id} actions={actions} replaces={groups.length > 0} /> : null}
          <Export json={JSON.stringify(scenarioImportJson(groups, liveLinks), null, 2)} />
          {editable && groups.length === 0 ? <Secrets projectId={project.id} names={data.secretNames} actions={actions} /> : null}
          {editable ? <Generate projectId={project.id} links={liveLinks.map((link) => link.label)} actions={actions} /> : null}
        </div>
      </details>
    </div>
  );
}

function Export({ json }: Readonly<{ json: string }>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-[15px] font-semibold">
        Export as JSON
      </label>
      <textarea id={id} readOnly value={json} rows={8} spellCheck={false} className={`${FIELD} font-mono`} />
    </div>
  );
}

/** The buttons that move an epic up or down the project, each off where there is nowhere to go. */
function MoveEpic({
  title,
  busy,
  first,
  last,
  onMove
}: Readonly<{ title: string; busy: boolean; first: boolean; last: boolean; onMove: (direction: "up" | "down") => void }>) {
  return (
    <>
      <button type="button" className={SECONDARY} disabled={busy || first} aria-label={`Move ${title} up`} onClick={() => onMove("up")}>
        Move up
      </button>
      <button type="button" className={SECONDARY} disabled={busy || last} aria-label={`Move ${title} down`} onClick={() => onMove("down")}>
        Move down
      </button>
    </>
  );
}

/** One epic as a disclosure: its name and Jira key, what can be done with it, and its stories. */
function Epic({
  projectId,
  group,
  actions,
  editable,
  first,
  last,
  canGenerate
}: Readonly<{
  projectId: string;
  group: ScenarioGroupView;
  actions: ScenarioActions;
  editable: boolean;
  first: boolean;
  last: boolean;
  canGenerate: boolean;
}>) {
  const router = useRouter();
  const ids = useId();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(group.title);
  const [confirming, setConfirming] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<"import" | "generate" | "other" | null>(null);
  const [starting, setStarting] = useState<boolean | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const unsetUp = group.scenarios.filter((scenario) => scenario.recipe === null).length;
  const setUp = group.scenarios.length - unsetUp;

  async function run<T extends object>(
    kind: "import" | "generate" | "other",
    work: () => Promise<ActionResult<T>>,
    done?: (result: T) => string
  ): Promise<ActionResult<T>> {
    setBusy(kind);
    setMessage(null);
    const result = await call(work);
    setBusy(null);
    setConfirming(false);
    setChoosing(false);
    if (result.ok) {
      setMessage(done === undefined ? null : { ok: true, text: done(result) });
      router.refresh();
    } else {
      setMessage({ ok: false, text: result.error });
    }
    return result;
  }

  async function generate(rewrite: boolean): Promise<void> {
    setBusy("generate");
    setStarting(rewrite);
    setMessage(null);
    const result = await call(() => actions.generate({ projectId, jiraKeys: [], stories: "", groupId: group.id, rewrite }));
    if (result.ok) {
      router.push(`/assistant/${result.id}`);
      return;
    }
    setBusy(null);
    setStarting(null);
    setChoosing(false);
    setMessage({ ok: false, text: result.error });
  }

  return (
    <details open className="rounded-xl border border-asst-line">
      <summary aria-describedby={`${ids}-count`} className="flex cursor-pointer flex-wrap items-baseline gap-2 px-4 py-3 text-[15px] font-semibold">
        {group.title}
        {group.jiraKey === null ? null : (
          <a href={jiraIssueUrl(group.jiraKey)} target="_blank" rel="noreferrer" className={`text-[13px] font-normal ${LINK}`}>
            {group.jiraKey}
          </a>
        )}
        <span id={`${ids}-count`} className="text-[13px] font-normal text-asst-muted">
          {plural(group.scenarios.length, "story", "stories")}
        </span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-asst-line px-4 py-3">
        {editable ? (
          <div className="flex flex-wrap gap-2">
            {group.jiraKey === null ? null : (
              <button
                type="button"
                className={SECONDARY}
                disabled={busy !== null}
                aria-busy={busy === "import"}
                title="Updates each story's title, description and criteria from Jira, replacing edits made here, and adds new stories."
                onClick={() => void run("import", () => actions.importStories({ groupId: group.id }), importedText)}
              >
                {busy === "import" ? "Importing…" : "Import stories from Jira"}
              </button>
            )}
            {group.scenarios.length === 0 || !canGenerate ? null : (
              <WriteSetUps
                unsetUp={unsetUp}
                setUp={setUp}
                choosing={choosing}
                busy={busy !== null}
                starting={starting}
                onAsk={() => setChoosing(true)}
                onKeep={() => setChoosing(false)}
                onStart={(rewrite) => void generate(rewrite)}
              />
            )}
            <button type="button" className={SECONDARY} disabled={busy !== null} aria-expanded={renaming} onClick={() => setRenaming(!renaming)}>
              Rename
            </button>
            <MoveEpic
              title={group.title}
              busy={busy !== null}
              first={first}
              last={last}
              onMove={(direction) => void run("other", () => actions.moveEpic({ groupId: group.id, direction }))}
            />
            <DeleteEpic
              group={group}
              confirming={confirming}
              busy={busy !== null}
              onAsk={() => setConfirming(true)}
              onKeep={() => setConfirming(false)}
              onConfirm={() => void run("other", () => actions.removeEpic({ groupId: group.id }))}
            />
          </div>
        ) : null}
        {renaming ? (
          <RenameEpic
            id={`${ids}-rename`}
            title={title}
            busy={busy !== null}
            onChange={setTitle}
            onSave={() =>
              void run("other", () => actions.renameEpic({ groupId: group.id, title })).then((result) => {
                if (result.ok) {
                  setRenaming(false);
                }
              })
            }
          />
        ) : null}
        {message === null ? null : (
          <Message id={`${ids}-message`} ok={message.ok}>
            {message.text}
          </Message>
        )}
        {group.scenarios.length === 0 ? (
          <p className="text-[13px] text-asst-muted">No stories yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-asst-line rounded-xl border border-asst-line">
            {group.scenarios.map((scenario, index) => (
              <ScenarioRow
                key={scenario.id}
                scenario={scenario}
                actions={actions}
                editable={editable}
                first={index === 0}
                last={index === group.scenarios.length - 1}
              />
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

/**
 * The epic's Assistant button. With stories still to do it writes just those, and once asked offers to rewrite the
 * existing ones as well; with every story done it only rewrites, after a confirmation.
 */
function WriteSetUps({
  unsetUp,
  setUp,
  choosing,
  busy,
  starting,
  onAsk,
  onKeep,
  onStart
}: Readonly<{
  unsetUp: number;
  setUp: number;
  choosing: boolean;
  busy: boolean;
  starting: boolean | null;
  onAsk: () => void;
  onKeep: () => void;
  onStart: (rewrite: boolean) => void;
}>) {
  if (setUp === 0) {
    return (
      <button type="button" className={SECONDARY} disabled={busy} aria-busy={starting === false} onClick={() => onStart(false)}>
        {starting === false ? "Starting…" : "Write set-ups with the Assistant"}
      </button>
    );
  }
  const existing = plural(setUp, "existing set-up", "existing set-ups");
  if (!choosing) {
    return (
      <button type="button" className={SECONDARY} disabled={busy} onClick={onAsk}>
        {unsetUp === 0 ? "Rewrite set-ups with the Assistant" : "Write set-ups with the Assistant"}
      </button>
    );
  }
  return (
    <>
      {unsetUp === 0 ? null : (
        <button type="button" className={SECONDARY} disabled={busy} aria-busy={starting === false} onClick={() => onStart(false)}>
          {starting === false ? "Starting…" : `Write the ${plural(unsetUp, "missing set-up", "missing set-ups")}`}
        </button>
      )}
      <button type="button" className={DANGER} disabled={busy} aria-busy={starting === true} onClick={() => onStart(true)}>
        {starting === true ? "Starting…" : unsetUp === 0 ? `Confirm replacing ${existing}` : `Write the missing and replace ${existing}`}
      </button>
      <button type="button" className={SECONDARY} disabled={busy} onClick={onKeep}>
        Keep
      </button>
    </>
  );
}

function DeleteEpic({
  group,
  confirming,
  busy,
  onAsk,
  onKeep,
  onConfirm
}: Readonly<{ group: ScenarioGroupView; confirming: boolean; busy: boolean; onAsk: () => void; onKeep: () => void; onConfirm: () => void }>) {
  if (!confirming) {
    return (
      <button type="button" className={DANGER} disabled={busy} aria-label={`Delete ${group.title}`} onClick={onAsk}>
        Delete
      </button>
    );
  }
  return (
    <>
      <button type="button" className={DANGER} disabled={busy} onClick={onConfirm}>
        Confirm delete of {plural(group.scenarios.length, "story", "stories")}
      </button>
      <button type="button" className={SECONDARY} onClick={onKeep}>
        Keep
      </button>
    </>
  );
}

function RenameEpic({
  id,
  title,
  busy,
  onChange,
  onSave
}: Readonly<{ id: string; title: string; busy: boolean; onChange: (title: string) => void; onSave: () => void }>) {
  return (
    <form
      method="post"
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={id}>
        <span>Epic name</span>
        <input id={id} value={title} onChange={(event) => onChange(event.target.value)} className={FIELD} />
      </label>
      <button type="submit" className={PRIMARY} disabled={busy || title.trim() === ""}>
        Save name
      </button>
    </form>
  );
}

function ScenarioRow({
  scenario,
  actions,
  editable,
  first,
  last
}: Readonly<{ scenario: ScenarioView; actions: ScenarioActions; editable: boolean; first: boolean; last: boolean }>) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [tried, setTried] = useState<{ result: ScenarioTestResult; at: string } | null>(null);

  async function test(): Promise<void> {
    setTesting(true);
    setError(null);
    setTried(null);
    const result = await call(() => actions.test({ scenarioId: scenario.id }));
    setTesting(false);
    if (result.ok) {
      setTried({ result: result.result, at: new Date().toISOString() });
      router.refresh();
    } else {
      setError(result.error);
    }
  }

  async function run(work: () => Promise<ActionResult>): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await call(work);
    setBusy(false);
    setConfirming(false);
    if (result.ok) {
      router.refresh();
    } else {
      setError(result.error);
    }
  }

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 text-[14px] font-medium">
          {scenario.title}
          {scenario.jiraKey === null ? null : (
            <a href={jiraIssueUrl(scenario.jiraKey)} target="_blank" rel="noreferrer" className={`ml-2 text-[13px] font-normal ${LINK}`}>
              {scenario.jiraKey}
            </a>
          )}
        </span>
        <LastRun scenario={scenario} tried={tried} testing={testing} />
      </div>
      <p className="text-[13px] text-asst-muted">
        {scenario.linkLabel}
        {scenario.startPath === null ? null : (
          <>
            {" "}
            · starts at <code>{scenario.startPath}</code>
          </>
        )}
      </p>
      {editable ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={SECONDARY} disabled={busy || testing || scenario.recipe === null} aria-busy={testing} onClick={() => void test()}>
            {testing ? "Testing…" : "Test"}
          </button>
          <button
            type="button"
            className={SECONDARY}
            disabled={busy || first}
            onClick={() => void run(() => actions.move({ scenarioId: scenario.id, direction: "up" }))}
          >
            Move up
          </button>
          <button
            type="button"
            className={SECONDARY}
            disabled={busy || last}
            onClick={() => void run(() => actions.move({ scenarioId: scenario.id, direction: "down" }))}
          >
            Move down
          </button>
          <button type="button" className={SECONDARY} disabled={busy} aria-expanded={editing} onClick={() => setEditing(!editing)}>
            {editing ? "Close" : "Edit"}
          </button>
          {confirming ? (
            <>
              <button type="button" className={DANGER} disabled={busy} onClick={() => void run(() => actions.remove({ scenarioId: scenario.id }))}>
                Confirm delete
              </button>
              <button type="button" className={SECONDARY} disabled={busy} onClick={() => setConfirming(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className={DANGER} disabled={busy} onClick={() => setConfirming(true)}>
              Delete
            </button>
          )}
        </div>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="whitespace-pre-wrap text-[13px] text-asst-error">
          {error}
        </p>
      )}
      {editing ? (
        <Editor
          scenario={scenario}
          actions={actions}
          onSaved={() => {
            setEditing(false);
            router.refresh();
          }}
        />
      ) : null}
    </li>
  );
}

/** How the scenario last fared: the try just made if there is one, otherwise what the team last recorded. */
function LastRun({
  scenario,
  tried,
  testing
}: Readonly<{ scenario: ScenarioView; tried: { result: ScenarioTestResult; at: string } | null; testing: boolean }>) {
  if (testing) {
    return <Badge status="recording">Testing…</Badge>;
  }
  if (scenario.recipe === null) {
    return <Badge status="none">No set-up yet</Badge>;
  }
  const recorded = scenario.lastRunStatus === "passed" || scenario.lastRunStatus === "failed" ? scenario.lastRunStatus : null;
  const status = tried?.result.status ?? (scenario.lastRunAt === null ? null : recorded);
  const at = tried?.at ?? scenario.lastRunAt;
  if (status === null || at === null) {
    return <Badge status="none">Not tested</Badge>;
  }
  const error = tried === null ? scenario.lastRunError : tried.result.error;
  return (
    <span className="flex flex-col items-end gap-1">
      <Badge status={status}>
        {status === "passed" ? "Passed" : "Failed"} {when(at)}
      </Badge>
      {tried === null ? null : (
        <span className="text-[12px] text-asst-muted">
          {tried.result.stepsCompleted} of {plural(tried.result.stepCount, "step")} in {(tried.result.durationMs / 1000).toFixed(1)}s
          {tried.result.startPath === null ? "" : ` · lands at ${tried.result.startPath}`}
        </span>
      )}
      {error === null ? null : <span className="max-w-[60ch] whitespace-pre-wrap text-[12px] text-asst-error">{error}</span>}
    </span>
  );
}

function Editor({ scenario, actions, onSaved }: Readonly<{ scenario: ScenarioView; actions: ScenarioActions; onSaved: () => void }>) {
  const ids = useId();
  const [title, setTitle] = useState(scenario.title);
  const [story, setStory] = useState(scenario.story);
  const [background, setBackground] = useState(scenario.background);
  const [recipe, setRecipe] = useState(scenario.recipe === null ? "" : JSON.stringify(scenario.recipe, null, 2));
  const [demo, setDemo] = useState(scenario.demo === null ? "" : JSON.stringify(scenario.demo, null, 2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<void> {
    setBusy(true);
    setError(null);
    // A demo emptied is removed; a recipe cannot be, so an empty one is left as it is.
    const demoPatch = demo.trim() === "" ? (scenario.demo === null ? {} : { demo: null }) : { demo };
    const result = await call(() =>
      actions.update({ scenarioId: scenario.id, patch: { title, story, background, ...(recipe.trim() === "" ? {} : { recipe }), ...demoPatch } })
    );
    setBusy(false);
    if (result.ok) {
      onSaved();
    } else {
      setError(result.error);
    }
  }

  return (
    <form
      method="post"
      className="flex flex-col gap-3 rounded-lg border border-asst-line p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-title`}>
        Title
        <input id={`${ids}-title`} value={title} onChange={(event) => setTitle(event.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-story`}>
        Story
        <textarea id={`${ids}-story`} value={story} rows={4} onChange={(event) => setStory(event.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-background`}>
        Background
        <textarea id={`${ids}-background`} value={background} rows={3} onChange={(event) => setBackground(event.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-recipe`}>
        {scenario.recipe === null ? "Recipe (JSON, optional)" : "Recipe (JSON)"}
        <textarea
          id={`${ids}-recipe`}
          value={recipe}
          rows={14}
          spellCheck={false}
          onChange={(event) => setRecipe(event.target.value)}
          className={`${FIELD} font-mono`}
        />
      </label>
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-demo`}>
        Demo script (JSON, optional)
        <textarea
          id={`${ids}-demo`}
          value={demo}
          rows={8}
          spellCheck={false}
          onChange={(event) => setDemo(event.target.value)}
          className={`${FIELD} font-mono`}
        />
      </label>
      {error === null ? null : (
        <p role="alert" className="whitespace-pre-wrap text-[13px] text-asst-error">
          {error}
        </p>
      )}
      <div>
        <button type="submit" className={PRIMARY} disabled={busy}>
          Save scenario
        </button>
      </div>
    </form>
  );
}

function Import({ projectId, actions, replaces }: Readonly<{ projectId: string; actions: ScenarioActions; replaces: boolean }>) {
  const router = useRouter();
  const ids = useId();
  const [json, setJson] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(): Promise<void> {
    setBusy(true);
    setMessage(null);
    const result = await call(() => actions.import({ projectId, json }));
    setBusy(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    setJson("");
    setMessage({ ok: true, text: `Imported ${plural(result.scenarios, "scenario")} in ${plural(result.groups, "group")}.` });
    router.refresh();
  }

  return (
    <form
      method="post"
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 className="text-[15px] font-semibold">Import JSON</h3>
      <p className="text-[13px] text-asst-muted">
        {replaces ? "This replaces every group and scenario above. " : ""}
        Each scenario may name a link with <code>linkLabel</code>; without one it is tried on the project's first live link.
      </p>
      <label className="sr-only" htmlFor={`${ids}-json`}>
        Scenarios as JSON
      </label>
      <textarea
        id={`${ids}-json`}
        value={json}
        rows={12}
        spellCheck={false}
        placeholder={EXAMPLE}
        onChange={(event) => setJson(event.target.value)}
        className={`${FIELD} font-mono`}
      />
      {message === null ? null : (
        <p role={message.ok ? "status" : "alert"} className={`whitespace-pre-wrap text-[13px] ${message.ok ? "text-asst-ok" : "text-asst-error"}`}>
          {message.text}
        </p>
      )}
      <div>
        <button type="submit" className={PRIMARY} disabled={busy || json.trim() === ""}>
          Import
        </button>
      </div>
    </form>
  );
}

/** The secrets recipes read as `{{secret:<name>}}`: their names, a way to clear one and a form to set one. Values are never shown. */
function Secrets({ projectId, names, actions }: Readonly<{ projectId: string; names: string[]; actions: ScenarioActions }>) {
  const router = useRouter();
  const ids = useId();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(work: () => Promise<ActionResult<{ names: string[] }>>): Promise<boolean> {
    setBusy(true);
    setError(null);
    const result = await call(work);
    setBusy(false);
    if (result.ok) {
      router.refresh();
    } else {
      setError(result.error);
    }
    return result.ok;
  }

  return (
    <section aria-labelledby={`${ids}-heading`} className="flex flex-col gap-2">
      <h2 id={`${ids}-heading`} className="text-[15px] font-semibold">
        Secrets
      </h2>
      <p className="text-[13px] text-asst-muted">
        A recipe reads one as <code>{"{{secret:<name>}}"}</code>. Values are stored sealed and never shown again; setting a name that exists replaces it.
      </p>
      {names.length === 0 ? (
        <p className="text-[13px] text-asst-muted">None set.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-asst-line rounded-xl border border-asst-line">
          {names.map((existing) => (
            <li key={existing} className="flex items-center gap-3 px-4 py-2">
              <code className="min-w-0 flex-1 text-[13px]">{existing}</code>
              <button
                type="button"
                className={DANGER}
                disabled={busy}
                aria-label={`Clear ${existing}`}
                onClick={() => void change(() => actions.clearSecret({ projectId, name: existing }))}
              >
                Clear
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        method="post"
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void change(() => actions.setSecret({ projectId, name, value })).then((ok) => {
            if (ok) {
              setName("");
              setValue("");
            }
          });
        }}
      >
        <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-name`}>
          Secret name
          <input id={`${ids}-name`} value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} className={FIELD} />
        </label>
        <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-value`}>
          Secret value
          <input
            id={`${ids}-value`}
            type="password"
            value={value}
            autoComplete="new-password"
            onChange={(event) => setValue(event.target.value)}
            className={FIELD}
          />
        </label>
        <button type="submit" className={PRIMARY} disabled={busy || name.trim() === "" || value === ""}>
          Set secret
        </button>
      </form>
      {error === null ? null : (
        <p role="alert" className="whitespace-pre-wrap text-[13px] text-asst-error">
          {error}
        </p>
      )}
    </section>
  );
}

/** Starts an Assistant conversation that writes scenarios from epics and stories, and goes to it. */
function Generate({ projectId, links, actions }: Readonly<{ projectId: string; links: string[]; actions: ScenarioActions }>) {
  const router = useRouter();
  const ids = useId();
  const [draft, setDraft] = useState<GenerationDraft>(EMPTY_DRAFT);
  const [linkLabel, setLinkLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    const problem = draftError(draft);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await call(() => actions.generate({ projectId, ...draftInput(draft, linkLabel) }));
    if (result.ok) {
      router.push(`/assistant/${result.id}`);
      return;
    }
    setBusy(false);
    setError(result.error);
  }

  return (
    <form
      method="post"
      className="flex flex-col gap-3"
      aria-labelledby={`${ids}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 id={`${ids}-heading`} className="text-[15px] font-semibold">
        Generate with the Assistant
      </h2>
      <p className="text-[13px] text-asst-muted">
        The Assistant writes a scenario for each story, adds them to the scenarios above, or updates the ones it matches by Jira key or title and deletes none,
        tries each one and reports the stories it could not script. It opens as a chat you can follow.
      </p>
      <ScenarioGenerationFields draft={draft} onChange={setDraft} disabled={busy} />
      {links.length < 2 ? null : (
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-link`}>Link to write them for</label>
          <select id={`${ids}-link`} value={linkLabel} disabled={busy} onChange={(event) => setLinkLabel(event.target.value)} className={`${FIELD} max-w-xs`}>
            <option value="">The first link</option>
            {links.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </div>
      )}
      {error === null ? null : (
        <p role="alert" className="whitespace-pre-wrap text-[13px] text-asst-error">
          {error}
        </p>
      )}
      <div>
        <button type="submit" className={PRIMARY} disabled={busy}>
          {busy ? "Starting…" : "Generate scenarios"}
        </button>
      </div>
    </form>
  );
}

/** The conversations that were started to write this project's scenarios, newest first. */
function Generations({ generations }: Readonly<{ generations: FeedbackScenariosPageData["generations"] }>) {
  const ids = useId();
  if (generations.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby={`${ids}-heading`} className="flex flex-col gap-2">
      <h2 id={`${ids}-heading`} className="text-[15px] font-semibold">
        Past generations
      </h2>
      <ul className="flex flex-col divide-y divide-asst-line rounded-xl border border-asst-line">
        {generations.map((generation) => (
          <li key={generation.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2 text-[13px]">
            {generation.own && generation.conversationId !== null ? (
              <Link href={`/assistant/${generation.conversationId}`} className={LINK}>
                {generation.title ?? "Untitled conversation"}
              </Link>
            ) : (
              <span>Started by {generation.authorName}</span>
            )}
            <span className="text-asst-muted">{when(generation.createdAt)}</span>
            <span className="text-asst-muted">{described(generation.inputs)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function described(inputs: FeedbackScenariosPageData["generations"][number]["inputs"]): string {
  const parts = [];
  if (inputs.jiraKeys.length > 0) {
    parts.push(inputs.jiraKeys.join(", "));
  }
  if (inputs.sources.length > 0) {
    parts.push(inputs.sources.join(", "));
  }
  return parts.join(" · ");
}
