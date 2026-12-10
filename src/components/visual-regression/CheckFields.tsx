"use client";

import { useId } from "react";
import { FIELD } from "@/components/feedback/dev/look";
import { MAX_RETENTION_DAYS, MAX_SCOPE_VALUE, MAX_VERIFICATION_NAME, MIN_RETENTION_DAYS } from "@/visual-regression/limits";
import { COMPARISON, SCOPE_LABELS, SCOPE_VALUES, SCOPES, type Scope, scopeValueProblem } from "@/visual-regression/verification";

/**
 * How much of the two services a verification compares, as the wizard and the settings tab both ask. The services and
 * the sign-in services are always `COMPARISON`'s.
 */
export interface CheckDraft {
  scope: Scope;
  scopeValue: string;
}

export const EMPTY_CHECK: CheckDraft = { scope: "all", scopeValue: "" };

/** Why the draft cannot be saved, in the words the form shows, or null when it can. The server checks the same. */
export function checkProblem(draft: CheckDraft): string | null {
  if (draft.scope === "all") {
    return null;
  }
  const value = draft.scopeValue.trim();
  if (value === "") {
    return `Enter the ${SCOPE_VALUES[draft.scope].label.toLowerCase()} to check`;
  }
  if (value.length > MAX_SCOPE_VALUE) {
    return `Keep the ${SCOPE_VALUES[draft.scope].label.toLowerCase()} to ${MAX_SCOPE_VALUE} characters`;
  }
  return scopeValueProblem(draft.scope, value);
}

/** The draft as the actions take it. */
export function checkInput(draft: CheckDraft): {
  reference_url: string;
  target_url: string;
  scope: Scope;
  scope_value: string | null;
  sign_in_origins: string[];
} {
  return {
    reference_url: COMPARISON.reference.url,
    target_url: COMPARISON.target.url,
    scope: draft.scope,
    scope_value: draft.scope === "all" ? null : draft.scopeValue.trim(),
    sign_in_origins: [...COMPARISON.signInOrigins]
  };
}

/** The services every verification compares and their sign-in services, which the hub offers no choice of yet. */
export function Comparison() {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-[13px]">
      <dt className="text-asst-muted">Reference service</dt>
      <dd className="break-all">
        {COMPARISON.reference.name}, {COMPARISON.reference.url}
      </dd>
      <dt className="text-asst-muted">New service</dt>
      <dd className="break-all">
        {COMPARISON.target.name}, {COMPARISON.target.url}
      </dd>
      <dt className="text-asst-muted">Sign-in services</dt>
      <dd className="break-all">{COMPARISON.signInOrigins.join(", ")}</dd>
    </dl>
  );
}

export function CheckFields({ draft, onChange, disabled = false }: Readonly<{ draft: CheckDraft; onChange: (draft: CheckDraft) => void; disabled?: boolean }>) {
  const ids = useId();
  return (
    <div className="flex flex-col gap-4">
      <Comparison />
      <fieldset className="flex flex-col gap-2 text-[13px]">
        <legend className="mb-1">What to check</legend>
        {SCOPES.map((scope) => (
          <div key={scope} className="flex items-center gap-2">
            <input
              id={`${ids}-scope-${scope}`}
              type="radio"
              name={`${ids}-scope`}
              value={scope}
              checked={draft.scope === scope}
              disabled={disabled}
              onChange={() => onChange({ ...draft, scope })}
            />
            <label htmlFor={`${ids}-scope-${scope}`}>{SCOPE_LABELS[scope]}</label>
          </div>
        ))}
      </fieldset>
      {draft.scope === "all" ? null : (
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-value`}>{SCOPE_VALUES[draft.scope].label}</label>
          <p id={`${ids}-value-hint`} className="text-xs text-asst-faint">
            {SCOPE_VALUES[draft.scope].hint}
          </p>
          <input
            id={`${ids}-value`}
            value={draft.scopeValue}
            disabled={disabled}
            aria-describedby={`${ids}-value-hint`}
            onChange={(event) => onChange({ ...draft, scopeValue: event.target.value })}
            className={`${FIELD} max-w-md`}
          />
        </div>
      )}
    </div>
  );
}

/** Why `name` cannot name a verification, or null when it can. */
export function nameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "") {
    return "Give the verification a name";
  }
  return trimmed.length > MAX_VERIFICATION_NAME ? `Keep the name to ${MAX_VERIFICATION_NAME} characters` : null;
}

/** Why `retention` cannot be how many days runs are kept, or null when it can. */
export function retentionProblem(retention: string): string | null {
  const days = Number(retention);
  return Number.isInteger(days) && days >= MIN_RETENTION_DAYS && days <= MAX_RETENTION_DAYS
    ? null
    : `Keep runs for between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days`;
}
