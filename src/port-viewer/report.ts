import { isRunFile, runBlobPath } from "../visual-regression/blob.ts";
import type { Fetch } from "./forward.ts";
import { AUTH_PATH, landingPath, reportTicketPath } from "./paths.ts";
import type { ViewerSettings } from "./settings.ts";
import { openReportCookie, sealReportTicket } from "./tickets.ts";

/**
 * A visual regression run's report, served from the hub's Blob Storage on the viewer's host. The report is the
 * engine's HTML, with inline scripts, so it is kept off the hub's origin: it cannot read the hub's session, and the
 * hub's pages link to it rather than frame it. Every request is checked against the run and its team again.
 */

/** Present only while virtual agents are on and the hub has storage; without it every report path is not found. */
export interface ReportDependencies {
  /** The run's verification when `oid` is on its team and the run has a report, else `undefined`. */
  findReport: (oid: string, runId: string) => Promise<{ verificationId: string } | undefined>;
  /** A short-lived read address for one blob. */
  readUrl: (blobPath: string) => Promise<string>;
  fetch: Fetch;
}

const NO_STORE = { "cache-control": "no-store" };

/**
 * What a report page may do: run its own scripts and styles and load its own files, and nothing that leaves the
 * report's host or posts anywhere.
 */
export const REPORT_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join("; ");

function text(status: number, body: string): Response {
  return new Response(`${body}\n`, { status, headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } });
}

/**
 * The hub's half of the hand-off: where to send a signed-in member of the run's team to read its report, landing on
 * `path` under its prefix. The caller has already checked they may read it.
 */
export async function reportTicketUrl(oid: string, runId: string, path: string | null, settings: ViewerSettings, now?: Date): Promise<string> {
  const ticket = await sealReportTicket({ oid, runId, path: landingPath(path) }, settings.secret, now);
  return `${settings.origin}${AUTH_PATH}?${new URLSearchParams({ ticket })}`;
}

/** The file in the run's folder a path under the report's prefix names: a folder is its `index.html`. */
export function reportFile(rest: string): string | undefined {
  let decoded: string;
  try {
    decoded = rest
      .split("/")
      .map((part) => decodeURIComponent(part))
      .join("/");
  } catch {
    return undefined;
  }
  const file = decoded.endsWith("/") ? `${decoded}index.html` : decoded;
  const relative = `report${file}`;
  return isRunFile(relative) ? relative : undefined;
}

/** A request under a report's prefix, given the value of that report's cookie if the browser sent it. */
export async function serveReport(
  request: Request,
  target: { runId: string; rest: string; search: string },
  cookie: string | undefined,
  settings: ViewerSettings,
  reports: ReportDependencies
): Promise<Response> {
  const { runId, rest, search } = target;
  const grant = await openReportCookie(cookie, settings.secret);
  if (grant?.runId !== runId) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return text(401, "Open this report from its run in the visual regression tool first.");
    }
    const ticket = reportTicketPath(runId, rest + search);
    return new Response(null, { status: 303, headers: { ...NO_STORE, location: `${settings.hubOrigin}${ticket}` } });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("A report is only read.\n", { status: 405, headers: { ...NO_STORE, allow: "GET, HEAD" } });
  }
  const report = await reports.findReport(grant.oid, runId);
  if (report === undefined) {
    return text(404, "This report is not there, or is not yours to read.");
  }
  const file = reportFile(rest);
  if (file === undefined) {
    return text(404, "Not found");
  }
  const upstream = await reports.fetch(await reports.readUrl(runBlobPath(report.verificationId, runId, file)), { method: request.method });
  if (upstream.status === 404) {
    return text(404, "Not found");
  }
  if (!upstream.ok) {
    return text(502, "The report's storage did not answer.");
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: 200,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
      "cache-control": "private, no-store",
      "content-security-policy": REPORT_POLICY,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer"
    }
  });
}
