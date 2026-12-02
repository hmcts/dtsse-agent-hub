"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import type { Skill } from "@/agents/skills";
import { DEFAULT_PRODUCT, PRODUCTS, productLabel } from "@/assistant/products";
import {
  SCHEDULED_BODY_MAX,
  SCHEDULED_NAME_MAX,
  SCHEDULED_TEMPLATES,
  type ScheduledPromptView,
  type ScheduledRunView,
  scheduledTemplate,
  WEEKDAYS
} from "@/assistant/scheduled";
import { ActionForm, type FormAction } from "@/components/ActionForm";
import { FIELD, LINK, PRIMARY, SECONDARY } from "@/components/assistant/WelshParts";
import { type SkillMenuTheme, useSkillMenu } from "@/components/SkillMenu";
import type { ActionResult } from "@/web/action";
import { actionThrew } from "@/web/action-fault";
import type { ScheduledPageView } from "@/web/data";
import { instant, ukLongDate } from "@/web/format";

export interface ScheduledActions {
  save: FormAction;
  pause: (input: { id: unknown; paused: unknown }) => Promise<ActionResult>;
  remove: (input: { id: unknown }) => Promise<ActionResult>;
  runNow: (input: { id: unknown }) => Promise<ActionResult<{ conversationId: string }>>;
}

interface Draft {
  name: string;
  body: string;
  product: string;
  folderId: string;
  days: number[];
  runTime: string;
}

/** The "/" list, under the prompt box: the box is a fixed size here, so a list below it covers nothing being typed. */
const SKILL_MENU: SkillMenuTheme = {
  list: "absolute left-0 top-[calc(100%+6px)] z-30 max-h-60 w-full overflow-y-auto rounded-xl border border-asst-strong bg-asst-hover p-1.5 text-[13px] shadow-2xl",
  option: "cursor-pointer rounded-lg px-2.5 py-1.5",
  active: "bg-asst-active text-asst-text",
  idle: "text-asst-body hover:bg-asst-field",
  name: "font-plex-mono font-semibold text-asst-accent-soft",
  description: (active) => `block truncate ${active ? "text-asst-body" : "text-asst-muted"}`
};

const EVERY_WEEKDAY = WEEKDAYS.map((day) => day.value);

function draftOf(prompt: ScheduledPromptView | undefined, times: readonly string[]): Draft {
  if (prompt === undefined) {
    return { name: "", body: "", product: DEFAULT_PRODUCT, folderId: "", days: EVERY_WEEKDAY, runTime: times.includes("08:00") ? "08:00" : (times[0] ?? "") };
  }
  return {
    name: prompt.name,
    body: prompt.body,
    product: prompt.product,
    folderId: prompt.folderId ?? "",
    days: prompt.days,
    runTime: prompt.timeOffered ? prompt.runTime : (times[0] ?? "")
  };
}

/**
 * The Scheduled page's body: the person's scheduled prompts, each with when it next runs and its recent runs, and the
 * form that adds or edits one. One form at a time, for a new prompt or for the one being edited.
 */
