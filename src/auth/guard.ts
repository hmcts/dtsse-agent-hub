/**
 * Which requests may be served without a session, and where a person may be sent after signing in. Pure functions
 * because both are wrong quietly: an over-broad exemption publishes pages, and an unchecked return path is an open
 * redirect.
 */

/**
 * The web app manifest and its icon are fetched by the browser to offer an install, without the page's cookies, and a
 * redirect to sign-in is not a manifest. Neither holds anything about a person.
 */
const EXEMPT_PATHS = ["/health", "/liveness", "/readiness", "/favicon.ico", "/manifest.webmanifest", "/assistant/icon.svg"];

/**
 * Every prefix ends in `/`, so `/health` does not also exempt `/health-summary`.
 *
 * `/api/agent/` authenticates every request itself with an Entra bearer token (`src/agent-auth/`); a redirect to a
 * sign-in page is not an answer an agent can act on. `/api/virtual/` (a virtual agent's pod, with its launch token) and
 * `/api/orchestrator/` (the orchestrator's application token) authenticate the same way, as does
 * `/api/visual-regression-runs/` (a visual regression run's runner, with its run token).
 *
 * `/api/ui/` is called by `fetch` and `EventSource`, which follow a redirect to a page they cannot read and so
 * cannot tell a person their session has ended. Every handler there answers 401 itself without one (`uiViewer`).
 */
const EXEMPT_PREFIXES = [
  "/pwa-icon/",
  "/health/",
  "/auth/",
  "/_next/",
  "/api/agent/",
  "/api/virtual/",
  "/api/orchestrator/",
  "/api/visual-regression-runs/",
  "/api/ui/"
];

export function exempt(pathname: string): boolean {
  return EXEMPT_PATHS.includes(pathname) || EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** A backslash, or any C0 control character or DEL. */
export function unsafeInAPath(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (character === "\\" || code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export const HOME = "/";

/**
 * The same-origin path a person may be returned to, or `/`. Refuses `//host` (protocol-relative), `/\host` (which
 * some browsers normalise into the same) and control characters (a newline in `Location` splits the response).
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value?.startsWith("/") || value.startsWith("//")) {
    return HOME;
  }
  if (unsafeInAPath(value)) {
    return HOME;
  }
  return value;
}

/** Query parameters that only a mistaken native form submit or a hand-edited link would put a secret in. */
const SECRET_PARAMETERS = new Set(["value", "token", "code", "password", "secret"]);

/** The OpenID Connect callback, whose authorisation `code` arrives in the query by design. */
const CALLBACK_PATH = "/auth/callback";

/**
 * Whether a GET or HEAD carries what looks like a secret in its query string. The proxy answers one with a redirect
 * to the bare path, so the page never renders the value into links, `redirect=` parameters or its own logs.
 */
export function carriesSecret(method: string, pathname: string, search: URLSearchParams): boolean {
  if ((method !== "GET" && method !== "HEAD") || pathname === CALLBACK_PATH) {
    return false;
  }
  for (const name of search.keys()) {
    if (SECRET_PARAMETERS.has(name.toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a request that acts for the signed-in person came from the hub's own pages. `ah_session` is `SameSite=Lax`,
 * which keeps it off a cross-site POST but not a same-site one, and the viewer's host, which serves agents' and
 * prototypes' pages, is the same site as the hub's: a script there can send `ah_session`-bearing requests to the hub,
 * and only what the browser stamps on the request tells the two apart.
 *
 * A browser's `Sec-Fetch-Site` must say `same-origin`, which needs no public origin to compare against, so it holds
 * on a preview whose `ENTRA_REDIRECT_URI` names another host. A browser too old to send it must send an `Origin` that
 * is the hub's own public origin (the redirect URI's, since a route handler's own URL carries the pod's listen
 * address). Neither header, or a different one, is refused.
 */
export function sameOriginRequest(request: Pick<Request, "headers">, publicOrigin: string | undefined): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) {
    return site === "same-origin";
  }
  const origin = request.headers.get("origin");
  return origin !== null && publicOrigin !== undefined && origin === publicOrigin;
}
