/** The first segment of every feedback link's prefix, which no virtual agent id can be. */
export const FEEDBACK_SEGMENT = "f";

/**
 * Where a feedback link is served on the viewer's host. Its own module because the review shell, which runs in the
 * browser, needs the format and `paths.ts` imports server-only code.
 */
export function feedbackPrefix(token: string): string {
  return `/${FEEDBACK_SEGMENT}/${token}`;
}
