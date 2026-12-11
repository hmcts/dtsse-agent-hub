/**
 * What a verification is asked to compare and how much of it, as the wizard offers it and the pages describe it. Pure,
 * so the client components and the server share the one list.
 */

/**
 * The one comparison the hub can run: CaTH on AAT against pip on staging, the service it replaces, the APIs a run
 * seeds and removes its data through, and the identity providers their sign-ins pass through. Both sign CFT users in
 * through AAT IDAM, so one AAT test account signs in to both; pip test signs them in through perftest's instead. The
 * engine's flows are written for these services, so a verification is not offered others and the server records these
 * addresses whatever it is sent.
 */
export const COMPARISON = {
  reference: { name: "pip", url: "https://pip-frontend.staging.platform.hmcts.net" },
  target: { name: "CaTH", url: "https://cath.aat.platform.hmcts.net" },
  endpoints: {
    cath_api: "https://cath-api.aat.platform.hmcts.net",
    pip_data_management: "https://pip-data-management.staging.platform.hmcts.net",
    pip_account_management: "https://pip-account-management.staging.platform.hmcts.net"
  },
  signInOrigins: ["https://hmcts-access.aat.platform.hmcts.net", "https://idam-web-public.aat.platform.hmcts.net"]
} as const;

/** How much of the service a run checks unless asked otherwise: ui-baseline's `--all`, `--list-type` and `--route`. */
export const SCOPES = ["all", "list-type", "route"] as const;

export type Scope = (typeof SCOPES)[number];

export const SCOPE_LABELS: Readonly<Record<Scope, string>> = {
  all: "Everything",
  "list-type": "One list type",
  route: "One page"
};

/**
 * What the scope's value is, as the field asking for it is labelled, and the shape ui-baseline's command line insists
 * on for it (`cli-input.ts`), so a value saved here is one a run can be given.
 */
export const SCOPE_VALUES: Readonly<Record<Exclude<Scope, "all">, { label: string; hint: string; pattern: RegExp }>> = {
  "list-type": { label: "List type", hint: "The list type's name, such as CIVIL_DAILY_CAUSE_LIST", pattern: /^[A-Z][A-Z0-9_]{2,}$/ },
  route: { label: "Page", hint: "The page's path, such as /summary-of-publications", pattern: /^(?!.*\.\.)\/[A-Za-z0-9[\]._/-]*$/ }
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

/** A service's address as its host alone, as lists show it: "cath.aat.platform.hmcts.net". */
export function serviceHost(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url;
}

/** The two services as one phrase, the new one first: "cath.aat.platform.hmcts.net against pip-frontend.staging…". */
export function comparesText(referenceUrl: string, targetUrl: string): string {
  return `${serviceHost(targetUrl)} against ${serviceHost(referenceUrl)}`;
}
