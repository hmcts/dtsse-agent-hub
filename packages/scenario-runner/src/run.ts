import type { BrowserContext, Page } from "playwright-core";
import { describeAction, runBrowserAction } from "./actions.ts";
import { type AddressGuardOptions, createAddressGuard } from "./addresses.ts";
import { readCapture } from "./capture.ts";
import { confine, openPage } from "./confine.ts";
import { runHttpStep } from "./http-step.ts";
import { createOriginAllowlist, type OriginAllowlist, originOf, resolveWithin } from "./origins.ts";
import { DEFAULT_RUN_MS, type RunEvent, type RunnerCookie, type RunRequest } from "./protocol.ts";
import { createScope, type Scope, scrub } from "./template.ts";

export const ACTION_TIMEOUT_MS = 15_000;

/** A fresh, isolated browser context; the run closes it. */
export type NewContext = () => Promise<BrowserContext>;

class StepFailure extends Error {
  readonly index: number;

  constructor(index: number, message: string) {
    super(message);
    this.index = index;
  }
}

function plainCookies(cookies: Awaited<ReturnType<BrowserContext["cookies"]>>): RunnerCookie[] {
  return cookies.map(({ name, value, domain, path, expires, httpOnly, secure, sameSite }) => ({
    name,
    value,
    domain,
    path,
    expires,
    httpOnly,
    secure,
    sameSite
  }));
}

/**
 * Runs the recipe in a new context and reports each step started as it starts, then how the run ended. Never throws:
 * a run that cannot go on is a `failed` event. The run's time and the caller going away bound everything from the
 * request for a context onwards. The context is closed however the run ends, which also stops whatever was still in
 * flight.
 */
export async function runRecipe(
  newContext: NewContext,
  request: RunRequest,
  emit: (event: RunEvent) => void,
  signal?: AbortSignal,
  addresses: AddressGuardOptions = {}
): Promise<void> {
  const scope = createScope({ target: request.target, signIn: request.signIn, secrets: request.secrets });
  const failed = (index: number | null, error: string) => emit({ type: "failed", index, error: scrub(error, scope.secretValues()) });
  const targetOrigin = originOf(request.target);
  const signInOrigins = Object.values(request.signIn).map(originOf);
  if (targetOrigin === undefined || signInOrigins.includes(undefined)) {
    failed(null, "the target and sign-in addresses must be http or https URLs");
    return;
  }
  if (signal?.aborted) {
    failed(null, "the caller went away");
    return;
  }
  const allowed = createOriginAllowlist([targetOrigin, ...(signInOrigins as string[])]);
  const guard = createAddressGuard(addresses);

  const runMs = request.timeoutMs ?? DEFAULT_RUN_MS;
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`the run took longer than ${Math.round(runMs / 1000)}s`)), runMs);
    onAbort = () => reject(new Error("the caller went away"));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  const created = newContext();
  let context: BrowserContext | undefined;
  try {
    context = await Promise.race([created, expiry]);
    const open = context;
    open.setDefaultTimeout(ACTION_TIMEOUT_MS);
    open.setDefaultNavigationTimeout(ACTION_TIMEOUT_MS);
    await Promise.race([confine(open, allowed, guard), expiry]);
    const done = await Promise.race([drive(open, request, scope, allowed, guard, emit), expiry]);
    emit(done);
  } catch (error) {
    if (error instanceof StepFailure) {
      failed(error.index, error.message);
    } else {
      failed(null, error instanceof Error ? error.message : String(error));
    }
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) {
      signal?.removeEventListener("abort", onAbort);
    }
    if (context === undefined) {
      void created.then((late) => late.close()).catch(() => undefined);
    } else {
      await context.close().catch(() => undefined);
    }
  }
}

async function drive(
  context: BrowserContext,
  request: RunRequest,
  scope: Scope,
  allowed: OriginAllowlist,
  guard: (url: string) => Promise<void>,
  emit: (event: RunEvent) => void
): Promise<RunEvent> {
  const { recipe, target } = request;
  scope.declare(recipe.vars);
  let page: Page | undefined;
  for (const [index, step] of recipe.steps.entries()) {
    emit({ type: "step", index, label: step.label });
    try {
      let source: Parameters<typeof readCapture>[1];
      if (step.http !== undefined) {
        const outcome = await runHttpStep(step.http, scope, target, allowed, guard, context.request, ACTION_TIMEOUT_MS);
        source = { url: outcome.url, json: outcome.json, timeoutMs: ACTION_TIMEOUT_MS };
      } else {
        page ??= await openPage(context, allowed, guard);
        for (const action of step.browser ?? []) {
          try {
            await runBrowserAction(action, page, scope, target, allowed, ACTION_TIMEOUT_MS);
          } catch (error) {
            throw new Error(`${describeAction(action)}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
          }
        }
        source = { url: page.url(), page, timeoutMs: ACTION_TIMEOUT_MS };
      }
      for (const [name, capture] of Object.entries(step.capture ?? {})) {
        try {
          scope.set(name, await readCapture(capture, source, scope.render));
        } catch (error) {
          throw new Error(`capture ${name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      throw new StepFailure(index, error instanceof Error ? error.message : String(error));
    }
  }
  const startPath = new URL(resolveWithin(target, scope.render(recipe.start), allowed));
  const signInCookies: Record<string, RunnerCookie[]> = {};
  for (const origin of new Set(Object.values(request.signIn).map((value) => originOf(value) as string))) {
    signInCookies[origin] = plainCookies(await context.cookies(origin));
  }
  return {
    type: "done",
    startPath: `${startPath.pathname}${startPath.search}${startPath.hash}`,
    cookies: plainCookies(await context.cookies(target)),
    signInCookies
  };
}
