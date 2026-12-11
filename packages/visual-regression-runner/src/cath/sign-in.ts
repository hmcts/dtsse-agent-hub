import type { Browser } from "playwright";
import { type ParityUser, required } from "../fixtures/fixtures.ts";
import { type BrowserReach, confinedPage } from "../reach.ts";
import { CFT_LOGIN_PATH, cftIdamForm, SIGN_IN_TIMEOUT_MS, sessionCookies } from "../sign-in/idam-form.ts";
import { withoutTrailingSlashes } from "../spec.ts";
import type { CathUser } from "./records.ts";

/**
 * Signs in to CaTH AAT as the test account, through AAT IDAM as people do, and hands back each session's cookies, one
 * session per language as CaTH keeps the language in the session. Fixture users with the same CaTH role share that
 * role's account, so a page is captured with the account's name and email rather than the fixture user's. IDAM only
 * makes verified users, so only VERIFIED has an account; every other role is reported, and its pages are not compared.
 * One role that cannot sign in (IDAM slow, a password expired) is reported the same way, and the check goes on.
 */

const LOCALES = ["en", "cy"];
const ACCOUNT_ROLE = "VERIFIED";
/** CaTH has no super admins; pip's map to the admin role with the same reach. */
export const CATH_ROLE: Record<string, string> = {
  VERIFIED: "VERIFIED",
  SYSTEM_ADMIN: "SYSTEM_ADMIN",
  INTERNAL_SUPER_ADMIN_CTSC: "INTERNAL_ADMIN_CTSC",
  INTERNAL_SUPER_ADMIN_LOCAL: "INTERNAL_ADMIN_LOCAL",
  INTERNAL_ADMIN_CTSC: "INTERNAL_ADMIN_CTSC",
  INTERNAL_ADMIN_LOCAL: "INTERNAL_ADMIN_LOCAL"
};

export async function signInToCath(browser: Browser, options: CathSignInOptions): Promise<SignIns> {
  const result: SignIns = { users: {}, cathUsers: {}, unavailable: {} };
  const roles = [...new Set(options.users.map((user) => required(CATH_ROLE[user.role], `CaTH role for ${user.id} (${user.role})`)))];
  for (const role of roles) {
    const holders = options.users.filter((user) => CATH_ROLE[user.role] === role);
    if (role !== ACCOUNT_ROLE) {
      for (const user of holders) {
        result.unavailable[user.id] = `no ${role} test account configured`;
      }
      continue;
    }
    try {
      const cookies: SignedInUser["cookies"] = {};
      for (const locale of LOCALES) {
        cookies[locale] = await signIn(browser, options, locale);
      }
      const user = await findUser(options.send, options.apiUrl, options.email);
      for (const holder of holders) {
        result.users[holder.id] = { userId: user.userId, role, cookies };
        result.cathUsers[holder.id] = { userId: user.userId, email: user.email, role: user.role, provenance: user.userProvenance };
      }
      options.log(`signed in to CaTH as the ${role} test account for ${holders.map((holder) => holder.id).join(", ")}`);
    } catch (error) {
      const reason = `signing in as the ${role} test account failed: ${(error as Error).message.split("\n")[0]}`;
      for (const holder of holders) {
        result.unavailable[holder.id] = reason;
      }
    }
  }
  return result;
}

async function signIn(browser: Browser, options: CathSignInOptions, locale: string): Promise<{ name: string; value: string }[]> {
  const { context, page } = await confinedPage(browser, options.reach);
  try {
    const timeout = options.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
    const host = new URL(options.baseUrl).hostname;
    await page.goto(`${options.baseUrl}${CFT_LOGIN_PATH}?lng=${locale}`);
    await cftIdamForm(page, options.email, options.password, timeout);
    await page.waitForURL((url) => url.hostname === host, { timeout });
    const { cookies } = await sessionCookies(page, options.baseUrl, "/", locale);
    if (!cookies.length) {
      throw new Error("signing in through CFT IDAM left no CaTH session");
    }
    return cookies;
  } finally {
    await context.close();
  }
}

async function findUser(send: typeof fetch, apiUrl: string, email: string): Promise<{ userId: string; email: string; role: string; userProvenance: string }> {
  const response = await send(`${withoutTrailingSlashes(apiUrl)}/test-support/users?${new URLSearchParams({ email })}`);
  if (!response.ok) {
    throw new Error(`CaTH has no user for the test account after it signed in: ${response.status}`);
  }
  return (await response.json()) as { userId: string; email: string; role: string; userProvenance: string };
}

export interface CathSignInOptions {
  baseUrl: string;
  apiUrl: string;
  reach: BrowserReach;
  email: string;
  password: string;
  users: ParityUser[];
  send: typeof fetch;
  log: (line: string) => void;
  timeoutMs?: number;
}

export interface SignIns {
  users: Record<string, SignedInUser>;
  /** The CaTH account behind each fixture user, which records belong to. */
  cathUsers: Record<string, CathUser>;
  /** Fixture users that could not be signed in, with why. */
  unavailable: Record<string, string>;
}

export interface SignedInUser {
  userId: string;
  role: string;
  /** The session's cookies, per language. */
  cookies: Record<string, { name: string; value: string }[]>;
}

/** What the check knows of CaTH once it has signed in: the sessions, the records made for them and the list types. */
export interface SignInResult {
  users: Record<string, SignedInUser>;
  unavailable: Record<string, string>;
  records: Record<string, Record<string, string>>;
  /** CaTH's list type id by name, for routes that take one in the path. */
  listTypes: Record<string, string>;
}
