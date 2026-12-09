import { HttpError, json } from "@/agent-api/http";
import { virtualRoute } from "@/agent-api/route";
import { readBytes } from "@/assistant/upload-body";
import { feedbackBlobs } from "@/feedback/blob";
import { MAX_DEMO_IMAGE_BYTES } from "@/feedback/limits";
import { demoImageType, sniffDemoImage } from "@/feedback/scenario-demo";
import { podScenarioOwner } from "@/feedback/scenario-generation-store";
import { podConversationId, requireFeedbackOn } from "@/feedback/scenario-pod";
import { demoImageTarget } from "@/feedback/scenario-store";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { virtualAgentId: string; projectId: string; scenarioId: string; name: string };

/** The bytes of the body, or a 413 that says what a demo picture may be. */
async function pictureBytes(request: Request): Promise<Uint8Array> {
  try {
    return await readBytes(request, MAX_DEMO_IMAGE_BYTES);
  } catch (error) {
    if (error instanceof HttpError && error.status === 413) {
      throw new HttpError(413, `a demo picture is at most ${MAX_DEMO_IMAGE_BYTES / (1024 * 1024)} MB`);
    }
    throw error;
  }
}

/**
 * Writes one picture for a scenario's demo script, replacing one of the same name, as the pod writing the project's
 * scenarios may: the same grant as the scenarios' PUT, and a scenario the project has. The bytes must be the PNG, JPEG
 * or WebP the name says, since the review page is served it with that type.
 */
export const PUT = virtualRoute<Params>(async ({ virtualAgent, request, params }) => {
  requireFeedbackOn();
  const ownerOid = await podScenarioOwner(prisma, virtualAgent, params.projectId, podConversationId(request));
  const path = await demoImageTarget(prisma, ownerOid, params.projectId, params.scenarioId, params.name);
  const type = demoImageType(params.name);
  const bytes = await pictureBytes(request);
  if (bytes.length === 0) {
    throw new HttpError(400, "the picture is empty");
  }
  if (type === undefined || sniffDemoImage(bytes) !== type) {
    throw new HttpError(400, `${params.name} is not the ${type ?? "picture"} its name says it is`);
  }
  const blobs = feedbackBlobs();
  if (blobs === undefined) {
    throw new HttpError(503, "this deployment has no storage for feedback pictures");
  }
  await blobs.putBlob(path, bytes, type);
  return json({ name: params.name, bytes: bytes.length }, 201);
});
