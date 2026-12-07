"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Badge, DANGER, FIELD, LINK, PRIMARY, SECONDARY, when } from "@/components/feedback/dev/look";
import { call, SaveMessage } from "@/components/feedback/dev/parts";
import { ScrollPane } from "@/components/Markup";
import { durationText, RUN_KIND_LABELS, RUN_STATUS_LABELS, RUN_STATUS_MEANINGS, RUN_STATUSES } from "@/visual-regression/run";
import type { RunSummary, RunView } from "@/visual-regression/run-store";
import { SCOPE_LABELS, SCOPE_VALUES, SCOPES, type Scope, scopeText, scopeValueProblem, serviceHost } from "@/visual-regression/verification";
import type { ActionResult } from "@/web/action";
import { reportPath, runBadge, runPath } from "./look";

export interface RunActions {
  startRun: (input: { verificationId: unknown; run: unknown }) => Promise<ActionResult<{ run: RunView }>>;
  cancelRun: (input: { verificationId: unknown; runId: unknown }) => Promise<ActionResult<{ run: RunView }>>;
}

function duration(run: Pick<RunSummary, "startedAt" | "endedAt">): string {
  return durationText(run.startedAt === null ? null : new Date(run.startedAt), run.endedAt === null ? null : new Date(run.endedAt)) ?? "–";
}

function StatusBadge({ run }: Readonly<{ run: Pick<RunSummary, "status" | "cancelRequested"> }>) {
  const label = run.status === "running" && run.cancelRequested ? "Stopping" : RUN_STATUS_LABELS[run.status];
  return <Badge status={runBadge(run.status)}>{label}</Badge>;
}

/** Cancels a run the viewer may cancel; a running one is asked to stop and plays its clean-up first. */
function CancelButton({ verificationId, run, actions }: Readonly<{ verificationId: string; run: RunSummary; actions: RunActions }>) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!run.cancellable || run.cancelRequested) {
    return null;
  }
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        className={DANGER}
        disabled={busy}
        aria-label={`Cancel ${RUN_KIND_LABELS[run.kind].toLowerCase()} run`}
        onClick={() => {
          setBusy(true);
          void call(() => actions.cancelRun({ verificationId, runId: run.id })).then((result) => {
            setBusy(false);
            setError(result.ok ? null : result.error);
            if (result.ok) {
              router.refresh();
            }
          });
        }}
      >
        Cancel
      </button>
      {error === null ? null : (
        <span role="alert" className="text-[12px] text-asst-error">
          {error}
        </span>
      )}
    </span>
  );
}

/** What a check covers: the verification's own scope unless the team narrows it for that check. */
interface CheckScope {
  scope: Scope;
  value: string;
}

/** The run to ask for: a baseline of the verification's scope, or a check of the one chosen, sent only when it differs. */
function runRequest(kind: "baseline" | "check", chosen: CheckScope, own: { scope: Scope; scopeValue: string | null }): object | string {
  const value = chosen.value.trim();
  if (kind === "baseline" || (chosen.scope === own.scope && (chosen.scope === "all" || value === own.scopeValue))) {
    return { kind };
  }
  if (chosen.scope === "all") {
    return { kind, scope: "all", scope_value: null };
  }
  if (value === "") {
    return `Enter the ${SCOPE_VALUES[chosen.scope].label.toLowerCase()} to check`;
  }
  return scopeValueProblem(chosen.scope, value) ?? { kind, scope: chosen.scope, scope_value: value };
}

/**
 * A verification's runs, newest first, and starting the next: a baseline records the reference service, and a check
 * compares the new service with the current baseline, covering the verification's scope or a narrower one the team
 * chooses for it. Runs take turns; one waits while another of the verification's is going.
 */
