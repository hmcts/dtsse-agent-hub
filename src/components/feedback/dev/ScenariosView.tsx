"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import type { ScenarioGroupView, ScenarioView } from "@/feedback/scenario-store";
import type { ScenarioTestResult } from "@/feedback/scenario-test";
import type { ActionResult } from "@/web/action";
import type { FeedbackScenariosPageData } from "@/web/feedback-data";
import { Badge, DANGER, FIELD, PRIMARY, plural, SECONDARY, when } from "./look";
import { call } from "./parts";

/** What the scenarios page does, each handed down from the server so this stays a client component of one page. */
export interface ScenarioActions {
  import: (input: { projectId: unknown; json: unknown }) => Promise<ActionResult<{ groups: number; scenarios: number }>>;
  update: (input: { scenarioId: unknown; patch: unknown }) => Promise<ActionResult>;
  remove: (input: { scenarioId: unknown }) => Promise<ActionResult>;
  move: (input: { scenarioId: unknown; direction: unknown }) => Promise<ActionResult>;
  test: (input: { scenarioId: unknown }) => Promise<ActionResult<{ result: ScenarioTestResult }>>;
  setSecret: (input: { projectId: unknown; name: unknown; value: unknown }) => Promise<ActionResult<{ names: string[] }>>;
  clearSecret: (input: { projectId: unknown; name: unknown }) => Promise<ActionResult<{ names: string[] }>>;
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

/** The team's scenarios: the groups and what each holds, a place to import a file of them, and an editor for each. */
export function ScenariosView({ data, actions }: Readonly<{ data: FeedbackScenariosPageData; actions: ScenarioActions }>) {
  const { project, groups } = data;
  const editable = project.archivedAt === null;
  return (
    <div className="flex flex-col gap-6">
      {groups.length === 0 ? (
        <p className="text-[13px] text-asst-muted">No scenarios yet. Import a file of them below.</p>
      ) : (
        groups.map((group) => <Group key={group.id} group={group} actions={actions} editable={editable} />)
      )}
      {editable ? <Secrets projectId={project.id} names={data.secretNames} actions={actions} /> : null}
      {editable ? <Import projectId={project.id} actions={actions} replaces={groups.length > 0} /> : null}
    </div>
  );
}

function Group({ group, actions, editable }: Readonly<{ group: ScenarioGroupView; actions: ScenarioActions; editable: boolean }>) {
  return (
    <section aria-labelledby={`group-${group.id}`} className="flex flex-col gap-2">
      <h2 id={`group-${group.id}`} className="flex flex-wrap items-baseline gap-2 text-[15px] font-semibold">
        {group.title}
        {group.jiraKey === null ? null : <span className="text-[13px] font-normal text-asst-muted">{group.jiraKey}</span>}
        <span className="text-[13px] font-normal text-asst-muted">{plural(group.scenarios.length, "scenario")}</span>
      </h2>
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
    </section>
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
  const [tried, setTried] = useState<ScenarioTestResult | null>(null);

  async function test(): Promise<void> {
    setTesting(true);
    setError(null);
    setTried(null);
    const result = await call(() => actions.test({ scenarioId: scenario.id }));
    setTesting(false);
    if (result.ok) {
      setTried(result.result);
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
          {scenario.jiraKey === null ? null : <span className="ml-2 text-[13px] font-normal text-asst-muted">{scenario.jiraKey}</span>}
        </span>
        <LastRun scenario={scenario} tried={tried} testing={testing} />
      </div>
      <p className="text-[13px] text-asst-muted">
        {scenario.linkLabel} · starts at <code>{scenario.startPath}</code>
      </p>
      {editable ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={SECONDARY} disabled={busy || testing} aria-busy={testing} onClick={() => void test()}>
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
function LastRun({ scenario, tried, testing }: Readonly<{ scenario: ScenarioView; tried: ScenarioTestResult | null; testing: boolean }>) {
  if (testing) {
    return <Badge status="recording">Testing…</Badge>;
  }
  const status = scenario.lastRunStatus === "passed" || scenario.lastRunStatus === "failed" ? scenario.lastRunStatus : null;
  if (status === null || scenario.lastRunAt === null) {
    return <Badge status="none">Not tested</Badge>;
  }
  const error = tried === null ? scenario.lastRunError : tried.error;
  return (
    <span className="flex flex-col items-end gap-1">
      <Badge status={status}>
        {status === "passed" ? "Passed" : "Failed"} {when(scenario.lastRunAt)}
      </Badge>
      {tried === null ? null : (
        <span className="text-[12px] text-asst-muted">
          {tried.stepsCompleted} of {plural(tried.stepCount, "step")} in {(tried.durationMs / 1000).toFixed(1)}s
          {tried.startPath === null ? "" : ` · lands at ${tried.startPath}`}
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
  const [startPath, setStartPath] = useState(scenario.startPath);
  const [recipe, setRecipe] = useState(JSON.stringify(scenario.recipe, null, 2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await call(() => actions.update({ scenarioId: scenario.id, patch: { title, story, background, startPath, recipe } }));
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
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-start`}>
        Start path
        <input id={`${ids}-start`} value={startPath} onChange={(event) => setStartPath(event.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[13px]" htmlFor={`${ids}-recipe`}>
        Recipe (JSON)
        <textarea
          id={`${ids}-recipe`}
          value={recipe}
          rows={14}
          spellCheck={false}
          onChange={(event) => setRecipe(event.target.value)}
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
      <h2 className="text-[15px] font-semibold">Import JSON</h2>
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
