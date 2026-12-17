import { describe, expect, it } from "vitest";
import { parseViewerPath, reportCookieName, reportPrefix } from "./paths.ts";
import { REPORT_POLICY, type ReportDependencies, reportFile, reportTicketUrl } from "./report.ts";
import { serveViewer, type ViewerDependencies } from "./serve.ts";
import type { ViewerSettings } from "./settings.ts";
import { openReportTicket, sealReportCookie, sealReportTicket } from "./tickets.ts";

const RUN = "8b9c1d1e-0000-4000-8000-000000000001";
const OTHER_RUN = "8b9c1d1e-0000-4000-8000-000000000002";
const VERIFICATION = "7a8b9c0d-0000-4000-8000-000000000009";
const ALICE = "alice-oid";

const SETTINGS: ViewerSettings = {
  host: "agent-hub-viewer.example",
  origin: "https://agent-hub-viewer.example",
  hubOrigin: "https://agent-hub.example",
  secret: "a-test-session-secret-long-enough-to-be-plausible"
};

/** Storage holding `files` under the run's folder, read through addresses the fake signs. */
function reports(files: Record<string, string>, readers: readonly string[] = [ALICE]) {
  const fetched: string[] = [];
  const dependencies: ReportDependencies = {
    findReport: async (oid, runId) => (readers.includes(oid) && runId === RUN ? { verificationId: VERIFICATION } : undefined),
    readUrl: async (blobPath) => `https://blob.example/${blobPath}?sig=x`,
    fetch: async (input) => {
      const url = String(input);
      fetched.push(url);
      const name = new URL(url).pathname.slice(`/verifications/${VERIFICATION}/runs/${RUN}/`.length);
      const body = files[name];
      if (body === "BROKEN") {
        return new Response(null, { status: 500 });
      }
      return body === undefined ? new Response(null, { status: 404 }) : new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
  };
  return { dependencies, fetched };
}

function deps(reportDeps: ReportDependencies | undefined): ViewerDependencies {
  return { settings: SETTINGS, publicDomain: "preview.example", loadAgent: async () => undefined, fetch: fetch, reports: reportDeps };
}

async function asAlice(path: string, reportDeps: ReportDependencies | undefined, init: RequestInit = {}, oid = ALICE, runId = RUN): Promise<Response> {
  const cookie = await sealReportCookie({ oid, runId }, SETTINGS.secret);
  const request = new Request(`${SETTINGS.origin}${path}`, { ...init, headers: { cookie: `${reportCookieName(RUN)}=${cookie}` } });
  return await serveViewer(request, path, deps(reportDeps));
}

describe("report paths", () => {
  it("should read a report's prefix, and nothing else under its segment", () => {
    expect(parseViewerPath(`/vr/${RUN}/pages/home.html?x=1`)).toEqual({ kind: "report", runId: RUN, rest: "/pages/home.html", search: "?x=1" });
    expect(parseViewerPath(`/vr/${RUN}`)).toEqual({ kind: "bare-report", runId: RUN, search: "" });
    expect(parseViewerPath(`/vr/${RUN.toUpperCase()}/`)).toEqual({ kind: "none" });
    expect(parseViewerPath("/vr/not-a-run/")).toEqual({ kind: "none" });
    expect(reportPrefix(RUN)).toBe(`/vr/${RUN}`);
  });

  it("should name the file in the run's report folder, a folder being its index, and refuse a way out of it", () => {
    expect(reportFile("/")).toBe("report/index.html");
    expect(reportFile("/pages/")).toBe("report/pages/index.html");
    expect(reportFile("/assets/logo%402x.png")).toBe("report/assets/logo@2x.png");
    expect(reportFile("/assets/report%20one.css")).toBeUndefined();
    expect(reportFile("/../capture/pages/index.jsonl")).toBeUndefined();
    expect(reportFile("/%2e%2e/capture/a.png")).toBeUndefined();
    expect(reportFile("/%E0%A4%A")).toBeUndefined();
  });
});

describe("report tickets", () => {
  it("should hand the hub's ticket to the viewer's sign-in, and open as nothing but a report ticket", async () => {
    // Act
    const url = new URL(await reportTicketUrl(ALICE, RUN, "/pages/home.html", SETTINGS));

    // Assert
    expect(`${url.origin}${url.pathname}`).toBe("https://agent-hub-viewer.example/_auth");
    expect(await openReportTicket(url.searchParams.get("ticket"), SETTINGS.secret)).toEqual({ oid: ALICE, runId: RUN, path: "/pages/home.html" });
    expect(await openReportTicket(await sealReportCookie({ oid: ALICE, runId: RUN }, SETTINGS.secret), SETTINGS.secret)).toBeUndefined();
  });

  it("should exchange a ticket for a cookie scoped to the report, and land where it said", async () => {
    // Arrange
    const ticket = await sealReportTicket({ oid: ALICE, runId: RUN, path: "/pages/home.html" }, SETTINGS.secret);
    const path = `/_auth?ticket=${encodeURIComponent(ticket)}`;

    // Act
    const response = await serveViewer(new Request(`${SETTINGS.origin}${path}`), path, deps(reports({}).dependencies));

    // Assert
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`/vr/${RUN}/pages/home.html`);
    expect(response.headers.get("set-cookie")).toMatch(
      new RegExp(`^${reportCookieName(RUN)}=[^;]+; Path=/vr/${RUN}/; Max-Age=28800; HttpOnly; Secure; SameSite=Lax$`)
    );
  });
});

