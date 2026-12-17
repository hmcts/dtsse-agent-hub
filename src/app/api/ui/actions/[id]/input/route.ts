import type { NextRequest } from "next/server";
import { errorResponse, json } from "@/agent-api/http";
import { actionInput } from "@/web/data";
import { uiRefusals, uiViewer } from "../../../request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The input of one action in the action log, read as its row is opened: the list carries none, since inputs are most
 * of its weight. An action the viewer may not read is not found, as one that does not exist is: `actionInput` applies
 * `canViewActionsOf`.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const viewer = await uiViewer(request);
  if (viewer instanceof Response) {
    return viewer;
  }
  return await uiRefusals("action input read", async () => {
    const { id } = await context.params;
    const action = await actionInput(viewer, id);
    return action === undefined ? errorResponse(404, "that action is not there") : json(action);
  });
}
