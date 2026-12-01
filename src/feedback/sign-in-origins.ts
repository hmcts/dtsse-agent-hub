import type { Environment } from "../auth/settings.ts";
import { checkTargetUrl } from "./targets.ts";

/**
 * The sign-in services, such as a prototype's own IDAM simulator, that one project's links and scenarios may use
 * besides the hub-wide `FEEDBACK_SIGN_IN_ORIGINS`.
 */

/** An origin that passed, with the host to resolve and the position of the value it came from. */
export interface CheckedSignInOrigin {
  origin: string;
  hostname: string;
  index: number;
}

export type CheckedSignInOrigins = { ok: true; origins: CheckedSignInOrigin[] } | { ok: false; error: string };

/**
 * Each value as an origin that passes `checkTargetUrl` as a link's does and carries no path, query or fragment, each
 * once and without any the hub-wide list already has. The error names the value by position, as a link's does.
 */
export function checkSignInOrigins(values: readonly string[], hubWide: readonly string[], env?: Environment): CheckedSignInOrigins {
  const origins = new Map<string, CheckedSignInOrigin>();
  for (const [index, value] of values.entries()) {
    const checked = checkTargetUrl(value, env);
    if (!checked.ok) {
      return { ok: false, error: `signInOrigins.${index}: ${checked.reason}` };
    }
    if (checked.url.pathname !== "/" || checked.url.search !== "" || checked.url.hash !== "") {
      return { ok: false, error: `signInOrigins.${index}: must be an origin only, with no path, query or fragment` };
    }
    if (!hubWide.includes(checked.origin) && !origins.has(checked.origin)) {
      origins.set(checked.origin, { origin: checked.origin, hostname: checked.hostname, index });
    }
  }
  return { ok: true, origins: [...origins.values()] };
}

/** The sign-in services a project's links and scenarios may use: the hub-wide ones and the project's own, each once, hub-wide first. */
export function effectiveSignInOrigins(projectOrigins: readonly string[], hubWide: readonly string[]): string[] {
  return [...new Set([...hubWide, ...projectOrigins])];
}
