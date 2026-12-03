import { canOpenVirtualAgentPort, feedbackLinkAccess } from "../access/rules.ts";
import type { Environment } from "../auth/settings.ts";
import type { RunCookies } from "../feedback/reviewer-run-store.ts";
import { effectiveSignInOrigins } from "../feedback/sign-in-origins.ts";
import { checkTargetUrl, type Resolve } from "../feedback/targets.ts";
import { publicUrl } from "../virtual-agents/ports.ts";
import { declaresTooLongBody, type Fetch, type ForwardRoute, forward, isRewritableHtml, PROXY_BODY_LIMIT_BYTES, UpstreamUnreachable } from "./forward.ts";
import {
  AUTH_PATH,
  feedbackCookieName,
  feedbackPrefix,
  isFeedbackPath,
  LAST_PORT_COOKIE,
  landingPath,
  lastFeedbackCookie,
  lastPortCookie,
  lastPortTarget,
  parseViewerPath,
  refererTarget,
  reportCookieName,
  reportPrefix,
  reviewPath,
  SIGN_IN_GRANT_COOKIE,
  scenarioClearOf,
  scenarioClearPath,
  scenarioRunOf,
  signInPathOf,
  signInPrefix,
  TICKET_PARAMETER,
  ticketPath,
  viewerCookieName,
  viewerPrefix
} from "./paths.ts";
import { type ReportDependencies, serveReport } from "./report.ts";
import { prototypeHandoffCookies, signInHandoffCookies } from "./scenario-handoff.ts";
import { type ViewerSettings, viewerSettings } from "./settings.ts";
import {
  openFeedbackCookie,
  openFeedbackTicket,
  openReportTicket,
  openSignInGrant,
  openTicket,
  openViewerCookie,
  SIGN_IN_GRANT_MAX_AGE,
  sealFeedbackCookie,
  sealFeedbackTicket,
  sealReportCookie,
  sealSignInGrant,
  sealTicket,
  sealViewerCookie,
  VIEWER_COOKIE_MAX_AGE
} from "./tickets.ts";
import { type WidgetBundle, widgetSnippet } from "./widget.ts";

/**
 * Every request to the viewer's host: the ticket exchange, the bounce through the hub for a person without a cookie,
 * forwarding for one with, and the feedback widget's bundle. The route handler only supplies the stores and `fetch`.
 */

/** What the viewer reads of a virtual agent on every request, so a deletion or a port going shuts it at once. */
export interface ViewerAgent {
  id: string;
  ownerOid: string;
  desired: string;
  statefulsetName: string;
  exposedPorts: number[];
}

/** What the viewer reads of a feedback link on every request, so revoking it or archiving its project shuts it at once. */
export interface ViewerFeedbackLink {
  token: string;
  /** The prototype's origin, which is all the viewer ever fetches for the link. */
  origin: string;
  prototypeVersion: string | null;
  revokedAt: Date | null;
  /** `signInOrigins` are the project's own sign-in services, served under this link besides `FeedbackDependencies.signInOrigins`. */
  project: { ownerOid: string; archivedAt: Date | null; maskInputs: boolean; signInOrigins?: readonly string[] };
  memberOids: string[];
}

/** Present only while feedback is on; without it every feedback path and the widget are not found. */
export interface FeedbackDependencies {
  findLink: (token: string) => Promise<ViewerFeedbackLink | null | undefined>;
  /** The prototype host's addresses when every one is public, else none (`publicAddresses`, cached). */
  publicAddresses: Resolve;
  /** Every prototype is fetched with this, which connects only to addresses `publicAddresses` passed (`pinnedFetch`). */
  fetch: Fetch;
  readWidget: () => Promise<WidgetBundle | undefined>;
  /** The person's ready scenario run on the link, left in place (`readScenarioRun`): `undefined` when there is none. */
  readScenarioRun: (run: { token: string; runId: string; oid: string }) => Promise<RunCookies | undefined>;
  /** Takes the person's ready scenario run on the link, once (`consumeScenarioRun`): `undefined` when there is none to take. */
  consumeScenarioRun: (run: { token: string; runId: string; oid: string }) => Promise<RunCookies | undefined>;
  /** A fresh nonce for each page's widget script. */
  nonce?: () => string;
  /** `FEEDBACK_SIGN_IN_ORIGINS` (`feedbackSignInOrigins`): the sign-in services served under every link's prefix, besides a link's project's own. */
  signInOrigins?: readonly string[];
  env?: Environment;
}

