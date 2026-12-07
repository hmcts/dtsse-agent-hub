import { describe, expect, it } from "vitest";
import { DEFAULT_PRODUCT } from "../assistant/products.ts";
import { MAX_BODY } from "../messages/limits.ts";
import { type DraftRequestInput, draftRequest, draftSetupBody, MAX_DRAFT_NOTES } from "./drafting.ts";

const INPUT: DraftRequestInput = {
  verification: {
    id: "7a8b9c0d-0000-4000-8000-000000000009",
    name: "CaTH release 4",
    referenceUrl: "https://pip-frontend.test.platform.hmcts.net",
    targetUrl: "https://cath.aat.platform.hmcts.net",
    scope: "ticket",
    scopeValue: "743",
    signInOrigins: []
  },
  setupVersion: null,
  secretNames: ["password"],
  vaultSecretNames: [],
  notes: "",
  now: new Date("2026-12-03T09:00:00Z")
};

function sent(input: Partial<DraftRequestInput> = {}): { product: string; title: string; body: string } {
  const request = draftRequest({ ...INPUT, ...input });
  if ("error" in request) {
    throw new Error(request.error);
  }
  return request;
}

describe("draftSetupBody", () => {
  it("should take no notes, trim them, and refuse more than the most", () => {
    expect(draftSetupBody.parse({})).toEqual({ notes: "" });
    expect(draftSetupBody.parse({ notes: "  the list pages  " })).toEqual({ notes: "the list pages" });
    expect(draftSetupBody.safeParse({ notes: "x".repeat(MAX_DRAFT_NOTES + 1) }).success).toBe(false);
    expect(draftSetupBody.safeParse({ notes: "", other: 1 }).success).toBe(false);
  });
});

describe("draftRequest", () => {
  it("should name the verification, both services, what it checks and the secrets it holds, and how to save the set-up", () => {
    // Act
    const { product, title, body } = sent();

    // Assert
    expect(product).toBe(DEFAULT_PRODUCT);
    expect(title).toBe("Draft set-up: CaTH release 4, Thursday 3 December");
    expect(body).toContain("verification id is 7a8b9c0d-0000-4000-8000-000000000009");
    expect(body).toContain("The reference service, which is right: https://pip-frontend.test.platform.hmcts.net");
    expect(body).toContain("The new service, which each check compares with it: https://cath.aat.platform.hmcts.net");
    expect(body).toContain("What the verification checks: Ticket: 743.");
    expect(body).toContain("It has no set-up yet.");
    expect(body).toContain("- password");
    expect(body).toContain("scripts/agent-hub visual-regression setup put <verification id> <file>");
    expect(body).toContain("visual-regression-setup skill");
    expect(body).not.toContain("<notes>");
  });

  it("should start from the current set-up when there is one, and quote the owner's notes", () => {
    const { body } = sent({ setupVersion: 3, secretNames: [], notes: "Only the civil lists" });

    expect(body).toContain("It already has a set-up, version 3: start from it with `get`");
    expect(body).toContain("(none)");
    expect(body).toContain("<notes>\nOnly the civil lists\n</notes>");
  });

  it("should refuse a message too long to send", () => {
    expect(draftRequest({ ...INPUT, secretNames: Array.from({ length: 2000 }, (_, i) => `secret-name-${i}`) })).toEqual({
      error: "the notes and the verification's secrets are too long for one message; shorten the notes and try again"
    });
    expect(sent({ notes: "x".repeat(MAX_DRAFT_NOTES) }).body.length).toBeLessThanOrEqual(MAX_BODY);
  });
});
