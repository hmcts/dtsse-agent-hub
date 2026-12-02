"use client";

import { useId } from "react";
import { FIELD } from "@/components/feedback/dev/look";
import { MAX_SCOPE_VALUE, MAX_TARGET_URL } from "@/visual-regression/limits";
import { type Comparison, SCOPE_LABELS, SCOPE_VALUES, SCOPES, type Scope, scopeValueProblem } from "@/visual-regression/verification";

/** Where a verification checks the new service and how much of it, as the wizard and the settings tab both ask. */
export interface CheckDraft {
  targetUrl: string;
  scope: Scope;
  scopeValue: string;
}

export const EMPTY_CHECK: CheckDraft = { targetUrl: "", scope: "all", scopeValue: "" };

/** Why the draft cannot be saved, in the words the form shows, or null when it can. The server checks the same. */
export function checkProblem(draft: CheckDraft): string | null {
  const url = draft.targetUrl.trim();
  if (url !== "") {
    if (url.length > MAX_TARGET_URL || !URL.canParse(url) || new URL(url).protocol !== "https:" || new URL(url).hostname === "") {
      return "Enter the new service's address, starting https://, or leave it blank for the default";
    }
  }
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
export function checkInput(draft: CheckDraft): { target_url: string; scope: Scope; scope_value: string | null } {
  return { target_url: draft.targetUrl.trim(), scope: draft.scope, scope_value: draft.scope === "all" ? null : draft.scopeValue.trim() };
}

export function CheckFields({
  comparison,
  draft,
  onChange,
  disabled = false
}: Readonly<{ comparison: Comparison; draft: CheckDraft; onChange: (draft: CheckDraft) => void; disabled?: boolean }>) {
  const ids = useId();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 text-[13px]">
        <label htmlFor={`${ids}-target`}>Address of the new service (optional)</label>
        <p id={`${ids}-target-hint`} className="text-xs text-asst-faint">
          Leave blank to check {comparison.defaultTargetUrl}. Give a pull request's preview address to check that instead.
        </p>
        <input
          id={`${ids}-target`}
          type="url"
          inputMode="url"
          placeholder="https://"
          value={draft.targetUrl}
          disabled={disabled}
          aria-describedby={`${ids}-target-hint`}
          onChange={(event) => onChange({ ...draft, targetUrl: event.target.value })}
          className={`${FIELD} max-w-md`}
        />
      </div>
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
