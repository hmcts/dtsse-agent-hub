import type { Environment } from "../auth/settings.ts";
import type { ViewerSettings } from "../port-viewer/settings.ts";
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

export type CheckedSignInOrigins = { ok: true; origins: CheckedSignInOrigin[]; merged: number } | { ok: false; error: string };

/** The addresses a sign-in service must not be: the project's links', the viewer's and the hub's. */
export interface OwnAddresses {
  /** The viewer's settings, or `undefined` when the viewer is off. */
  settings?: Pick<ViewerSettings, "host" | "hubOrigin">;
  linkOrigins: readonly string[];
}

function ownAddressRefusal(hostname: string, own: OwnAddresses): string | undefined {
  if (own.linkOrigins.some((origin) => URL.canParse(origin) && new URL(origin).hostname === hostname)) {
    return "that is this prototype's own address";
  }
  if (own.settings !== undefined && own.settings.host === hostname) {
    return "that is the viewer's address";
  }
  if (own.settings !== undefined && new URL(own.settings.hubOrigin).hostname === hostname) {
    return "that is the hub's address";
  }
  return undefined;
}

/**
 * Each value as an origin that passes `checkTargetUrl` as a link's does, carries no path, query or fragment and is not
 * an address of the prototype, the viewer or the hub, each once. A value the hub-wide list has is kept, so that it
 * still works if that list changes; `merged` counts the repeats folded into an earlier value. The error names the
 * value by position in the schema's own form, `sign_in_origins.<n>`, as a link's does.
 */
export function checkSignInOrigins(values: readonly string[], env: Environment | undefined, own: OwnAddresses): CheckedSignInOrigins {
  const origins = new Map<string, CheckedSignInOrigin>();
  for (const [index, value] of values.entries()) {
    const checked = checkTargetUrl(value, env);
    if (!checked.ok) {
      return { ok: false, error: `sign_in_origins.${index}: ${checked.reason}` };
    }
    if (checked.url.pathname !== "/" || checked.url.search !== "" || checked.url.hash !== "") {
      return { ok: false, error: `sign_in_origins.${index}: must be an origin only, with no path, query or fragment` };
    }
    const refusal = ownAddressRefusal(checked.hostname, own);
    if (refusal !== undefined) {
      return { ok: false, error: `sign_in_origins.${index}: ${refusal}` };
    }
    if (!origins.has(checked.origin)) {
      origins.set(checked.origin, { origin: checked.origin, hostname: checked.hostname, index });
    }
  }
  return { ok: true, origins: [...origins.values()], merged: values.length - origins.size };
}

/** The sign-in services a project's links and scenarios may use: the hub-wide ones and the project's own, each once, hub-wide first. */
export function effectiveSignInOrigins(projectOrigins: readonly string[], hubWide: readonly string[]): string[] {
  return [...new Set([...hubWide, ...projectOrigins])];
}
