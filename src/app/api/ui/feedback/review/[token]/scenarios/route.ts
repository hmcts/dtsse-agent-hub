import type { NextRequest } from "next/server";
import { json } from "@/agent-api/http";
import { feedbackRoute, noStore } from "@/feedback/review-api";
import { listReviewerScenarios } from "@/feedback/reviewer-run-store";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The scenarios written for the link, in their groups: what the shell lists to work through, with no recipe and no secret. */
export async function GET(request: NextRequest, context: { params: Promise<{ token: string }> }): Promise<Response> {
  return await feedbackRoute(request, "list feedback scenarios", async (viewer) => {
    const { token } = await context.params;
    return noStore(json({ groups: await listReviewerScenarios(prisma, viewer.oid, token) }));
  });
}
