import { vi } from "vitest";
import type { ConversationActions } from "@/components/assistant/AssistantShell";

export const ok = () => vi.fn(async () => ({ ok: true as const }));

/** Every sidebar action as a mock that succeeds, with the ones a test inspects overridable. */
export function conversationActions(overrides: Partial<ConversationActions> = {}): ConversationActions {
  return {
    rename: ok(),
    pin: ok(),
    remove: ok(),
    pinFeedback: ok(),
    archiveFeedback: ok(),
    feedbackTeam: vi.fn(async () => ({ ok: true as const, owner: { oid: "o1", name: "Olive Owner", email: null }, members: [] })),
    setFeedbackMembers: vi.fn(async () => ({ ok: true as const, members: [] })),
    renameForm: ok(),
    pinForm: ok(),
    removeForm: ok(),
    pinVerification: ok(),
    archiveVerification: ok(),
    ...overrides
  };
}
