import { z } from "zod";
import { DEFAULT_PRODUCT } from "../assistant/products.ts";
import { MAX_BODY } from "../messages/limits.ts";
import { ukLongDate } from "../web/format.ts";
import { type Scope, scopeText } from "./verification.ts";

/**
 * Drafting a verification's set-up with the Assistant: the owner starts a conversation whose first message hands it the
 * verification, its two services, what it checks and the owner's notes, and asks it to write the set-up and save it with
 * the pod's CLI. The owner then reviews and edits what it saved. Pure, so the message a click sends is unit-tested;
 * `draftVisualRegressionSetup` sends it.
 */

/** Most characters of notes one drafting takes, leaving the rest of the first message to the instructions. */
export const MAX_DRAFT_NOTES = 8000;

export const draftSetupBody = z.strictObject({
  notes: z
    .string()
    .max(MAX_DRAFT_NOTES, `must be at most ${MAX_DRAFT_NOTES.toLocaleString("en-GB")} characters`)
    .default("")
    .transform((notes) => notes.trim())
});

export interface DraftRequestInput {
  verification: {
    id: string;
    name: string;
    referenceUrl: string;
    targetUrl: string;
    scope: Scope;
    scopeValue: string | null;
    signInOrigins: readonly string[];
  };
  /** The current set-up's version, or null before the first. */
  setupVersion: number | null;
  secretNames: readonly string[];
  /** Those of `secretNames` the hub reads from a Key Vault, which only a sign-in may use. */
  vaultSecretNames: readonly string[];
  notes: string;
  now: Date;
}

function list(items: readonly string[], none: string): string {
  return items.length === 0 ? none : items.map((item) => `- ${item}`).join("\n");
}

const RULES = [
  "How to write it:",
  "- Read the visual-regression-setup skill first. It has the set-up's format, every part of it, and a worked example.",
  "- A page pair is a page of the reference service and the page of the new service that replaces it. The two are different applications, so their paths, sign-ins and seeded data can differ: write each side as that service has it.",
  "- Where either service's code is in the workspace (look in `apps/` for the repos that match them, their routes and templates), read it for the real paths, query strings, field names and ids rather than guessing them. Use stable selectors: `#id`, `[name=…]` or a button's own text.",
  "- Cover what the verification checks. Give each page pair, journey and file a short, lower-case id, and say in its description what it is.",
  "- Never write a secret's value into the set-up: name it as `{{secret:<name>}}`. Never ask me for one in the chat; tell me which secrets the set-up needs that the verification does not hold yet.",
  "",
  "How to finish:",
  "- Write the set-up as one JSON file and save it with `scripts/agent-hub visual-regression setup put <verification id> <file>`. Each save replaces your draft, which no run uses until I review it on the Set-up tab and save it as the next version; a refusal lists what is wrong, one problem to a line, and saves nothing, so fix the file and save again. `scripts/agent-hub visual-regression setup get <verification id>` prints the verification, its current set-up and your draft.",
  "- End by telling me, in plain language, what the set-up covers, what you could not cover and why (a page needs data you cannot seed, a sign-in needs a secret the verification does not hold, the new service has no page for one of the reference's), and anything I should check before recording the first baseline."
].join("\n");

function body(input: DraftRequestInput): string {
  const { verification, setupVersion, secretNames, vaultSecretNames, notes } = input;
  const secrets = secretNames.map((name) => (vaultSecretNames.includes(name) ? `${name} (read from a Key Vault: use it in a sign-in only)` : name));
  const existing =
    setupVersion === null
      ? "It has no set-up yet."
      : `It already has a set-up, version ${setupVersion}: start from it with \`get\`, keep what is right and change what is not.`;
  return [
    `I'm setting up a visual regression check in the agent hub, "${verification.name}", whose verification id is ${verification.id}. It compares a new service with the service it replaces, page by page, journey by journey and file by file.`,
    "",
    "Please draft its set-up and save it with the agent-hub CLI. I'll review and edit it before the first run.",
    "",
    `The reference service, which is right: ${verification.referenceUrl}`,
    `The new service, which each check compares with it: ${verification.targetUrl}`,
    `What the verification checks: ${scopeText(verification.scope, verification.scopeValue)}.`,
    `Identity providers its sign-ins may pass through, besides the two services: ${verification.signInOrigins.length === 0 ? "none" : verification.signInOrigins.join(", ")}.`,
    existing,
    "",
    `Secrets the verification holds, for \`{{secret:<name>}}\` (names only; their values are not shown to anyone):\n${list(secrets, "(none)")}`,
    ...(notes === "" ? [] : ["", `My notes:\n\n<notes>\n${notes}\n</notes>`]),
    "",
    RULES
  ].join("\n");
}

/**
 * What `startConversation` is sent to draft a verification's set-up: the default product, since a verification is not
 * one of the Assistant's products, and a title naming the verification and the day. Refused with `error` when the
 * message would not fit.
 */
export function draftRequest(input: DraftRequestInput): { product: string; title: string; body: string } | { error: string } {
  const text = body(input);
  if (text.length > MAX_BODY) {
    return { error: "the notes and the verification's secrets are too long for one message; shorten the notes and try again" };
  }
  return { product: DEFAULT_PRODUCT, title: `Draft set-up: ${input.verification.name}, ${ukLongDate(input.now)}`, body: text };
}
