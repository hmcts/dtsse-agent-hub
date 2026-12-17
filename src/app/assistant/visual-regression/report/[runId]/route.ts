import type { NextRequest } from "next/server";
import { errorResponse } from "@/agent-api/http";
import { reportTicketUrl } from "@/port-viewer/report";
import { viewerSettings } from "@/port-viewer/settings";
import { prisma } from "@/store/prisma";
import { currentViewer } from "@/viewer/current";
import { virtualAgentsEnabled } from "@/virtual-agents/settings";
import { readableReport } from "@/visual-regression/run-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Hands a signed-in member of a run's team a ticket to read its report on the viewer's host, landing on `?path=`
 * under it. Anything that is not theirs to read is answered as not found.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ runId: string }> }): Promise<Response> {
  const settings = viewerSettings();
  const { runId } = await params;
  if (!virtualAgentsEnabled() || settings === undefined) {
    return errorResponse(404, "not found");
  }
  const viewer = await currentViewer();
  if (viewer === undefined) {
    return errorResponse(401, "sign in first");
  }
  if ((await readableReport(prisma, viewer.oid, runId.toLowerCase())) === undefined) {
    return errorResponse(404, "not found");
  }
  const url = await reportTicketUrl(viewer.oid, runId.toLowerCase(), request.nextUrl.searchParams.get("path"), settings);
  return new Response(null, { status: 303, headers: { location: url, "cache-control": "no-store" } });
}