describe("serving a report", () => {
  it("should serve the run's file with the report's own policy and no caching", async () => {
    // Arrange
    const { dependencies, fetched } = reports({ "report/index.html": "<h1>Check</h1>" });

    // Act
    const response = await asAlice(`/vr/${RUN}/`, dependencies);

    // Assert
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<h1>Check</h1>");
    expect(fetched).toEqual([`https://blob.example/verifications/${VERIFICATION}/runs/${RUN}/report/index.html?sig=x`]);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": REPORT_POLICY,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY"
    });
  });

  it("should answer a HEAD with no body", async () => {
    const response = await asAlice(`/vr/${RUN}/`, reports({ "report/index.html": "<h1>Check</h1>" }).dependencies, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });

  it("should send a browser with no cookie for the report to the hub for a ticket, keeping where it was going", async () => {
    // Arrange
    const path = `/vr/${RUN}/pages/home.html?tab=2`;

    // Act
    const response = await serveViewer(new Request(`${SETTINGS.origin}${path}`), path, deps(reports({}).dependencies));
    const posted = await serveViewer(new Request(`${SETTINGS.origin}${path}`, { method: "POST" }), path, deps(reports({}).dependencies));

    // Assert
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `https://agent-hub.example/assistant/visual-regression/report/${RUN}?${new URLSearchParams({ path: "/pages/home.html?tab=2" })}`
    );
    expect(posted.status).toBe(401);
  });

  it("should not take one report's cookie for another's", async () => {
    const response = await asAlice(`/vr/${RUN}/`, reports({ "report/index.html": "x" }).dependencies, {}, ALICE, OTHER_RUN);

    expect(response.status).toBe(303);
  });

  it("should refuse someone no longer on the team, and anything but reading", async () => {
    // Arrange
    const { dependencies } = reports({ "report/index.html": "x" }, []);

    // Act
    const gone = await asAlice(`/vr/${RUN}/`, dependencies);
    const posted = await asAlice(`/vr/${RUN}/`, reports({}).dependencies, { method: "POST" });

    // Assert
    expect(gone.status).toBe(404);
    expect(posted.status).toBe(405);
  });

  it("should answer not found for a file that is not there or not in the report, and 502 when storage fails", async () => {
    // Arrange
    const { dependencies, fetched } = reports({ "report/broken.html": "BROKEN" });

    // Act
    const missing = await asAlice(`/vr/${RUN}/missing.html`, dependencies);
    const outside = await asAlice(`/vr/${RUN}/%2e%2e/capture/pages/index.jsonl`, dependencies);
    const broken = await asAlice(`/vr/${RUN}/broken.html`, dependencies);

    // Assert
    expect([missing.status, outside.status, broken.status]).toEqual([404, 404, 502]);
    expect(fetched.some((url) => url.includes("/capture/"))).toBe(false);
  });

  it("should serve no report, and bounce no bare report path, while reports are off", async () => {
    // Act
    const served = await asAlice(`/vr/${RUN}/`, undefined);
    const bare = await serveViewer(new Request(`${SETTINGS.origin}/vr/${RUN}`), `/vr/${RUN}`, deps(undefined));
    const bounced = await serveViewer(new Request(`${SETTINGS.origin}/vr/${RUN}`), `/vr/${RUN}?a=1`, deps(reports({}).dependencies));

    // Assert
    expect([served.status, bare.status]).toEqual([404, 404]);
    expect(bounced.status).toBe(308);
    expect(bounced.headers.get("location")).toBe(`/vr/${RUN}/?a=1`);
  });
});