export interface ViewerDependencies {
  settings: ViewerSettings;
  /** `VIRTUAL_AGENT_PUBLIC_DOMAIN`, which the pod's ingress hosts are under. */
  publicDomain: string;
  loadAgent: (id: string) => Promise<ViewerAgent | undefined>;
  fetch: Fetch;
  feedback?: FeedbackDependencies;
  reports?: ReportDependencies;
  now?: () => Date;
}

/** Nothing the viewer itself answers is worth a cache keeping: each depends on who is asking. */
const NO_STORE = { "cache-control": "no-store" };

function text(status: number, body: string): Response {
  return new Response(`${body}\n`, { status, headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } });
}

function seeOther(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { ...NO_STORE, location, ...extra } });
}

export function cookieValue(header: string | null, name: string): string | undefined {
  for (const pair of (header ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at !== -1 && pair.slice(0, at).trim() === name) {
      return pair.slice(at + 1).trim();
    }
  }
  return undefined;
}

function viewerCookie(name: string, value: string, prefix: string, maxAge = VIEWER_COOKIE_MAX_AGE): string {
  return `${name}=${value}; Path=${prefix}/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

/**
 * The hub's framing headers, which every viewer answer carries but a feedback link's: nothing may frame an agent's
 * web server. They replace whatever the pod sent, since the pod's own choice is not the viewer's.
 */
export function denyFraming(response: Response): Response {
  response.headers.set("x-frame-options", "DENY");
  response.headers.set("content-security-policy", "frame-ancestors 'none'");
  return response;
}

/**
 * A feedback answer, which the hub's review page frames: no `X-Frame-Options`, and `frame-ancestors` the hub alone.
 * A forwarded page has had its own policy rewritten to say so already; the viewer's own answers get just that.
 */
function framedByHub(response: Response, hubOrigin: string): Response {
  response.headers.delete("x-frame-options");
  if (!response.headers.has("content-security-policy")) {
    response.headers.set("content-security-policy", `frame-ancestors ${hubOrigin}`);
  }
  return response;
}

/** Whether the agent still serves `port` to `oid`: they own it, it is not being deleted, and the pod reports the port. */
export function stillServed(agent: ViewerAgent | undefined, oid: string, port: number): agent is ViewerAgent {
  return agent !== undefined && canOpenVirtualAgentPort(oid, agent) && agent.desired !== "deleted" && agent.exposedPorts.includes(port);
}

/** Whether the link is still open to `oid`: not revoked, its project not archived, and theirs to review or work on. */
export function stillLive(link: ViewerFeedbackLink | null | undefined, oid: string): link is ViewerFeedbackLink {
  return link !== null && link !== undefined && feedbackLinkAccess(oid, link, link.memberOids) !== "none";
}

/**
 * The hub's half of the hand-off: where to send a signed-in person who asked to open `port`, or `undefined` when it
 * is not theirs to open, which the hub answers as not found.
 */
export async function ticketUrl(
  viewerOid: string,
  agent: ViewerAgent | undefined,
  port: number,
  path: string | null,
  settings: ViewerSettings,
  now?: Date
): Promise<string | undefined> {
  if (!stillServed(agent, viewerOid, port)) {
    return undefined;
  }
  const ticket = await sealTicket({ oid: viewerOid, virtualAgentId: agent.id, port, path: landingPath(path) }, settings.secret, now);
  return `${settings.origin}${AUTH_PATH}?${new URLSearchParams({ [TICKET_PARAMETER]: ticket })}`;
}

/**
 * The review page's half of the hand-off: the `src` of the frame that shows the feedback link `token` to `identity`,
 * landing on `path` under the link's prefix, or `undefined` while the viewer is off. The caller has already found the
 * link and checked `feedbackLinkAccess`; the viewer checks both again on every request the frame makes.
 */
export async function feedbackTicketUrl(
  identity: { oid: string },
  token: string,
  path: string | null,
  settings: ViewerSettings | undefined = viewerSettings(),
  now?: Date
): Promise<string | undefined> {
  if (settings === undefined) {
    return undefined;
  }
  const ticket = await sealFeedbackTicket({ oid: identity.oid, token, path: landingPath(path) }, settings.secret, now);
  return `${settings.origin}${AUTH_PATH}?${new URLSearchParams({ [TICKET_PARAMETER]: ticket })}`;
}

function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return Buffer.from(bytes).toString("base64url");
}

/** Whether the browser is loading this into a frame, where a redirect to a hub page could never be shown. */
function framed(request: Request): boolean {
  const destination = request.headers.get("sec-fetch-dest");
  return destination === "iframe" || destination === "frame";
}

export async function serveViewer(request: Request, pathAndQuery: string, deps: ViewerDependencies): Promise<Response> {
  const target = parseViewerPath(pathAndQuery);
  if (target.kind === "report") {
    // A report answer carries its own policy, which framing it in nothing is part of.
    if (deps.reports === undefined) {
      return denyFraming(text(404, "Not found"));
    }
    const cookie = cookieValue(request.headers.get("cookie"), reportCookieName(target.runId));
    return await serveReport(request, target, cookie, deps.settings, deps.reports);
  }
  const { response, hubFramed } = await answer(request, pathAndQuery, deps);
  return hubFramed ? framedByHub(response, deps.settings.hubOrigin) : denyFraming(response);
}

async function answer(request: Request, pathAndQuery: string, deps: ViewerDependencies): Promise<{ response: Response; hubFramed: boolean }> {
  const { settings } = deps;
  const target = parseViewerPath(pathAndQuery);
  const deny = (response: Response) => ({ response, hubFramed: false });

  switch (target.kind) {
    case "none": {
      // A root-relative URL from a port's or a feedback link's page: sent back under that page's prefix, where its
      // own cookie and checks apply as to any other request. 307 keeps the method and body, so a form posted to
      // `/submit` arrives. Failing that, the prefix whose page was last served here, for a single-page app that has
      // left its prefix.
      const location =
        refererTarget(request.headers.get("referer"), settings.origin, pathAndQuery) ??
        lastPortTarget(cookieValue(request.headers.get("cookie"), LAST_PORT_COOKIE), pathAndQuery);
      if (location !== undefined) {
        return { response: new Response(null, { status: 307, headers: { ...NO_STORE, location } }), hubFramed: isFeedbackPath(location) };
      }
      return deny(text(404, "Not found"));
    }

    case "widget":
      return deny(await serveWidget(request, deps.feedback));

    case "report":
      return deny(text(404, "Not found"));

    case "bare-report":
      if (deps.reports === undefined) {
        return deny(text(404, "Not found"));
      }
      return deny(new Response(null, { status: 308, headers: { location: `${reportPrefix(target.runId)}/${target.search}` } }));

    case "bare-port":
      return deny(new Response(null, { status: 308, headers: { location: `${viewerPrefix(target.virtualAgentId, target.port)}/${target.search}` } }));

    case "bare-feedback":
      if (deps.feedback === undefined) {
        return deny(text(404, "Not found"));
      }
      return { response: new Response(null, { status: 308, headers: { location: `${feedbackPrefix(target.token)}/${target.search}` } }), hubFramed: true };

    case "auth": {
      const ticket = await openTicket(target.ticket, settings.secret);
      if (ticket !== undefined) {
        const prefix = viewerPrefix(ticket.virtualAgentId, ticket.port);
        const cookie = await sealViewerCookie(ticket, settings.secret, deps.now?.());
        return deny(
          seeOther(`${prefix}${landingPath(ticket.path)}`, {
            "set-cookie": viewerCookie(viewerCookieName(ticket.virtualAgentId, ticket.port), cookie, prefix)
          })
        );
      }
      const reportTicket = deps.reports === undefined ? undefined : await openReportTicket(target.ticket, settings.secret);
      if (reportTicket !== undefined) {
        const prefix = reportPrefix(reportTicket.runId);
        const cookie = await sealReportCookie(reportTicket, settings.secret, deps.now?.());
        return deny(
          seeOther(`${prefix}${landingPath(reportTicket.path)}`, { "set-cookie": viewerCookie(reportCookieName(reportTicket.runId), cookie, prefix) })
        );
      }
      if (deps.feedback === undefined) {
        return deny(text(400, "This link has expired. Open the web server again from Web servers in your CFT Workspace settings."));
      }
      const feedbackTicket = await openFeedbackTicket(target.ticket, settings.secret);
      if (feedbackTicket === undefined) {
        // Framed by the hub, since a review page's frame starts here and a refusal the browser will not show helps nobody.
        return { response: text(400, "This link has expired. Reload the page you opened it from."), hubFramed: true };
      }
      const prefix = feedbackPrefix(feedbackTicket.token);
      const cookie = await sealFeedbackCookie(feedbackTicket, settings.secret, deps.now?.());
      return {
        response: seeOther(`${prefix}${landingPath(feedbackTicket.path)}`, {
          "set-cookie": viewerCookie(feedbackCookieName(feedbackTicket.token), cookie, prefix)
        }),
        hubFramed: true
      };
    }

    case "port": {
      const { virtualAgentId, port, rest, search } = target;
      const grant = await openViewerCookie(cookieValue(request.headers.get("cookie"), viewerCookieName(virtualAgentId, port)), settings.secret);
      if (grant === undefined || grant.virtualAgentId !== virtualAgentId || grant.port !== port) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return deny(text(401, "Open this web server from Web servers in your CFT Workspace settings first."));
        }
        return deny(seeOther(`${settings.hubOrigin}${ticketPath(virtualAgentId, port, `${rest}${search}`)}`));
      }
      const agent = await deps.loadAgent(virtualAgentId);
      if (!stillServed(agent, grant.oid, port)) {
        return deny(text(404, `Nothing is being served on port ${port} of this agent.`));
      }
      if (declaresTooLongBody(request.headers)) {
        return deny(
          text(
            413,
            `The viewer cannot carry a request body larger than ${PROXY_BODY_LIMIT_BYTES / (1024 * 1024)} MiB. Reach the web server over the VPN to send this.`
          )
        );
      }
      try {
        const response = await forward(
          request,
          {
            upstreamOrigin: publicUrl(agent.statefulsetName, port, deps.publicDomain),
            rest,
            search,
            prefix: viewerPrefix(virtualAgentId, port),
            viewerHost: settings.host,
            viewerOrigin: settings.origin
          },
          deps.fetch
        );
        if (response.ok && isRewritableHtml(response.headers)) {
          response.headers.append("set-cookie", lastPortCookie(virtualAgentId, port, VIEWER_COOKIE_MAX_AGE));
        }
        return deny(response);
      } catch (error) {
        if (error instanceof UpstreamUnreachable) {
          return deny(text(502, `The web server on port ${port} did not answer.`));
        }
        throw error;
      }
    }

    case "feedback": {
      const response = deps.feedback === undefined ? text(404, "Not found") : await serveFeedback(request, target, deps, deps.feedback);
      return { response, hubFramed: deps.feedback !== undefined };
    }
  }
}

async function serveWidget(request: Request, feedback: FeedbackDependencies | undefined): Promise<Response> {
  const widget = feedback === undefined ? undefined : await feedback.readWidget();
  if (widget === undefined) {
    return text(404, "Not found");
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { ...NO_STORE, allow: "GET, HEAD" } });
  }
  const headers = {
    "content-type": "text/javascript; charset=utf-8",
    // Revalidated every time, so a new bundle reaches every open review at its next page load.
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    etag: widget.etag
  };
  if (request.headers.get("if-none-match") === widget.etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : widget.body, { headers });
}

type SignInRoute = ForwardRoute & { host: string };

function signInRoutesOf(token: string, origins: readonly string[]): SignInRoute[] {
  return origins.map((origin) => {
    const host = new URL(origin).host;
    return { origin, host, prefix: signInPrefix(token, host) };
  });
}

/**
 * The sign-in service a prototype's redirect sends the browser to, when it is not one of `FEEDBACK_SIGN_IN_ORIGINS`:
 * an OAuth request, with a `client_id` or `response_type` and a `redirect_uri` back to the prototype (matched by
 * hostname as the redirect back is), on a host that is not the prototype's, the hub's or the viewer's. Its path is not
 * checked: the prototype already chooses where its redirects go, and sign-in pages differ (`/o/authorize`, IDAM web's
 * `/login`). Its origin must pass the same checks as a link's.
 */
export function detectedSignInOrigin(
  location: string,
  prototypeOrigin: string,
  settings: Pick<ViewerSettings, "host" | "hubOrigin">,
  env?: Environment
): string | undefined {
  if (!URL.canParse(location)) {
    return undefined;
  }
  const url = new URL(location);
  const prototypeHost = new URL(prototypeOrigin).hostname;
  const redirectUri = url.searchParams.get("redirect_uri");
  if (
    [prototypeHost, settings.host, new URL(settings.hubOrigin).hostname].includes(url.hostname) ||
    redirectUri === null ||
    !URL.canParse(redirectUri) ||
    new URL(redirectUri).hostname !== prototypeHost ||
    !(url.searchParams.has("client_id") || url.searchParams.has("response_type"))
  ) {
    return undefined;
  }
  const checked = checkTargetUrl(url.origin, env);
  return checked.ok ? checked.origin : undefined;
}

/** The sign-in service at `host`, when the request carries this link's grant for it. */
async function grantedSignInRoute(request: Request, token: string, host: string, secret: string): Promise<SignInRoute | undefined> {
  const grant = await openSignInGrant(cookieValue(request.headers.get("cookie"), SIGN_IN_GRANT_COOKIE), secret);
  if (grant === undefined || grant.token !== token || !URL.canParse(grant.origin) || new URL(grant.origin).host !== host) {
    return undefined;
  }
  return { origin: grant.origin, host, prefix: signInPrefix(token, host) };
}

/** A redirect to a detected sign-in service, moved under its prefix with the grant that lets it be served there. */
async function grantSignIn(response: Response, token: string, prototypeOrigin: string, deps: ViewerDependencies, env?: Environment): Promise<void> {
  const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
  const origin = location === null ? undefined : detectedSignInOrigin(location, prototypeOrigin, deps.settings, env);
  if (location === null || origin === undefined) {
    return;
  }
  const url = new URL(location);
  const prefix = signInPrefix(token, new URL(origin).host);
  const grant = await sealSignInGrant({ token, origin }, deps.settings.secret, deps.now?.());
  response.headers.set("location", `${prefix}${url.pathname}${url.search}${url.hash}`);
  response.headers.append("set-cookie", viewerCookie(SIGN_IN_GRANT_COOKIE, grant, prefix, SIGN_IN_GRANT_MAX_AGE));
}

async function serveFeedback(
  request: Request,
  target: { token: string; rest: string; search: string },
  deps: ViewerDependencies,
  feedback: FeedbackDependencies
): Promise<Response> {
  const { settings } = deps;
  const { token, rest, search } = target;
  const grant = await openFeedbackCookie(cookieValue(request.headers.get("cookie"), feedbackCookieName(token)), settings.secret);
  if (grant === undefined || grant.token !== token) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return text(401, "Open this prototype from its feedback link first.");
    }
    if (framed(request)) {
      return text(401, "Your review has timed out. Reload the page to carry on.");
    }
    return seeOther(`${settings.hubOrigin}${reviewPath(token, `${rest}${search}`)}`);
  }
  const link = await feedback.findLink(token);
  if (!stillLive(link, grant.oid)) {
    return text(404, "This feedback link is no longer open.");
  }
  const linkSignIn = effectiveSignInOrigins(link.project.signInOrigins ?? [], feedback.signInOrigins ?? []);
  const runId = scenarioRunOf(rest);
  if (runId !== undefined) {
    return await serveScenarioHandoff(request, { token, runId, oid: grant.oid, origin: link.origin, signInOrigins: linkSignIn }, deps, feedback);
  }
  const signIn = signInPathOf(rest);
  const clearRunId = signIn === undefined ? undefined : scenarioClearOf(signIn.rest);
  if (signIn !== undefined && clearRunId !== undefined && signInHostsOf(linkSignIn).includes(signIn.host)) {
    return await serveScenarioHandoff(
      request,
      { token, runId: clearRunId, oid: grant.oid, origin: link.origin, host: signIn.host, signInOrigins: linkSignIn },
      deps,
      feedback
    );
  }
  if (declaresTooLongBody(request.headers)) {
    return text(413, `The viewer cannot carry a request body larger than ${PROXY_BODY_LIMIT_BYTES / (1024 * 1024)} MiB.`);
  }
  const prefix = feedbackPrefix(token);
  const signInRoutes = signInRoutesOf(token, linkSignIn);
  const signInRoute =
    signIn === undefined
      ? undefined
      : (signInRoutes.find((route) => route.host === signIn.host) ?? (await grantedSignInRoute(request, token, signIn.host, settings.secret)));
  if (signIn !== undefined && signInRoute !== undefined) {
    return await serveSignIn(
      request,
      { ...signIn, search, route: signInRoute },
      { prototype: { origin: link.origin, prefix, byHostname: true }, signInRoutes },
      deps,
      feedback
    );
  }
  const checked = checkTargetUrl(link.origin, feedback.env);
  if (!checked.ok || (await feedback.publicAddresses(checked.hostname)).length === 0) {
    return text(502, "The prototype's address is not one the hub may reach.");
  }
  const nonce = (feedback.nonce ?? newNonce)();
  try {
    const response = await forward(
      request,
      {
        upstreamOrigin: checked.origin,
        rest,
        search,
        prefix,
        viewerHost: settings.host,
        viewerOrigin: settings.origin,
        frameAncestors: settings.hubOrigin,
        scriptNonce: nonce,
        feedback: true,
        routes: signInRoutes,
        inject: widgetSnippet({
          hubOrigin: settings.hubOrigin,
          prefix,
          upstreamOrigin: checked.origin,
          maskInputs: link.project.maskInputs,
          prototypeVersion: link.prototypeVersion,
          nonce
        })
      },
      feedback.fetch
    );
    await grantSignIn(response, token, checked.origin, deps, feedback.env);
    if (response.ok && isRewritableHtml(response.headers)) {
      response.headers.append("set-cookie", lastFeedbackCookie(token, VIEWER_COOKIE_MAX_AGE));
    }
    return response;
  } catch (error) {
    if (error instanceof UpstreamUnreachable) {
      return text(502, "The prototype did not answer.");
    }
    throw error;
  }
}

/** The sign-in services the hub serves under every link, each once, in the order configured. */
function signInHostsOf(origins: readonly string[]): string[] {
  return [...new Set(origins.filter((origin) => URL.canParse(origin)).map((origin) => new URL(origin).host))];
}

/**
 * Where a reviewer's browser is handed the cookies of a scenario run they started. A browser sends a cookie only to a
 * path inside the one it was set for, so the hand-off is a chain of redirects: the prototype's cookies are replaced at
 * `/f/<token>/_scenario/<run>`, then each sign-in service's at that service's own `_scenario-clear/<run>`, in the order
 * configured, and the last hop sends the browser to where the scenario starts. Every hop is for the person the link's
 * cookie names and a run of theirs on this link, and the next hop is worked out here from the configured services,
 * never from the request. The run is read at every hop but the last, which takes it: a second hand-off, or anyone
 * else's, is 410, and a chain left unfinished can be started again until the run expires.
 *
 * Every service is visited, not only those the run has cookies for: the cookies an earlier scenario left under a
 * service's prefix are sent only to that prefix, and the hub cannot tell which services earlier runs used, so skipping
 * one would leave its session in the browser. A hop for a service the run has no cookies for only expires; cookies are
 * set only for the services in `run.signInCookies` (see `signInHandoffCookies`).
 */
async function serveScenarioHandoff(
  request: Request,
  target: { token: string; runId: string; oid: string; origin: string; signInOrigins: readonly string[]; host?: string },
  deps: ViewerDependencies,
  feedback: FeedbackDependencies
): Promise<Response> {
  if (request.method !== "GET") {
    return new Response(null, { status: 405, headers: { ...NO_STORE, allow: "GET" } });
  }
  const { token, runId, oid, host, signInOrigins } = target;
  const hosts = signInHostsOf(signInOrigins);
  const next = hosts[host === undefined ? 0 : hosts.indexOf(host) + 1];
  const run = await (next === undefined ? feedback.consumeScenarioRun : feedback.readScenarioRun)({ token, runId, oid });
  if (run === undefined) {
    return text(410, "This scenario has already been opened or has expired. Start it again from the review page.");
  }
  const now = deps.now?.() ?? new Date();
  const requestCookie = request.headers.get("cookie");
  const cookies =
    host === undefined
      ? prototypeHandoffCookies({ token, requestCookie, target: { hostname: new URL(target.origin).hostname }, cookies: run.cookies, now })
      : signInHandoffCookies({ token, host, requestCookie, signInOrigins, signInCookies: run.signInCookies, now });
  const location = next === undefined ? `${feedbackPrefix(token)}${landingPath(run.startPath)}` : scenarioClearPath(token, next, runId);
  const headers = new Headers({ ...NO_STORE, location });
  for (const cookie of cookies) {
    headers.append("set-cookie", cookie);
  }
  return new Response(null, { status: 302, headers });
}

/**
 * A page of one of the link's sign-in services, under `/f/<token>/_sign-in/<host>/`, which the prototype's redirect
 * to it was moved under. A sign-in page refuses to be framed and sends the browser back to the prototype's own
 * origin; served here, the hub may frame it and its redirect back to the prototype lands under the link's prefix,
 * where the prototype's session cookie is. Its pages get no widget, so nothing typed on them is ever recorded.
 */
async function serveSignIn(
  request: Request,
  target: { rest: string; search: string; route: ForwardRoute },
  others: { prototype: ForwardRoute; signInRoutes: readonly ForwardRoute[] },
  deps: ViewerDependencies,
  feedback: FeedbackDependencies
): Promise<Response> {
  const checked = checkTargetUrl(target.route.origin, feedback.env);
  if (!checked.ok || (await feedback.publicAddresses(checked.hostname)).length === 0) {
    return text(502, "The sign-in service's address is not one the hub may reach.");
  }
  try {
    return await forward(
      request,
      {
        upstreamOrigin: checked.origin,
        rest: target.rest,
        search: target.search,
        prefix: target.route.prefix,
        viewerHost: deps.settings.host,
        viewerOrigin: deps.settings.origin,
        frameAncestors: deps.settings.hubOrigin,
        feedback: true,
        signIn: true,
        routes: [others.prototype, ...others.signInRoutes.filter((route) => route.origin !== target.route.origin)]
      },
      feedback.fetch
    );
  } catch (error) {
    if (error instanceof UpstreamUnreachable) {
      return text(502, "The sign-in service did not answer.");
    }
    throw error;
  }
}
