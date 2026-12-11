import { MAX_SEED_TOKEN } from "./limits.ts";

/**
 * The data a run seeds into pip or CaTH, by the run token ui-baseline names it with: courts, lists and accounts whose
 * names start with the token, so a run removes exactly its own by deleting everything under it. The hub records each
 * token before the runner writes anything under it and until a run says it is gone, so a run that ended without
 * removing its data leaves a token a later run removes. Pure, so the request schema and the store share it.
 */

export const SEED_SERVICES = ["pip", "cath"] as const;

export type SeedService = (typeof SEED_SERVICES)[number];

export interface Seed {
  service: SeedService;
  token: string;
}

/** ui-baseline's token shapes: `record-pip` names pip's seeds `uib` and six hex digits, `check` names CaTH's `uic` and more. */
const TOKEN_PATTERNS: Readonly<Record<SeedService, { pattern: RegExp; shape: string }>> = {
  pip: { pattern: /^uib[0-9a-f]{6}$/, shape: "uib and six lower-case hex digits" },
  cath: { pattern: /^uic[0-9a-z]+$/, shape: "uic and lower-case letters or digits" }
};

export function isSeedService(value: unknown): value is SeedService {
  return (SEED_SERVICES as readonly unknown[]).includes(value);
}

/** Why `token` cannot be a run token on `service`, or null when it can. */
export function seedTokenProblem(service: SeedService, token: string): string | null {
  if (token.length > MAX_SEED_TOKEN) {
    return `must be at most ${MAX_SEED_TOKEN} characters`;
  }
  const { pattern, shape } = TOKEN_PATTERNS[service];
  return pattern.test(token) ? null : `a ${service} run token is ${shape}`;
}
