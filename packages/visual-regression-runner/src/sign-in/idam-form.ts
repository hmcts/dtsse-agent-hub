import type { Page } from "playwright";

/**
 * CFT IDAM's sign-in form, filled as CaTH's E2E suite fills it, which tracks IDAM's pages: the new hmcts-access UI
 * asks for the email and the password on separate pages, the classic one on one. CaTH and pip both send CFT users to
 * it from /cft-login.
 */
export const SIGN_IN_TIMEOUT_MS = 30_000;
export const CFT_LOGIN_PATH = "/cft-login";

export async function cftIdamForm(page: Page, email: string, password: string, timeout: number = SIGN_IN_TIMEOUT_MS): Promise<void> {
  const classic = page.locator('input[type="text"]#username, input[type="email"]#username, input[name="username"]');
  const modern = page.locator("input#email");
  await classic.or(modern).first().waitFor({ state: "visible", timeout });
  if (await modern.isVisible()) {
    await modern.fill(email);
    await page.getByRole("button", { name: /^(continue|parhau)$/i }).click();
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole("button", { name: /^(continue|parhau)$/i }).click();
  } else {
    await classic.fill(email);
    await page.locator('input[type="password"]').fill(password);
    await page.locator('input[type="submit"], button[type="submit"]').first().click();
  }
}

/** Where the signed-in session ends up on `baseUrl`, and its cookies there, in the language `locale` asked for. */
export async function sessionCookies(
  page: Page,
  baseUrl: string,
  landing: string,
  locale: string
): Promise<{ landed: URL; cookies: { name: string; value: string }[] }> {
  // The language a session's pages render in is the last one it asked for
  await page.goto(`${baseUrl}${landing}?lng=${locale}`);
  const cookies = await page.context().cookies(baseUrl);
  return { landed: new URL(page.url()), cookies: cookies.map(({ name, value }) => ({ name, value })) };
}