export function ScheduledPrompts({ view, now, actions }: Readonly<{ view: ScheduledPageView; now: string; actions: ScheduledActions }>) {
  const [editing, setEditing] = useState<string | "new" | null>(view.prompts.length === 0 && view.room ? "new" : null);
  const editingPrompt = view.prompts.find((prompt) => prompt.id === editing);
  return (
    <div className="flex flex-col gap-6">
      {editing === null ? (
        view.room ? (
          <button type="button" className={`${PRIMARY} self-start`} onClick={() => setEditing("new")}>
            New scheduled prompt
          </button>
        ) : (
          <p className="text-[13px] text-asst-muted">You have as many scheduled prompts as you can have. Delete one to add another.</p>
        )
      ) : (
        <PromptForm
          key={editing}
          prompt={editingPrompt}
          times={view.times}
          folders={view.folders}
          skills={view.skills}
          save={actions.save}
          onDone={() => setEditing(null)}
        />
      )}
      {view.prompts.length === 0 ? null : (
        <section aria-labelledby="scheduled-list" className="flex flex-col gap-2">
          <h2 id="scheduled-list" className="text-sm font-semibold">
            Your scheduled prompts
          </h2>
          <ul className="flex flex-col gap-3">
            {view.prompts.map((prompt) => (
              <PromptCard key={prompt.id} prompt={prompt} now={now} actions={actions} onEdit={() => setEditing(prompt.id)} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function PromptForm({
  prompt,
  times,
  folders,
  skills,
  save,
  onDone
}: Readonly<{
  prompt: ScheduledPromptView | undefined;
  times: readonly string[];
  folders: readonly { id: string; name: string }[];
  skills: readonly Skill[];
  save: FormAction;
  onDone: () => void;
}>) {
  const id = useId();
  const [draft, setDraft] = useState<Draft>(() => draftOf(prompt, times));
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const box = useRef<HTMLTextAreaElement>(null);
  const skillMenu = useSkillMenu({ skills, body: draft.body, setBody: (body) => set({ body }), field: box, theme: SKILL_MENU });
  const heading = prompt === undefined ? "New scheduled prompt" : `Edit ${prompt.name}`;
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-3 rounded-xl border border-asst-line px-4 py-3.5">
      <h2 id={`${id}-heading`} className="text-sm font-semibold">
        {heading}
      </h2>
      {prompt === undefined ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Start from</span>
          <div className="flex flex-wrap gap-2">
            {SCHEDULED_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                title={template.hint}
                className={SECONDARY}
                onClick={() => {
                  const chosen = scheduledTemplate(template.id);
                  if (chosen !== undefined) {
                    set({ name: chosen.name, body: chosen.body });
                  }
                }}
              >
                {template.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <ActionForm action={save} label={heading} keepValues onSuccess={onDone} pendingText="Saving…" className="flex flex-col gap-3">
        {({ pending }) => (
          <>
            {prompt === undefined ? null : <input type="hidden" name="id" value={prompt.id} />}
            <label htmlFor={`${id}-name`} className="text-[13px] font-medium">
              Name
            </label>
            <input
              id={`${id}-name`}
              name="name"
              required
              maxLength={SCHEDULED_NAME_MAX}
              value={draft.name}
              onChange={(event) => set({ name: event.target.value })}
              className={FIELD}
            />
            <label htmlFor={`${id}-body`} className="text-[13px] font-medium">
              Prompt
            </label>
            <p id={`${id}-body-hint`} className="text-xs text-asst-muted">
              Write it as you would in a chat{skills.length > 0 ? ", or type / to pick a skill" : ""}. Each run is told the date and when it last ran, so you
              can ask for what has changed since the last run.
            </p>
            <div className="relative">
              <textarea
                ref={box}
                id={`${id}-body`}
                name="body"
                required
                rows={6}
                maxLength={SCHEDULED_BODY_MAX}
                aria-describedby={`${id}-body-hint`}
                {...skillMenu.fieldProps}
                value={draft.body}
                onChange={(event) => {
                  set({ body: event.target.value });
                  skillMenu.onChange(event.target.value);
                  skillMenu.track(event);
                }}
                onSelect={skillMenu.track}
                onKeyDown={(event) => {
                  skillMenu.onKeyDown(event);
                }}
                className={`${FIELD} w-full`}
              />
              {skillMenu.list}
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-[13px] font-medium">Days</legend>
              <div className="flex flex-wrap gap-3">
                {WEEKDAYS.map((day) => (
                  <label key={day.value} className="flex items-center gap-1.5 text-[13px]">
                    <input
                      type="checkbox"
                      name="days"
                      value={day.value}
                      checked={draft.days.includes(day.value)}
                      onChange={(event) => set({ days: event.target.checked ? [...draft.days, day.value] : draft.days.filter((value) => value !== day.value) })}
                    />
                    {day.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <label htmlFor={`${id}-time`} className="text-[13px] font-medium">
              Time (UK)
            </label>
            <select id={`${id}-time`} name="runTime" value={draft.runTime} onChange={(event) => set({ runTime: event.target.value })} className={FIELD}>
              {times.map((time) => (
                <option key={time} value={time}>
                  {time}
                </option>
              ))}
            </select>
            <label htmlFor={`${id}-product`} className="text-[13px] font-medium">
              Product
            </label>
            <select id={`${id}-product`} name="product" value={draft.product} onChange={(event) => set({ product: event.target.value })} className={FIELD}>
              {PRODUCTS.map((product) => (
                <option key={product.slug} value={product.slug}>
                  {product.label}
                </option>
              ))}
            </select>
            <label htmlFor={`${id}-folder`} className="text-[13px] font-medium">
              Put its chats in
            </label>
            <select id={`${id}-folder`} name="folderId" value={draft.folderId} onChange={(event) => set({ folderId: event.target.value })} className={FIELD}>
              <option value="">No folder</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={pending} className={PRIMARY}>
                Save
              </button>
              <button type="button" className={SECONDARY} onClick={onDone}>
                Cancel
              </button>
            </div>
          </>
        )}
      </ActionForm>
    </section>
  );
}

function whenLabel(prompt: ScheduledPromptView): string {
  if (!prompt.timeOffered) {
    return `${prompt.daysLabel} at ${prompt.runTime}, which is too close to the evening stop. Edit it to pick a new time.`;
  }
  if (prompt.paused) {
    return `${prompt.daysLabel} at ${prompt.runTime}. Paused.`;
  }
  const next = prompt.nextRun === null ? "" : ` Next run ${ukLongDate(new Date(prompt.nextRun))} at ${prompt.runTime}.`;
  return `${prompt.daysLabel} at ${prompt.runTime}.${next}`;
}

function PromptCard({ prompt, now, actions, onEdit }: Readonly<{ prompt: ScheduledPromptView; now: string; actions: ScheduledActions; onEdit: () => void }>) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(work: () => Promise<ActionResult<object>>, then?: (result: ActionResult<object>) => void): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const result = await work();
      if (result.ok) {
        then?.(result);
      } else {
        setError(result.error);
      }
      // A refused Run now still recorded a failed run, which the history should show.
      router.refresh();
    } catch (thrown) {
      setError(actionThrew(thrown));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-2 rounded-xl border border-asst-line px-4 py-3.5 text-[13px]">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">{prompt.name}</h3>
        <span className="text-asst-muted">{productLabel(prompt.product)}</span>
        {prompt.paused ? <span className="text-asst-muted">Paused</span> : null}
      </div>
      <p className={prompt.timeOffered ? "text-asst-body" : "text-asst-error"}>{whenLabel(prompt)}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          className={SECONDARY}
          onClick={() =>
            void act(
              () => actions.runNow({ id: prompt.id }),
              (result) => {
                if ("conversationId" in result && typeof result.conversationId === "string") {
                  router.push(`/assistant/${result.conversationId}`);
                }
              }
            )
          }
        >
          {`Run ${prompt.name} now`}
        </button>
        <button type="button" disabled={busy} className={SECONDARY} onClick={onEdit}>
          {`Edit ${prompt.name}`}
        </button>
        <button type="button" disabled={busy} className={SECONDARY} onClick={() => void act(() => actions.pause({ id: prompt.id, paused: !prompt.paused }))}>
          {prompt.paused ? `Resume ${prompt.name}` : `Pause ${prompt.name}`}
        </button>
        {confirming ? (
          <button type="button" disabled={busy} className={SECONDARY} onClick={() => void act(() => actions.remove({ id: prompt.id }))}>
            {`Delete ${prompt.name} and its run history`}
          </button>
        ) : (
          <button type="button" disabled={busy} className={SECONDARY} onClick={() => setConfirming(true)}>
            {`Delete ${prompt.name}`}
          </button>
        )}
      </div>
      {error === null ? null : (
        <p role="alert" className="text-asst-error">
          {error}
        </p>
      )}
      <RunHistory runs={prompt.runs} now={now} />
    </li>
  );
}

function RunHistory({ runs, now }: Readonly<{ runs: readonly ScheduledRunView[]; now: string }>) {
  if (runs.length === 0) {
    return <p className="text-asst-muted">It has not run yet.</p>;
  }
  const nowMs = new Date(now).getTime();
  return (
    <details>
      <summary className="cursor-pointer text-asst-muted">Recent runs</summary>
      <ul className="mt-1.5 flex flex-col gap-1">
        {runs.map((run) => (
          <li key={run.id} className="flex flex-wrap gap-x-2">
            <span className={run.status === "failed" || run.status === "missed" ? "text-asst-error" : "text-asst-body"}>{run.label}</span>
            <span className="text-asst-muted">{`${instant(run.at, nowMs)}${run.manual ? ", run now" : ""}`}</span>
            {run.detail === null ? null : <span className="text-asst-muted">{run.detail}</span>}
            {run.opened ? null : <span className="font-medium text-asst-text">Not opened yet</span>}
            {run.conversationId === null ? null : (
              <Link href={`/assistant/${run.conversationId}`} className={LINK}>
                Open the chat
              </Link>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
