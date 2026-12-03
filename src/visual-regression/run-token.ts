import { randomBytes, timingSafeEqual } from "node:crypto";
import { hashLaunchToken, type MintedToken } from "../virtual-agents/launch-token.ts";

/**
 * The bearer a visual regression run's runner reports to the hub with. Minted when the orchestrator claims the run,
 * handed to the orchestrator once for the run's Job, and kept only as its SHA-256, which is cleared when the run ends.
 * It is a launch token in all but its prefix, so the two are never mistaken for each other.
 */

export const RUN_TOKEN_PREFIX = "ahr_";

const TOKEN_BYTES = 32;

const RUN_TOKEN = /^ahr_[A-Za-z0-9_-]{43}$/;

export function mintRunToken(random: (size: number) => Buffer = randomBytes): MintedToken {
  const token = `${RUN_TOKEN_PREFIX}${random(TOKEN_BYTES).toString("base64url")}`;
  return { token, hash: hashLaunchToken(token) };
}

/** Whether `token` is the one `stored` is the hash of, compared in constant time. */
export function runTokenMatches(token: string, stored: Uint8Array | null): boolean {
  if (stored === null || stored.length !== 32 || !RUN_TOKEN.test(token)) {
    return false;
  }
  return timingSafeEqual(hashLaunchToken(token), stored);
}

/** The bearer token of an `Authorization` header, or null when there is none. */
export function bearerToken(headers: Headers): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization")?.trim() ?? "");
  return match?.[1] ?? null;
}
