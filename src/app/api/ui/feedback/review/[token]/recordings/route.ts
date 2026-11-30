import type { NextRequest } from "next/server";
import { json, parse, readJson } from "@/agent-api/http";
import { startRecording } from "@/feedback/recording-store";
import { feedbackRoute, noStore } from "@/feedback/review-api";
import { startFeedbackRecordingBody } from "@/feedback/schemas";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Starts a recording by the viewer through the link, on the scenario they are working through if any, before the shell starts its microphone and the widget's rrweb. */
export async function POST(request: NextRequest, context: { params: Promise<{ token: string }> }): Promise<Response> {
  return await feedbackRoute(request, "start feedback recording", async (viewer) => {
    const { token } = await context.params;
    const { scenarioId } = parse(startFeedbackRecordingBody, await readJson(request));
    return noStore(json({ recording: await startRecording(prisma, viewer.oid, token, new Date(), scenarioId) }, 201));
  });
}
