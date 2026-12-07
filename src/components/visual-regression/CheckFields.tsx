"use client";

import { useId } from "react";
import { FIELD } from "@/components/feedback/dev/look";
import {
  MAX_RETENTION_DAYS,
  MAX_SCOPE_VALUE,
  MAX_SERVICE_URL,
  MAX_SIGN_IN_ORIGINS,
  MAX_VERIFICATION_NAME,
  MIN_RETENTION_DAYS
} from "@/visual-regression/limits";
import { isServiceUrl, isSignInOrigin, SCOPE_LABELS, SCOPE_VALUES, SCOPES, type Scope, scopeValueProblem } from "@/visual-regression/verification";

/**
 * The two services a verification compares, how much of them, and the identity providers its sign-ins pass through,
 * as the wizard and the settings tab both ask. The sign-in services are one address to a line.
 */
export interface CheckDraft {
  referenceUrl: string;
  targetUrl: string;
  scope: Scope;
  scopeValue: string;
  signInOrigins: string;
}

export const EMPTY_CHECK: CheckDraft = { referenceUrl: "", targetUrl: "", scope: "all", scopeValue: "", signInOrigins: "" };

function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function addressProblem(value: string, which: string): string | null {
  const url = value.trim();
  return url !== "" && url.length <= MAX_SERVICE_URL && isServiceUrl(url)
    ? null
    : `Enter the ${which}'s address, starting https:// and with no user name or password`;
}

/** Why the draft cannot be saved, in the words the form shows, or null when it can. The server checks the same. */
export function checkProblem(draft: CheckDraft): string | null {
  const address = addressProblem(draft.referenceUrl, "reference service") ?? addressProblem(draft.targetUrl, "new service");
  if (address !== null) {
    return address;
  }
  const origins = lines(draft.signInOrigins);
  if (origins.length > MAX_SIGN_IN_ORIGINS) {
    return `Give at most ${MAX_SIGN_IN_ORIGINS} sign-in services`;
  }
  const wrong = origins.find((origin) => origin.length > MAX_SERVICE_URL || !isSignInOrigin(origin));
  if (wrong !== undefined) {
    return `Enter each sign-in service as an address starting https:// with no path, not ${wrong}`;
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
export function checkInput(draft: CheckDraft): {
  reference_url: string;
  target_url: string;
  scope: Scope;
  scope_value: string | null;
  sign_in_origins: string[];
} {
  return {
    reference_url: draft.referenceUrl.trim(),
    target_url: draft.targetUrl.trim(),
    scope: draft.scope,
    scope_value: draft.scope === "all" ? null : draft.scopeValue.trim(),
    sign_in_origins: lines(draft.signInOrigins)
  };
}

function AddressField({
  id,
  label,
  hint,
  value,
  disabled,
  onChange
}: Readonly<{ id: string; label: string; hint: string; value: string; disabled: boolean; onChange: (value: string) => void }>) {
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      <label htmlFor={id}>{label}</label>
      <p id={`${id}-hint`} className="text-xs text-asst-faint">
        {hint}
      </p>
      <input
        id={id}
        type="url"
        inputMode="url"
        placeholder="https://"
        value={value}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
        className={`${FIELD} max-w-md`}
      />
    </div>
  );
}

export function CheckFields({ draft, onChange, disabled = false }: Readonly<{ draft: CheckDraft; onChange: (draft: CheckDraft) => void; disabled?: boolean }>) {
  const ids = useId();
  return (
    <div className="flex flex-col gap-4">
      <AddressField
        id={`${ids}-reference`}
        label="Address of the reference service"
        hint="The service that is right, such as the one being replaced. Baselines are recorded from it."
        value={draft.referenceUrl}
        disabled={disabled}
        onChange={(referenceUrl) => onChange({ ...draft, referenceUrl })}
      />
      <AddressField
        id={`${ids}-target`}
        label="Address of the new service"
        hint="Where each run checks it, such as its AAT address or a pull request's preview."
        value={draft.targetUrl}
        disabled={disabled}
        onChange={(targetUrl) => onChange({ ...draft, targetUrl })}
      />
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
      <div className="flex flex-col gap-1 text-[13px]">
        <label htmlFor={`${ids}-sign-ins`}>Sign-in services (optional)</label>
        <p id={`${ids}-sign-ins-hint`} className="text-pretty text-xs text-asst-faint">
          Identity providers a sign-in passes through on its way back to either service, such as https://idam-web-public.aat.platform.hmcts.net. One to a line,
          at most {MAX_SIGN_IN_ORIGINS}. Only sign-ins may reach them.
        </p>
        <textarea
          id={`${ids}-sign-ins`}
          value={draft.signInOrigins}
          rows={3}
          spellCheck={false}
          disabled={disabled}
          aria-describedby={`${ids}-sign-ins-hint`}
          onChange={(event) => onChange({ ...draft, signInOrigins: event.target.value })}
          className={`${FIELD} max-w-md font-mono text-[12px]`}
        />
      </div>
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
