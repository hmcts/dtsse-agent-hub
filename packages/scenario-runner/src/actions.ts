import type { Locator, Page } from "playwright-core";
import { type OriginAllowlist, resolveWithin } from "./origins.ts";
import type { BrowserAction } from "./protocol.ts";
import type { Scope } from "./template.ts";

/**
 * Whether a click's target is meant as a CSS or Playwright selector rather than the name a person sees on a button
 * or link: it starts like a selector, holds selector syntax, or is a bare element name.
 */
export function looksLikeSelector(value: string): boolean {
  return (
    /^(?:[#.[*:]|\/\/|\w+=)/.test(value) ||
    /[>[\]]/.test(value) ||
    /^[a-z][a-z0-9]*[#.][\w-]+/.test(value) ||
    /^(?:a|button|input|select|textarea|form|label|h[1-6]|p|li|ul|table|tr|td|th|summary|details)$/.test(value)
  );
}

async function click(page: Page, target: string, timeout: number): Promise<void> {
  if (looksLikeSelector(target)) {
    await page.locator(target).first().click({ timeout });
    return;
  }
  const candidates: Locator[] = [page.getByRole("button", { name: target }), page.getByRole("link", { name: target }), page.getByText(target)];
  const [first, ...rest] = candidates as [Locator, ...Locator[]];
  await rest
    .reduce((union, candidate) => union.or(candidate), first)
    .first()
    .waitFor({ state: "visible", timeout });
  for (const candidate of candidates) {
    const visible = candidate.filter({ visible: true }).first();
    if ((await visible.count()) > 0) {
      await visible.click({ timeout });
      return;
    }
  }
}

/** Waits for the expected element, with the expected text when given, to be visible. */
async function expectVisible(page: Page, scope: Scope, action: { expect: string; text?: string }, timeoutMs: number): Promise<void> {
  const selector = scope.render(action.expect);
  const text = action.text === undefined ? undefined : scope.render(action.text);
  const found = text === undefined ? page.locator(selector) : page.locator(selector).filter({ hasText: text });
  try {
    await found.first().waitFor({ state: "visible", timeout: timeoutMs });
  } catch {
    const detail = text === undefined ? "" : ` and contain "${text}"`;
    throw new Error(`expected ${selector} to be visible${detail}`);
  }
}

/** One browser action on the page, each given `timeoutMs` to complete. */
export async function runBrowserAction(
  action: BrowserAction,
  page: Page,
  scope: Scope,
  target: string,
  allowed: OriginAllowlist,
  timeoutMs: number
): Promise<void> {
  if ("goto" in action) {
    await page.goto(resolveWithin(target, scope.render(action.goto), allowed), { timeout: timeoutMs, waitUntil: "load" });
  } else if ("fill" in action) {
    await page.locator(scope.render(action.fill)).first().fill(scope.render(action.value), { timeout: timeoutMs });
  } else if ("check" in action) {
    await page.locator(scope.render(action.check)).first().check({ timeout: timeoutMs });
  } else if ("select" in action) {
    await page.locator(scope.render(action.select)).first().selectOption(scope.render(action.value), { timeout: timeoutMs });
  } else if ("click" in action) {
    await click(page, scope.render(action.click), timeoutMs);
  } else if ("waitFor" in action) {
    await page.locator(scope.render(action.waitFor)).first().waitFor({ state: "visible", timeout: timeoutMs });
  } else {
    await expectVisible(page, scope, action, timeoutMs);
  }
}

/** A short description of an action for a failure message; a typed value is never part of it. */
export function describeAction(action: BrowserAction): string {
  const [kind, subject] = Object.entries(action)[0] as [string, string];
  return `${kind} ${subject}`;
}
