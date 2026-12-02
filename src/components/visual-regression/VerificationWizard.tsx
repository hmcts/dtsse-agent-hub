"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { FIELD, LINK, PRIMARY, plural, SECONDARY } from "@/components/feedback/dev/look";
import { call, PeoplePicker, type PickedPerson } from "@/components/feedback/dev/parts";
import { DEFAULT_RETENTION_DAYS, MAX_RETENTION_DAYS, MAX_VERIFICATION_NAME, MIN_RETENTION_DAYS } from "@/visual-regression/limits";
import type { VerificationView } from "@/visual-regression/store";
import { COMPARISONS, type ComparisonId, comparisonOf, scopeText } from "@/visual-regression/verification";
import type { ActionResult } from "@/web/action";
import { type CheckDraft, CheckFields, checkInput, checkProblem, EMPTY_CHECK } from "./CheckFields";
import { VISUAL_REGRESSION_PATH, verificationPath } from "./look";

/**
 * Starting a visual regression verification in three steps, as a feedback project is set up: what it compares and
 * checks, the people and settings, and a last look. Nothing is saved until Create, so going back and forth loses
 * nothing, and a refusal there leaves every answer as it was.
 */

export interface VerificationWizardActions {
  create: (input: unknown) => Promise<ActionResult<{ verification: VerificationView }>>;
}

const STEPS = ["Verification", "People and settings", "Check and create"] as const;

/** The step after the last numbered one: the verification is made. */
const DONE = STEPS.length;

