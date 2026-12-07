import { describeAction, runBrowserAction } from "@hmcts-cft/scenario-runner/src/actions.ts";
import { type CaptureSource, readCapture } from "@hmcts-cft/scenario-runner/src/capture.ts";
import { confine, openPage } from "@hmcts-cft/scenario-runner/src/confine.ts";
import { runHttpStep } from "@hmcts-cft/scenario-runner/src/http-step.ts";
import type { OriginAllowlist } from "@hmcts-cft/scenario-runner/src/origins.ts";
import type { BrowserAction, RecipeStep } from "@hmcts-cft/scenario-runner/src/protocol.ts";
import { type Scope, scrub } from "@hmcts-cft/scenario-runner/src/template.ts";
import type { BrowserContext, Page } from "playwright";

/** How long one action or request may take: a seeding call to a test environment can be slow. */
export const STEP_TIMEOUT_MS = 60_000;

/** Where one side's steps run: its service, the origins they may reach, and the scope their `{{name}}`s come from. */
export interface SideRuntime {
  baseUrl: string;
  allowed: OriginAllowlist;
  guard: (url: string) => Promise<void>;
  scope: Scope;
  /** How long one action or request may take. */
  timeoutMs: number;
}

export class StepFailed extends Error {
  readonly label: string;

  constructor(label: string, message: string) {
    super(`${label}: ${message}`);
    this.label = label;
  }
}

/** Plays browser actions on `page`, each in turn. */
export async function playActions(page: Page, actions: readonly BrowserAction[], side: SideRuntime): Promise<void> {
  for (const action of actions) {
    try {
      await runBrowserAction(action, page, side.scope, side.baseUrl, side.allowed, side.timeoutMs);
    } catch (error) {
      throw new Error(`${describeAction(action)} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * Plays recipe steps in order in `context`: an HTTP step through the context's own client, so it shares the page's
 * cookies, and a browser step on one page kept open for the lot. What a step captures is set in the scope for the
 * steps after it, and for whatever the side plays afterwards. The browser is held to the side's own service, redirects
 * included. A failing step stops the rest, with its label and no secret in the message.
 */
export async function playSteps(context: BrowserContext, steps: readonly RecipeStep[], side: SideRuntime): Promise<void> {
  if (steps.some((step) => step.http === undefined)) {
    await confine(context, side.allowed, side.guard);
  }
  let page: Page | undefined;
  for (const step of steps) {
    try {
      let source: CaptureSource;
      if (step.http !== undefined) {
        const outcome = await runHttpStep(step.http, side.scope, side.baseUrl, side.allowed, side.guard, context.request, side.timeoutMs);
        source = { url: outcome.url, json: outcome.json, timeoutMs: side.timeoutMs };
      } else {
        page ??= await openPage(context, side.allowed, side.guard);
        await playActions(page, step.browser ?? [], side);
        source = { url: page.url(), page, timeoutMs: side.timeoutMs };
      }
      for (const [name, capture] of Object.entries(step.capture ?? {})) {
        side.scope.set(name, await readCapture(capture, source, side.scope.render));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new StepFailed(step.label, scrub(message, side.scope.secretValues()));
    }
  }
  await page?.close();
}
