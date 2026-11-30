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
    if ((await candidate.count()) > 0) {
      await candidate.first().click({ timeout });
      return;
    }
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
    await page.locator(action.fill).first().fill(scope.render(action.value), { timeout: timeoutMs });
  } else if ("check" in action) {
    await page.locator(action.check).first().check({ timeout: timeoutMs });
  } else if ("select" in action) {
    await page.locator(action.select).first().selectOption(scope.render(action.value), { timeout: timeoutMs });
  } else if ("click" in action) {
    await click(page, action.click, timeoutMs);
  } else if ("waitFor" in action) {
    await page.locator(action.waitFor).first().waitFor({ state: "visible", timeout: timeoutMs });
  } else {
    const found = action.text === undefined ? page.locator(action.expect) : page.locator(action.expect).filter({ hasText: scope.render(action.text) });
    try {
      await found.first().waitFor({ state: "visible", timeout: timeoutMs });
    } catch {
      throw new Error(`expected ${action.expect} to be visible${action.text === undefined ? "" : ` and contain "${scope.render(action.text)}"`}`);
    }
  }
}

/** A short description of an action for a failure message; a typed value is never part of it. */
export function describeAction(action: BrowserAction): string {
  const [kind, subject] = Object.entries(action)[0] as [string, string];
  return `${kind} ${subject}`;
}
