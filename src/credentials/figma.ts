import { HttpError } from "../agent-api/http.ts";

const FIGMA_ME = "https://api.figma.com/v1/me";

const TIMEOUT_MS = 10_000;

/**
 * Asks Figma who a personal access token belongs to, so a token that is mistyped, revoked or expired is refused when
 * it is pasted rather than found out when a script first uses it. The email, or the handle, becomes the label.
 *
 * A token Figma refuses (401 or 403) is the person's to fix, so it is a 400. Figma being unreachable, slow or failing
 * says nothing about the token, so it is a 502 and the person pastes it again.
 */
export async function verifyFigmaToken(token: string): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(FIGMA_ME, { headers: { "X-Figma-Token": token }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    // fetch reports a DNS, TLS or egress failure only in its cause, which is what says why every save is failing.
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
    console.warn(`could not reach Figma to check a token: ${error instanceof Error ? error.message : String(error)}${cause}`);
    throw new HttpError(502, "could not reach Figma to check that token; try again");
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new HttpError(400, 'Figma refused that token: it may be mistyped, expired or revoked, or lack the "Current user" (current_user:read) scope');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(502, `Figma could not check that token (it answered ${response.status}); try again`);
  }
  const me = (await response.json().catch(() => null)) as { email?: unknown; handle?: unknown } | null;
  const label = [me?.email, me?.handle].find((v): v is string => typeof v === "string" && v.trim() !== "");
  return label?.trim() ?? null;
}
