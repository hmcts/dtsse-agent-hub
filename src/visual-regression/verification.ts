/**
 * What a verification is asked to compare and how much of it, as the wizard offers it and the pages describe it. Pure,
 * so the client components and the server share the one list.
 */

/**
 * A pair of services a verification compares: the one being replaced, recorded as the baseline, and the new one each
 * run captures. Each is an adapter of ui-baseline's, which knows how to seed, sign in to and map the pages of both.
 */
export interface Comparison {
  id: string;
  label: string;
  hint: string;
  /** Where the new service is checked when the verification names nowhere else. */
  defaultTargetUrl: string;
}

export const COMPARISONS = [
  {
    id: "pip-cath",
    label: "CaTH against the original CaTH (pip)",
    hint: "Every page, list and download of the new Courts and Tribunals Hearings service, against pip-frontend's",
    defaultTargetUrl: "https://cath.aat.platform.hmcts.net"
  }
] as const satisfies readonly Comparison[];

export type ComparisonId = (typeof COMPARISONS)[number]["id"];

export const COMPARISON_IDS = COMPARISONS.map((comparison) => comparison.id) as [ComparisonId, ...ComparisonId[]];

export function comparisonOf(id: string): Comparison | undefined {
  return COMPARISONS.find((comparison) => comparison.id === id);
}

/** How much of the service a run checks unless asked otherwise: ui-baseline's `--all`, `--ticket`, `--list-type`, `--route` and `--journey`. */
export const SCOPES = ["all", "ticket", "list-type", "route", "journey"] as const;

export type Scope = (typeof SCOPES)[number];

export const SCOPE_LABELS: Readonly<Record<Scope, string>> = {
  all: "Everything",
  ticket: "One ticket's pages",
  "list-type": "One list type",
  route: "One page",
  journey: "One journey"
};

/**
 * What the scope's value is, as the field asking for it is labelled, and the shape ui-baseline's command line insists
 * on for it (`cli-input.ts`), so a value saved here is one a run can be given.
 */
export const SCOPE_VALUES: Readonly<Record<Exclude<Scope, "all">, { label: string; hint: string; pattern: RegExp }>> = {
  ticket: { label: "Ticket", hint: "The cath-service GitHub issue number whose pages to check, such as 743", pattern: /^\d+$/ },
  "list-type": { label: "List type", hint: "The list type's name, such as CIVIL_DAILY_CAUSE_LIST", pattern: /^[A-Z][A-Z0-9_]{2,}$/ },
  route: { label: "Page", hint: "The page's path, such as /summary-of-publications", pattern: /^(?!.*\.\.)\/[A-Za-z0-9[\]._/-]*$/ },
  journey: { label: "Journey", hint: "The journey's id, such as subscription-basket", pattern: /^[a-z0-9][a-z0-9-]*$/ }
};

export function isScope(value: unknown): value is Scope {
  return (SCOPES as readonly unknown[]).includes(value);
}

/** The scope as one phrase: "Everything", or what it is narrowed to and to which. */
export function scopeText(scope: Scope, value: string | null): string {
  return scope === "all" || value === null ? SCOPE_LABELS.all : `${SCOPE_VALUES[scope].label}: ${value}`;
}

/** Why `value` cannot narrow a verification to `scope`, or null when it can. */
export function scopeValueProblem(scope: Exclude<Scope, "all">, value: string): string | null {
  const { label, hint } = SCOPE_VALUES[scope];
  return SCOPE_VALUES[scope].pattern.test(value) ? null : `${label} is not in the shape a check takes. ${hint}`;
}

/**
 * Whether `value` is an address a run may check: written out as `https://` (the migration's check reads the text, not
 * the URL it parses to), with a host and no user name or password.
 */
export function isTargetUrl(value: string): boolean {
  if (!value.startsWith("https://") || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return url.hostname !== "" && url.username === "" && url.password === "";
}
