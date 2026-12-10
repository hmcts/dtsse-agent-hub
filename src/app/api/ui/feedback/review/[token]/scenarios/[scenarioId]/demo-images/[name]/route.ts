import type { NextRequest } from "next/server";
import { errorResponse } from "@/agent-api/http";
import { feedbackBlobs } from "@/feedback/blob";
import { feedbackRoute } from "@/feedback/review-api";
import { reviewerDemoImagePath } from "@/feedback/scenario-store";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How long the address the picture is sent on to may be used, which is longer than the browser keeps the redirect. */
const DEMO_IMAGE_READ_TTL_MS = 15 * 60_000;
/** How long the browser may keep the redirect, so scrolling a script up and down does not ask the hub again. */
const REDIRECT_MAX_AGE_SECONDS = 5 * 60;

/**
 * One picture of a scenario's demo script, for someone who may read the scenario through the link: a redirect to a
 * short-lived read-only address for the blob, as recordings are read, which serves it with the type it was written
 * with. Private to the browser, since it is one person's read of one link. A picture the demo names that was never
 * uploaded is a 404, which the script shows as a missing picture.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ token: string; scenarioId: string; name: string }> }): Promise<Response> {
  return await feedbackRoute(request, "read feedback demo picture", async (viewer) => {
    const { token, scenarioId, name } = await context.params;
    const path = await reviewerDemoImagePath(prisma, viewer.oid, token, scenarioId, name);
    const blobs = feedbackBlobs();
    if (blobs === undefined || (await blobs.statOf(path)) === undefined) {
      return errorResponse(404, "that picture has not been uploaded");
    }
    return new Response(null, {
      status: 302,
      headers: { location: await blobs.readUrl(path, DEMO_IMAGE_READ_TTL_MS), "cache-control": `private, max-age=${REDIRECT_MAX_AGE_SECONDS}` }
    });
  });
}
