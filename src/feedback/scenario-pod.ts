import { HttpError } from "../agent-api/http.ts";
import { feedbackEnabled } from "./settings.ts";

/** A pod's scenario routes answer 404, as every feedback route does, while feedback is off. */
export function requireFeedbackOn(env: NodeJS.ProcessEnv = process.env): void {
  if (!feedbackEnabled(env)) {
    throw new HttpError(404, "not found");
  }
}