export function VerificationWizard({ actions, viewerOid }: Readonly<{ actions: VerificationWizardActions; viewerOid: string }>) {
  const ids = useId();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [comparisonId, setComparisonId] = useState<ComparisonId>(COMPARISONS[0].id);
  const [check, setCheck] = useState<CheckDraft>(EMPTY_CHECK);
  const [people, setPeople] = useState<PickedPerson[]>([]);
  const [retention, setRetention] = useState(String(DEFAULT_RETENTION_DAYS));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<VerificationView | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const comparison = comparisonOf(comparisonId) ?? COMPARISONS[0];

  // Focus moves to the new step's heading, so a keyboard or screen reader user is told where they are now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: moving to a step is the trigger, so the effect keys on the step it does not read
  useEffect(() => {
    if (moved.current) {
      heading.current?.focus();
    }
  }, [step]);

  function go(next: number): void {
    moved.current = true;
    setError(null);
    setStep(next);
  }

  function nextFromVerification(): void {
    if (name.trim() === "") {
      setError("Give the verification a name");
      return;
    }
    if (name.trim().length > MAX_VERIFICATION_NAME) {
      setError(`Keep the name to ${MAX_VERIFICATION_NAME} characters`);
      return;
    }
    const problem = checkProblem(check);
    if (problem !== null) {
      setError(problem);
      return;
    }
    go(1);
  }

  function nextFromTeam(): void {
    const days = Number(retention);
    if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
      setError(`Keep runs for between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days`);
      return;
    }
    go(2);
  }

  async function create(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await call(() =>
      actions.create({
        name: name.trim(),
        comparison: comparisonId,
        ...checkInput(check),
        member_oids: people.map((person) => person.oid),
        retention_days: Number(retention)
      })
    );
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setCreated(result.verification);
    go(DONE);
  }

  const back =
    step > 0 && step < DONE ? (
      <button type="button" className={SECONDARY} disabled={busy} onClick={() => go(step - 1)}>
        Back
      </button>
    ) : null;

  return (
    <section aria-labelledby={`${ids}-title`} className="flex flex-col gap-5">
      <ol aria-label="Steps" className={`flex flex-wrap gap-x-4 gap-y-1 text-[13px] ${step === DONE ? "hidden" : ""}`}>
        {STEPS.map((title, index) => (
          <li
            key={title}
            aria-current={index === step ? "step" : undefined}
            className={`flex items-center gap-1.5 ${index === step ? "font-semibold text-asst-text" : "text-asst-muted"}`}
          >
            <span
              aria-hidden="true"
              className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${index < step ? "bg-asst-accent text-asst-ink" : "border border-asst-strong"}`}
            >
              {index < step ? "✓" : index + 1}
            </span>
            <span>
              <span className="sr-only">{index < step ? "Done: " : index === step ? "Current step: " : ""}</span>
              {title}
            </span>
          </li>
        ))}
      </ol>

      <h2 id={`${ids}-title`} ref={heading} tabIndex={-1} className="text-[17px] font-semibold outline-hidden">
        {step === DONE ? "Verification started" : `Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}
      </h2>

      {step === 0 ? (
        <form
          method="post"
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            nextFromVerification();
          }}
        >
          <div className="flex flex-col gap-1 text-[13px]">
            <label htmlFor={`${ids}-name`}>Verification name</label>
            <p id={`${ids}-name-hint`} className="text-xs text-asst-faint">
              What the team will know it by, such as the service and the release it is for.
            </p>
            <input
              id={`${ids}-name`}
              value={name}
              maxLength={MAX_VERIFICATION_NAME + 20}
              aria-describedby={`${ids}-name-hint`}
              aria-invalid={error !== null && (name.trim() === "" || name.trim().length > MAX_VERIFICATION_NAME)}
              onChange={(event) => setName(event.target.value)}
              className={`${FIELD} max-w-md`}
            />
          </div>
          <fieldset className="flex flex-col gap-2 text-[13px]">
            <legend className="mb-1">Compare</legend>
            {COMPARISONS.map((option) => (
              <div key={option.id} className="flex items-start gap-2">
                <input
                  id={`${ids}-comparison-${option.id}`}
                  type="radio"
                  name={`${ids}-comparison`}
                  value={option.id}
                  checked={comparisonId === option.id}
                  onChange={() => setComparisonId(option.id)}
                  className="mt-0.5"
                />
                <label htmlFor={`${ids}-comparison-${option.id}`} className="flex flex-col">
                  <span>{option.label}</span>
                  <span className="text-xs text-asst-faint">{option.hint}</span>
                </label>
              </div>
            ))}
          </fieldset>
          <CheckFields comparison={comparison} draft={check} onChange={setCheck} />
          <Problem error={error} />
          <div className="flex gap-2">
            {back}
            <button type="submit" className={PRIMARY}>
              Next
            </button>
          </div>
        </form>
      ) : null}

      {step === 1 ? (
        <form
          method="post"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            nextFromTeam();
          }}
        >
          <p className="text-pretty text-[13px] text-asst-body">Optional. The team sees the verification and every run of it. You can change this later.</p>
          <div className="max-w-md">
            <PeoplePicker label="Team members" people={people} onChange={setPeople} exclude={[viewerOid]} />
          </div>
          <div className="flex flex-col gap-1 text-[13px]">
            <label htmlFor={`${ids}-retention`}>Keep runs for (days)</label>
            <input
              id={`${ids}-retention`}
              type="number"
              inputMode="numeric"
              min={MIN_RETENTION_DAYS}
              max={MAX_RETENTION_DAYS}
              value={retention}
              onChange={(event) => setRetention(event.target.value)}
              className={`${FIELD} w-28`}
            />
          </div>
          <Problem error={error} />
          <div className="flex gap-2">
            {back}
            <button type="submit" className={PRIMARY}>
              Next
            </button>
          </div>
        </form>
      ) : null}

      {step === 2 ? (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[13px]">
            <dt className="text-asst-muted">Name</dt>
            <dd>{name.trim()}</dd>
            <dt className="text-asst-muted">Compares</dt>
            <dd>{comparison.label}</dd>
            <dt className="text-asst-muted">New service at</dt>
            <dd className="break-all">{check.targetUrl.trim() === "" ? comparison.defaultTargetUrl : check.targetUrl.trim()}</dd>
            <dt className="text-asst-muted">Checks</dt>
            <dd>{scopeText(check.scope, check.scope === "all" ? null : check.scopeValue.trim())}</dd>
            <dt className="text-asst-muted">Team</dt>
            <dd>{people.length === 0 ? "Just you" : people.map((person) => person.name).join(", ")}</dd>
            <dt className="text-asst-muted">Runs kept for</dt>
            <dd>{plural(Number(retention), "day")}</dd>
          </dl>
          <Problem error={error} />
          <div className="flex gap-2">
            {back}
            <button type="button" className={PRIMARY} disabled={busy} onClick={() => void create()}>
              {busy ? "Creating…" : "Create verification"}
            </button>
          </div>
        </div>
      ) : null}

      {step === DONE && created !== null ? (
        <div className="flex flex-col gap-4">
          <p role="status" className="text-[13px] text-asst-body">
            {created.name} is set up. Running checks from it is coming next: for now its page holds what it checks and who is on its team.
          </p>
          <div>
            <Link href={verificationPath(created.id)} className={PRIMARY}>
              Go to verification
            </Link>
          </div>
        </div>
      ) : null}

      {step < DONE ? (
        <p className="text-[13px]">
          <Link href={VISUAL_REGRESSION_PATH} className={LINK}>
            Cancel
          </Link>
        </p>
      ) : null}
    </section>
  );
}

function Problem({ error }: Readonly<{ error: string | null }>) {
  return (
    <p role="alert" className={`text-[13px] text-asst-error ${error === null ? "sr-only" : ""}`}>
      {error ?? ""}
    </p>
  );
}
