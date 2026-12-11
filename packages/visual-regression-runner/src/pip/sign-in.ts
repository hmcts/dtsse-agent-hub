import type { Browser } from "playwright";
import type { ParityUser } from "../fixtures/fixtures.ts";
import { type BrowserReach, confinedPage } from "../reach.ts";
import { CFT_LOGIN_PATH, cftIdamForm, SIGN_IN_TIMEOUT_MS, sessionCookies } from "../sign-in/idam-form.ts";

/**
 * Signs in to pip staging as the test account, through AAT IDAM as people do, and hands back each session's cookies,
 * one session per language, as pip keeps the language in the session. Only verified CFT users have an account, the
 * one CaTH's E2E suite signs in as, so fixture users with that role and provenance share it, and every other role and
 * provenance is reported as not compared. A sign-in only counts once the role's own home page opens, so an account
 * that signs in without the role is reported, not used.
 */

const LOCALES = ["en", "cy"];
/** The one role and provenance the test account has. */
export const PIP_ACCOUNT = "VERIFIED/CFT_IDAM";
/** The page each role lands on, which pip redirects away from when the session lacks the role. */
const ROLE_HOME: Record<string, string> = { VERIFIED: "/account-home" };

export async function signInToPip(browser: Browser, options: PipSignInOptions): Promise<PipSignIns> {
  const result: PipSignIns = { users: {}, unavailable: {} };
  for (const key of [...new Set(options.users.map(accountKey))]) {
    const holders = options.users.filter((user) => accountKey(user) === key);
    if (key !== PIP_ACCOUNT) {
      for (const user of holders) {
        result.unavailable[user.id] = `no ${key} test account configured`;
      }
      continue;
    }
    const role = (holders[0] as ParityUser).role;
    try {
      const cookies: PipSignedInUser["cookies"] = {};
      for (const locale of LOCALES) {
        cookies[locale] = await signIn(browser, options, role, locale);
      }
      for (const holder of holders) {
        result.users[holder.id] = { account: key, email: options.email, role, cookies };
      }
      options.log(`signed in to pip as the ${key} test account for ${holders.map((holder) => holder.id).join(", ")}`);
    } catch (error) {
      const reason = `signing in as the ${key} test account failed: ${(error as Error).message.split("\n")[0]}`;
      for (const user of holders) {
        result.unavailable[user.id] = reason;
      }
    }
  }
  return result;
}

function accountKey(user: ParityUser): string {
  return `${user.role}/${user.provenance}`;
}

async function signIn(browser: Browser, options: PipSignInOptions, role: string, locale: string): Promise<{ name: string; value: string }[]> {
  const { context, page } = await confinedPage(browser, options.reach);
  try {
    const timeout = options.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
    const host = new URL(options.baseUrl).hostname;
    await page.goto(`${options.baseUrl}${CFT_LOGIN_PATH}?lng=${locale}`);
    await cftIdamForm(page, options.email, options.password, timeout);
    await page.waitForURL((url) => url.hostname === host, { timeout });
    const home = ROLE_HOME[role] as string;
    const { landed, cookies } = await sessionCookies(page, options.baseUrl, home, locale);
    if (landed.hostname !== host || landed.pathname !== home) {
      throw new Error(`signed in, but ${home} sent the session to ${landed.pathname}: the account may lack the ${role} role`);
    }
    if (!cookies.length) {
      throw new Error("signing in through CFT IDAM left no pip session");
    }
    return cookies;
  } finally {
    await context.close();
  }
}

export interface PipSignInOptions {
  baseUrl: string;
  reach: BrowserReach;
  email: string;
  password: string;
  users: ParityUser[];
  log: (line: string) => void;
  timeoutMs?: number;
}

export interface PipSignIns {
  users: Record<string, PipSignedInUser>;
  /** Fixture users that could not be signed in, with why. */
  unavailable: Record<string, string>;
}

export interface PipSignedInUser {
  /** The "<role>/<provenance>" whose test account the session belongs to. */
  account: string;
  /** The account's email, which pip's accounts are looked up by. */
  email: string;
  role: string;
  /** The session's cookies, per language. */
  cookies: Record<string, { name: string; value: string }[]>;
}
