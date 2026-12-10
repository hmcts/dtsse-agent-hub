/**
 * What a verification is asked to compare and how much of it, as the wizard offers it and the pages describe it. Pure,
 * so the client components and the server share the one list.
 */

/**
 * The one comparison the hub can run: CaTH on AAT against pip on test, the service it replaces, and the identity
 * providers their sign-ins pass through (CaTH's AAT IDAM, pip test's perftest IDAM). The engine's fixtures and set-up
 * skill are written for these services, so a verification is not offered others.
 */
export const COMPARISON = {
  reference: { name: "pip", url: "https://pip-frontend.test.platform.hmcts.net" },
  target: { name: "CaTH", url: "https://cath.aat.platform.hmcts.net" },
  signInOrigins: [
    "https://hmcts-access.aat.platform.hmcts.net",
    "https://idam-web-public.aat.platform.hmcts.net",
    "https://hmcts-access.perftest.platform.hmcts.net",
    "https://idam-web-public.perftest.platform.hmcts.net"
  ]
} as const;

export function isComparisonSignIn(origin: string): boolean {
  return (COMPARISON.signInOrigins as readonly string[]).includes(origin);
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
 * Whether `value` is an address of a service a verification compares: written out as `https://` (the migration's check reads the text, not
 * the URL it parses to), with a host and no user name or password.
 */
export function isServiceUrl(value: string): boolean {
  if (!value.startsWith("https://") || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return url.hostname !== "" && url.username === "" && url.password === "";
}

/**
 * Whether `value` is an identity provider a verification's sign-ins may pass through, such as AAT IDAM: a service
 * address, as `isServiceUrl` has it, with no path, query or fragment.
 */
export function isSignInOrigin(value: string): boolean {
  if (!isServiceUrl(value)) {
    return false;
  }
  const url = new URL(value);
  return url.pathname === "/" && url.search === "" && url.hash === "";
}

/** A service's address as its host alone, as lists show it: "cath.aat.platform.hmcts.net". */
export function serviceHost(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url;
}

/** The two services as one phrase, the new one first: "cath.aat.platform.hmcts.net against pip-frontend.test…". */
export function comparesText(referenceUrl: string, targetUrl: string): string {
  return `${serviceHost(targetUrl)} against ${serviceHost(referenceUrl)}`;
}
