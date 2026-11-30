import type { RunnerCookie } from "../feedback/scenario-runner-client.ts";
import { rewriteSetCookie } from "./forward.ts";
import { feedbackPrefix, SIGN_IN_COOKIE_PREFIX, signInPrefix, VIEWER_COOKIE_PREFIX } from "./paths.ts";

/**
 * The cookies that put a reviewer's browser where a scenario run left the prototype: every cookie the run ended with,
 * set the way the viewer sets what the prototype itself sends, and every cookie of an earlier scenario gone first. A
 * scenario's cookies are the browser's on the viewer's one host, so one scenario's session must not survive into the
 * next. The prototype's are under the link's prefix and each sign-in service's under its own, and a browser sends a
 * cookie only to a path inside the one it was set for, so each is handled by a request to its own path.
 */

const EXPIRED = "Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT";

/** An RFC 6265 cookie name, so one read from a header or a run is never written back with a delimiter in it. */
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** A semicolon or a control character, which would end the cookie's value or start a header of its own. */
function unsafeInCookie(value: string): boolean {
  return [...value].some((char) => char === ";" || char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
}

/** The names in a `Cookie` header, each once, in the order sent. */
function cookieNames(header: string | null): string[] {
  const names = (header ?? "").split(";").map((pair) => pair.split("=", 1)[0]?.trim() ?? "");
  return [...new Set(names.filter((name) => COOKIE_NAME.test(name)))];
}

/**
 * Whether the cookie's domain covers the host it is being set for. A run reads each service's cookies by its address,
 * so this only holds the set to the host it names even if the runner answers otherwise.
 */
function coversHost(domain: string, hostname: string): boolean {
  const bare = domain.startsWith(".") ? domain.slice(1) : domain;
  return bare !== "" && (hostname === bare || hostname.endsWith(`.${bare}`));
}

/** A cookie as a `Set-Cookie` value, or `undefined` for one that is already expired or cannot be written safely. */
export function setCookieValue(cookie: RunnerCookie, nowSeconds: number): string | undefined {
  const { name, value, path, expires, httpOnly, secure, sameSite } = cookie;
  if (!COOKIE_NAME.test(name) || unsafeInCookie(value) || !path.startsWith("/") || unsafeInCookie(path)) {
    return undefined;
  }
  // Playwright's -1 is a session cookie.
  if (expires > 0 && expires <= nowSeconds) {
    return undefined;
  }
  const parts = [`${name}=${value}`, `Path=${path}`];
  if (expires > 0) {
    parts.push(`Max-Age=${Math.ceil(expires - nowSeconds)}`);
  }
  if (httpOnly) {
    parts.push("HttpOnly");
  }
  // A browser refuses `SameSite=None` without `Secure`.
  if (secure || sameSite === "None") {
    parts.push("Secure");
  }
  parts.push(`SameSite=${sameSite}`);
  return parts.join("; ");
}

export interface PrototypeHandoffInput {
  token: string;
  /** The `Cookie` header the browser sent with the hand-off request. */
  requestCookie: string | null;
  target: { hostname: string };
  cookies: readonly RunnerCookie[];
  now: Date;
}

/**
 * The `Set-Cookie` values of the hand-off request at the link's prefix, expiries first so that a cookie the run sets
 * again is the one left.
 *
 * Everything the browser sent is expired but the viewer's own `ahv-` cookies, which are the hub's. The prototype's
 * are expired at the link's prefix, where `rewriteSetCookie` puts those without a path of their own; one set on a
 * deeper path is not reached, since the browser does not say where a cookie was set. Cookies named `__Host-` or
 * `__Secure-` are left, as the viewer never forwards or sets them for a link.
 */
export function prototypeHandoffCookies(input: PrototypeHandoffInput): string[] {
  const nowSeconds = input.now.getTime() / 1000;
  const prefix = feedbackPrefix(input.token);

  const expired: string[] = [];
  for (const name of cookieNames(input.requestCookie)) {
    const lower = name.toLowerCase();
    if (!name.startsWith(VIEWER_COOKIE_PREFIX) && !lower.startsWith("__host-") && !lower.startsWith("__secure-")) {
      expired.push(`${name}=; Path=${prefix}/; ${EXPIRED}`);
    }
  }

  const set: string[] = [];
  for (const cookie of input.cookies) {
    const value = coversHost(cookie.domain, input.target.hostname) ? setCookieValue(cookie, nowSeconds) : undefined;
    const rewritten = value === undefined ? undefined : rewriteSetCookie(value, prefix, { feedback: true });
    if (rewritten !== undefined) {
      set.push(rewritten);
    }
  }
  return [...expired, ...set];
}

export interface SignInHandoffInput {
  token: string;
  /** The sign-in service the request was made under, `host:port` when it has a port. */
  host: string;
  /** The `Cookie` header the browser sent with the hop. */
  requestCookie: string | null;
  /** `FEEDBACK_SIGN_IN_ORIGINS`: the only sign-in services whose cookies are set. */
  signInOrigins: readonly string[];
  signInCookies: Readonly<Record<string, readonly RunnerCookie[]>>;
  now: Date;
}

/**
 * The `Set-Cookie` values of the hop under one sign-in service's prefix: the `SIGN_IN_COOKIE_PREFIX` cookies the
 * browser sent there expired, then the run's cookies for that service set under the same prefix. Only this service's
 * cookies reach the hop, so only its own are touched.
 */
export function signInHandoffCookies(input: SignInHandoffInput): string[] {
  const { token, host, signInOrigins } = input;
  const nowSeconds = input.now.getTime() / 1000;
  const prefix = signInPrefix(token, host);

  const expired = cookieNames(input.requestCookie)
    .filter((name) => name.startsWith(SIGN_IN_COOKIE_PREFIX))
    .map((name) => `${name}=; Path=${prefix}/; ${EXPIRED}`);

  const set: string[] = [];
  for (const [origin, cookies] of Object.entries(input.signInCookies)) {
    if (!URL.canParse(origin) || !signInOrigins.includes(new URL(origin).origin) || new URL(origin).host !== host) {
      continue;
    }
    const { hostname } = new URL(origin);
    for (const cookie of cookies) {
      const value = coversHost(cookie.domain, hostname) ? setCookieValue(cookie, nowSeconds) : undefined;
      const rewritten = value === undefined ? undefined : rewriteSetCookie(value, prefix, { feedback: true, namePrefix: SIGN_IN_COOKIE_PREFIX });
      if (rewritten !== undefined) {
        set.push(rewritten);
      }
    }
  }
  return [...expired, ...set];
}
