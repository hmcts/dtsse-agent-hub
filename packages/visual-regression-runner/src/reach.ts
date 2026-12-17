import type { AddressGuardOptions } from "@hmcts-cft/scenario-runner/src/addresses.ts";
import { createAddressGuard } from "@hmcts-cft/scenario-runner/src/addresses.ts";
import { confine, openPage } from "@hmcts-cft/scenario-runner/src/confine.ts";
import { createOriginAllowlist, originOf } from "@hmcts-cft/scenario-runner/src/origins.ts";
import type { Browser, BrowserContext, Page } from "playwright";
import type { RunSpec } from "./spec.ts";

/**
 * What a run may reach. Its API calls are Node `fetch` to the spec's fixed endpoints and Entra ID's token endpoint,
 * and nothing else. Its browsers, where the test account's password is typed, reach only the captured service and the
 * sign-in services the spec names.
 */

export const LOGIN_ORIGIN = "https://login.microsoftonline.com";

/** Where a run's API calls may go: the spec's endpoints and Entra ID. */
export function apiOrigins(spec: RunSpec): string[] {
  return [spec.endpoints.cath_api, spec.endpoints.pip_data_management, spec.endpoints.pip_account_management, LOGIN_ORIGIN].map((url) => originOf(url) ?? url);
}

/** `send`, refusing any address on an origin it was not given, before anything is sent. */
export function confinedFetch(origins: readonly string[], send: typeof fetch): typeof fetch {
  const allowed = createOriginAllowlist(origins);
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!allowed.allows(url)) {
      return Promise.reject(new Error(`the run may not call ${originOf(url) ?? "that address"}`));
    }
    return send(input, init);
  };
}

/** What a browser context of the run may reach, and the check each address must also pass. */
export interface BrowserReach {
  origins: string[];
  guard: (url: string) => Promise<void>;
}

/** The captured service and the spec's sign-in services, with private addresses allowed only as `addresses` allows. */
export function browserReach(serviceUrl: string, signInOrigins: readonly string[], addresses: AddressGuardOptions = {}): BrowserReach {
  const origins = [serviceUrl, ...signInOrigins].map((url) => originOf(url));
  if (origins.includes(undefined)) {
    throw new Error("a service's address is not an http or https URL");
  }
  return { origins: origins as string[], guard: createAddressGuard(addresses) };
}

/**
 * A context and page held to `reach`, redirects and form posts included: every request the browser makes for it is
 * refused unless its origin is allowed and its address passes the guard.
 */
export async function confinedPage(browser: Browser, reach: BrowserReach): Promise<{ context: BrowserContext; page: Page }> {
  const allowed = createOriginAllowlist(reach.origins);
  const context = await browser.newContext({ ignoreHTTPSErrors: false });
  await confine(context, allowed, reach.guard);
  return { context, page: await openPage(context, allowed, reach.guard) };
}

/** A client-credentials token from Entra ID. The answer can echo the request, so only its status is reported. */
export async function clientCredentialsToken(
  send: typeof fetch,
  client: { tenant: string; clientId: string; clientSecret: string; scope: string },
  what: string
): Promise<string> {
  const response = await send(`${LOGIN_ORIGIN}/${encodeURIComponent(client.tenant)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
      scope: `${client.scope}/.default`,
      grant_type: "client_credentials"
    })
  });
  if (!response.ok) {
    throw new Error(`Entra ID refused a token for ${what}: ${response.status}`);
  }
  return ((await response.json()) as { access_token: string }).access_token;
}
