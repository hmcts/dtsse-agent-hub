import { type AddressGuardOptions, createAddressGuard } from "@hmcts-cft/scenario-runner/src/addresses.ts";
import { confine, openPage } from "@hmcts-cft/scenario-runner/src/confine.ts";
import { createOriginAllowlist, originOf } from "@hmcts-cft/scenario-runner/src/origins.ts";
import { createScope } from "@hmcts-cft/scenario-runner/src/template.ts";
import type { Browser, BrowserContext } from "playwright";
import { type RunSpec, type Side, sideUrl } from "./spec.ts";
import { playActions, type SideRuntime, STEP_TIMEOUT_MS } from "./steps.ts";

/** A browser cookie as Playwright gives and takes it. */
export type Cookie = Awaited<ReturnType<BrowserContext["cookies"]>>[number];

/**
 * The side's runtime: its service is the only origin its steps reach, `{{target}}` is that service's address, the
 * spec's vars are declared in order, and its secrets fill `{{secret:<name>}}`.
 */
export function sideRuntime(spec: RunSpec, side: Side, addresses: AddressGuardOptions = {}, timeoutMs: number = STEP_TIMEOUT_MS): SideRuntime {
  const baseUrl = sideUrl(spec, side);
  const origin = originOf(baseUrl);
  if (origin === undefined) {
    throw new Error(`the ${side} service's address is not an http or https URL`);
  }
  const scope = createScope({ target: baseUrl, signIn: {}, secrets: spec.secrets });
  scope.declare(spec.vars);
  return { baseUrl, allowed: createOriginAllowlist([origin]), guard: createAddressGuard(addresses), scope, timeoutMs };
}

/**
 * The side as its sign-ins play it: the spec's sign-in services, such as AAT IDAM, may be reached as well as the side's
 * own service, since a sign-in passes through one on its way back. Nothing else the side plays may reach them.
 */
export function signInRuntime(spec: RunSpec, runtime: SideRuntime): SideRuntime {
  const origins = [runtime.baseUrl, ...spec.sign_in_origins].map((url) => originOf(url));
  if (origins.includes(undefined)) {
    throw new Error("a sign-in service's address is not an http or https URL");
  }
  return { ...runtime, allowed: createOriginAllowlist(origins as string[]) };
}

/**
 * Signs in as each of the spec's sign-ins on `side`, each in a context of its own, and answers the cookies each left
 * the browser with for the side's service. Every request the browser makes, redirects and form posts included, is held
 * to the side's service and its sign-in services, because a sign-in is where a run's secrets are typed. A sign-in that
 * fails fails the run: every page viewed as it would be captured signed out and compared as though it were right.
 */
export async function signInAll(browser: Browser, spec: RunSpec, side: Side, runtime: SideRuntime): Promise<Map<string, Cookie[]>> {
  const cookies = new Map<string, Cookie[]>();
  const through = signInRuntime(spec, runtime);
  for (const signIn of spec.sign_ins) {
    const context = await browser.newContext({ ignoreHTTPSErrors: false });
    try {
      await confine(context, through.allowed, through.guard);
      const page = await openPage(context, through.allowed, through.guard);
      try {
        await playActions(page, signIn[side], through);
      } catch (error) {
        throw new Error(`signing in as ${signIn.name} on the ${side} service failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      cookies.set(signIn.name, await context.cookies(runtime.baseUrl));
    } finally {
      await context.close();
    }
  }
  return cookies;
}

/** The cookies to view a page or journey as `viewAs`, or none for signed out. */
export function cookiesFor(signIns: ReadonlyMap<string, Cookie[]>, viewAs: string | undefined): Cookie[] {
  if (viewAs === undefined) {
    return [];
  }
  const found = signIns.get(viewAs);
  if (found === undefined) {
    throw new Error(`there is no sign-in called ${viewAs}`);
  }
  return found;
}