export function RunsTab({
  verificationId,
  scope,
  scopeValue,
  runs,
  hasSetup,
  archived,
  actions
}: Readonly<{
  verificationId: string;
  scope: Scope;
  scopeValue: string | null;
  runs: RunSummary[];
  hasSetup: boolean;
  archived: boolean;
  actions: RunActions;
}>) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [chosen, setChosen] = useState<CheckScope>({ scope, value: scopeValue ?? "" });
  const hasBaseline = runs.some((run) => run.currentBaseline);

  async function start(kind: "baseline" | "check"): Promise<void> {
    const run = runRequest(kind, chosen, { scope, scopeValue });
    if (typeof run === "string") {
      setMessage({ ok: false, text: run });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await call(() => actions.startRun({ verificationId, run }));
    setBusy(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    router.push(runPath(verificationId, result.run.id));
  }

  return (
    <section aria-labelledby="verification-runs" className="flex flex-col gap-4">
      <h2 id="verification-runs" className="text-[15px] font-semibold">
        Runs
      </h2>
      {archived ? null : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={hasBaseline ? SECONDARY : PRIMARY} disabled={busy || !hasSetup} onClick={() => void start("baseline")}>
              Record a baseline
            </button>
            <button type="button" className={PRIMARY} disabled={busy || !hasSetup || !hasBaseline} onClick={() => void start("check")}>
              Run a check
            </button>
          </div>
          <p className="text-[13px] text-asst-muted">{startHint(hasSetup, hasBaseline)}</p>
          {hasBaseline ? <ScopeChoice own={scopeText(scope, scopeValue)} chosen={chosen} onChange={setChosen} /> : null}
          <SaveMessage message={message} />
        </div>
      )}
      <StatusMeanings />
      {runs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-asst-line px-5 py-6 text-[15px]">No runs yet.</p>
      ) : (
        <table className="w-full border-collapse text-left text-[13px]">
          <caption className="sr-only">Runs, newest first</caption>
          <thead className="text-asst-muted">
            <tr className="border-b border-asst-line">
              <th scope="col" className="py-2 pr-3 font-normal">
                Run
              </th>
              <th scope="col" className="py-2 pr-3 font-normal">
                Status
              </th>
              <th scope="col" className="py-2 pr-3 font-normal">
                Service
              </th>
              <th scope="col" className="py-2 pr-3 font-normal">
                Compared with
              </th>
              <th scope="col" className="py-2 pr-3 font-normal">
                Started
              </th>
              <th scope="col" className="py-2 pr-3 font-normal">
                Took
              </th>
              <th scope="col" className="py-2 font-normal">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id} className="border-b border-asst-line align-top">
                <td className="py-2 pr-3">
                  <Link href={runPath(verificationId, run.id)} className={LINK}>
                    {RUN_KIND_LABELS[run.kind]}
                  </Link>{" "}
                  {run.currentBaseline ? <Badge status="neutral">Current baseline</Badge> : null}
                  <div className="text-asst-faint">
                    Set-up version {run.setupVersion}, {scopeText(run.scope, run.scopeValue)}
                  </div>
                </td>
                <td className="py-2 pr-3">
                  <StatusBadge run={run} />
                </td>
                <td className="break-all py-2 pr-3">
                  <span title={captured(run)}>{serviceHost(captured(run))}</span>
                </td>
                <td className="py-2 pr-3">
                  <ComparedWith verificationId={verificationId} run={run} runs={runs} />
                </td>
                <td className="py-2 pr-3">
                  {run.startedBy.name}
                  <div className="text-asst-faint">
                    <time dateTime={run.createdAt}>{when(run.createdAt)}</time>
                  </div>
                </td>
                <td className="py-2 pr-3">{duration(run)}</td>
                <td className="py-2">
                  <span className="flex flex-wrap items-start gap-2">
                    {run.hasReport ? (
                      <a
                        href={reportPath(run.id)}
                        target="_blank"
                        rel="noopener"
                        aria-label={`Report of this ${RUN_KIND_LABELS[run.kind].toLowerCase()} (opens in a new tab)`}
                        className={LINK}
                      >
                        Report
                      </a>
                    ) : null}
                    <CancelButton verificationId={verificationId} run={run} actions={actions} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** The service a run captured: the reference for a baseline, the new service for a check. */
function captured(run: RunSummary): string {
  return run.kind === "baseline" ? run.referenceUrl : run.targetUrl;
}

/**
 * The baseline a check compared with, by when it was queued, or what became of it; a baseline compares with nothing.
 * One the list no longer shows, since it lists the newest runs alone, is still linked.
 */
function ComparedWith({ verificationId, run, runs }: Readonly<{ verificationId: string; run: RunSummary; runs: readonly RunSummary[] }>) {
  if (run.kind === "baseline") {
    return (
      <span className="text-asst-faint" title="A baseline records the reference service and compares with nothing">
        –
      </span>
    );
  }
  if (run.baselineRunId === null) {
    return <span className="text-asst-faint">Its baseline is gone</span>;
  }
  const baseline = runs.find((other) => other.id === run.baselineRunId);
  return (
    <Link href={runPath(verificationId, run.baselineRunId)} className={LINK}>
      {baseline === undefined ? "An earlier baseline" : `Baseline of ${when(baseline.createdAt)}`}
    </Link>
  );
}

/**
 * Narrows the next check, and that check alone. Closed by default, since most checks cover the whole of what the
 * verification checks; a baseline always records all of it, so this is offered for checks only.
 */
function ScopeChoice({ own, chosen, onChange }: Readonly<{ own: string; chosen: CheckScope; onChange: (chosen: CheckScope) => void }>) {
  const ids = useId();
  return (
    <details className="text-[13px]">
      <summary className="cursor-pointer font-semibold">Check something narrower</summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="text-pretty text-asst-muted">
          A check covers what the verification checks, {own.toLowerCase()}, unless you choose something narrower for it here. A baseline always records all of
          it.
        </p>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1">What the next check covers</legend>
          {SCOPES.map((option) => (
            <div key={option} className="flex items-center gap-2">
              <input
                id={`${ids}-scope-${option}`}
                type="radio"
                name={`${ids}-scope`}
                checked={chosen.scope === option}
                onChange={() => onChange({ ...chosen, scope: option })}
              />
              <label htmlFor={`${ids}-scope-${option}`}>{SCOPE_LABELS[option]}</label>
            </div>
          ))}
        </fieldset>
        {chosen.scope === "all" ? null : (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${ids}-value`}>{SCOPE_VALUES[chosen.scope].label}</label>
            <p id={`${ids}-value-hint`} className="text-xs text-asst-faint">
              {SCOPE_VALUES[chosen.scope].hint}
            </p>
            <input
              id={`${ids}-value`}
              value={chosen.value}
              aria-describedby={`${ids}-value-hint`}
              onChange={(event) => onChange({ ...chosen, value: event.target.value })}
              className={`${FIELD} max-w-md`}
            />
          </div>
        )}
      </div>
    </details>
  );
}

/** What the team has to do before the next kind of run can start. */
function startHint(hasSetup: boolean, hasBaseline: boolean): string {
  if (!hasSetup) {
    return "Save a set-up before the first run.";
  }
  return hasBaseline ? "A check compares the new service with the current baseline." : "Record a baseline of the reference service before the first check.";
}

/**
 * What each run status means, so a check that found differences is not read as a run that broke. Closed until asked
 * for, since the team needs it while learning the statuses and not on every visit.
 */
function StatusMeanings() {
  return (
    <details>
      <summary className="cursor-pointer text-[13px] font-semibold">What a run's status means</summary>
      <dl className="mt-3 grid grid-cols-[max-content_1fr] items-baseline gap-x-4 gap-y-2 text-[13px]">
        {RUN_STATUSES.map((status) => (
          <div key={status} className="contents">
            <dt>
              <Badge status={runBadge(status)}>{RUN_STATUS_LABELS[status]}</Badge>
            </dt>
            <dd className="text-pretty text-asst-body">{RUN_STATUS_MEANINGS[status]}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

interface Totals {
  [name: string]: unknown;
}

/** Each part's counts in the engine's order, since the database does not keep the order of an object's keys. */
const SUMMARY_PARTS: readonly { key: string; label: string; counts: readonly (readonly [string, string])[] }[] = [
  {
    key: "pages",
    label: "Pages",
    counts: [
      ["pairs", "pairs"],
      ["match", "match"],
      ["differs", "differ"],
      ["notCaptured", "not captured"],
      ["accessibility", "accessibility findings"]
    ]
  },
  {
    key: "journeys",
    label: "Journeys",
    counts: [
      ["runs", "runs"],
      ["match", "match"],
      ["differs", "differ"],
      ["notRun", "not run"]
    ]
  },
  {
    key: "files",
    label: "Files",
    counts: [
      ["files", "files"],
      ["match", "match"],
      ["differs", "differ"],
      ["missing", "missing"],
      ["extra", "extra"]
    ]
  }
];

/** A check's totals, as the runner reported them: each part's counts in a row of their own. */
function Summary({ summary }: Readonly<{ summary: unknown }>) {
  if (typeof summary !== "object" || summary === null) {
    return null;
  }
  const parts = SUMMARY_PARTS.flatMap(({ key, label, counts }) => {
    const totals = (summary as Record<string, unknown>)[key];
    if (typeof totals !== "object" || totals === null) {
      return [];
    }
    const text = counts.flatMap(([name, said]) => {
      const value = (totals as Totals)[name];
      return typeof value === "number" ? [`${value} ${said}`] : [];
    });
    return [{ label, text: text.join(", ") }];
  });
  if (parts.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="run-summary" className="flex flex-col gap-2">
      <h2 id="run-summary" className="text-[15px] font-semibold">
        Summary
      </h2>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[13px]">
        {parts.map(({ label, text }) => (
          <div key={label} className="contents">
            <dt className="text-asst-muted">{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** One run: how it is going or how it ended, its summary and the end of its log, and its report once it has one. */
export function RunPage({ verificationId, run, actions }: Readonly<{ verificationId: string; run: RunView; actions: RunActions }>) {
  const progress = run.progress;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <StatusBadge run={run} />
        {run.currentBaseline ? <Badge status="neutral">Current baseline</Badge> : null}
        {run.hasReport ? (
          <a href={reportPath(run.id)} target="_blank" rel="noopener" aria-label="Open the report (opens in a new tab)" className={PRIMARY}>
            Open the report
          </a>
        ) : null}
        <CancelButton verificationId={verificationId} run={run} actions={actions} />
      </div>
      {run.status === "running" && progress !== null ? (
        <section aria-labelledby="run-progress" className="flex flex-col gap-2">
          <h2 id="run-progress" className="text-[15px] font-semibold">
            Progress
          </h2>
          <p className="text-[13px]">
            {progress.phase}
            {progress.total > 0 ? `: ${progress.done} of ${progress.total}` : ""}
          </p>
          {progress.total > 0 ? (
            <progress value={progress.done} max={progress.total} aria-label={`${progress.phase} progress`} className="w-full max-w-md" />
          ) : null}
        </section>
      ) : null}
      {run.error === null ? null : (
        <p role="note" className="whitespace-pre-line rounded-lg border-l-4 border-asst-error bg-asst-field px-4 py-2.5 text-[13px]">
          {run.error}
        </p>
      )}
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[13px]">
        <dt className="text-asst-muted">Kind</dt>
        <dd>{RUN_KIND_LABELS[run.kind]}</dd>
        <dt className="text-asst-muted">Reference service</dt>
        <dd className="break-all">{run.referenceUrl}</dd>
        <dt className="text-asst-muted">New service</dt>
        <dd className="break-all">{run.targetUrl}</dd>
        <dt className="text-asst-muted">Checks</dt>
        <dd>{scopeText(run.scope, run.scopeValue)}</dd>
        <dt className="text-asst-muted">Set-up version</dt>
        <dd>{run.setupVersion}</dd>
        {run.kind === "check" && run.baselineRunId !== null ? (
          <>
            <dt className="text-asst-muted">Compared with</dt>
            <dd>
              <Link href={runPath(verificationId, run.baselineRunId)} className={LINK}>
                The baseline it was queued against
              </Link>
            </dd>
          </>
        ) : null}
        <dt className="text-asst-muted">Started by</dt>
        <dd>{run.startedBy.name}</dd>
        <dt className="text-asst-muted">Queued</dt>
        <dd>
          <time dateTime={run.createdAt}>{when(run.createdAt)}</time>
        </dd>
        <dt className="text-asst-muted">Took</dt>
        <dd>{duration(run)}</dd>
        {run.expiresAt === null ? null : (
          <>
            <dt className="text-asst-muted">Deleted</dt>
            <dd>
              <time dateTime={run.expiresAt}>{when(run.expiresAt)}</time>
            </dd>
          </>
        )}
      </dl>
      <Summary summary={run.summary} />
      {run.logTail === "" ? null : (
        <section aria-labelledby="run-log" className="flex flex-col gap-2">
          <h2 id="run-log" className="text-[15px] font-semibold">
            Log
          </h2>
          <ScrollPane
            as="section"
            label="The end of the run's log"
            className="max-h-[480px] overflow-auto rounded-lg border border-asst-line bg-asst-field p-3 text-[12px]"
          >
            <pre>{run.logTail}</pre>
          </ScrollPane>
        </section>
      )}
    </div>
  );
}
