import { HttpError } from "../agent-api/http.ts";
import { feedbackEnabled } from "./settings.ts";

/** A pod's scenario routes answer 404, as every feedback route does, while feedback is off. */
export function requireFeedbackOn(env: NodeJS.ProcessEnv = process.env): void {
  if (!feedbackEnabled(env)) {
    throw new HttpError(404, "not found");
  }
}

/** The header a pod's client names its session's conversation in. */
export const CONVERSATION_HEADER = "x-agent-hub-conversation";

/** The conversation the pod's session says it is, or null when it names none. */
export function podConversationId(request: Request): string | null {
  const value = request.headers.get(CONVERSATION_HEADER)?.trim();
  return value ? value : null;
}
