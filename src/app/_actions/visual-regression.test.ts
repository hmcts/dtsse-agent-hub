import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "@/agent-api/http";

const store = { ownedVerification: vi.fn() };
const drafting = { podVerification: vi.fn(), recordDrafting: vi.fn() };
const setups = { currentSetup: vi.fn(), secretList: vi.fn() };
const startConversation = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/viewer/current", () => ({ requireViewer: async () => ({ oid: "alice-oid" }) }));
vi.mock("@/store/prisma", () => ({ prisma: {} }));
vi.mock("@/feedback/scenario-run-store", () => ({ requiredSessionSecret: () => "secret" }));
vi.mock("@/visual-regression/store", () => store);
vi.mock("@/visual-regression/drafting-store", () => drafting);
vi.mock("@/visual-regression/setup-store", () => setups);
vi.mock("@/app/_actions/assistant", () => ({ startConversation: (...args: unknown[]) => startConversation(...args) }));

const actions = await import("./visual-regression.ts");

const VERIFICATION = {
  id: "v1",
  name: "CaTH release 4",
  reference_url: "https://pip-frontend.test.platform.hmcts.net",
  target_url: "https://cath.aat.platform.hmcts.net",
  scope: "all",
  scope_value: null,
  sign_in_origins: ["https://idam-web-public.aat.platform.hmcts.net"],
  archived: false
};

describe("draftVisualRegressionSetup", () => {
  beforeEach(() => {
    store.ownedVerification.mockReset().mockResolvedValue({});
    drafting.podVerification.mockReset().mockResolvedValue(VERIFICATION);
    drafting.recordDrafting.mockReset().mockResolvedValue(undefined);
    setups.currentSetup.mockReset().mockResolvedValue({ version: 2 });
    setups.secretList.mockReset().mockResolvedValue([
      { name: "password", source: null },
      { name: "cft_password", source: { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" } }
    ]);
    startConversation.mockReset().mockImplementation(async ({ beforeSend }: { beforeSend: (id: string) => Promise<void> }) => {
      await beforeSend("conv-1");
      return { ok: true, id: "conv-1" };
    });
  });

  it("should start a conversation about the verification, record it before it is sent, and answer its id", async () => {
    // Act
    const result = await actions.draftVisualRegressionSetup({ verificationId: "v1", notes: " The civil lists " });

    // Assert
    expect(result).toEqual({ ok: true, id: "conv-1" });
    const [[request]] = startConversation.mock.calls as [[{ title: string; body: string }]];
    expect(request.title).toMatch(/^Draft set-up: CaTH release 4, /);
    expect(request.body).toContain("https://pip-frontend.test.platform.hmcts.net");
    expect(request.body).toContain("version 2");
    expect(request.body).toContain("- password\n- cft_password (read from a Key Vault: use it in a sign-in only)");
    expect(request.body).toContain("sign-ins may pass through, besides the two services: https://idam-web-public.aat.platform.hmcts.net.");
    expect(request.body).toContain("<notes>\nThe civil lists\n</notes>");
    expect(drafting.recordDrafting).toHaveBeenCalledWith({}, "alice-oid", "v1", "conv-1");
  });

  it("should take no notes", async () => {
    expect(await actions.draftVisualRegressionSetup({ verificationId: "v1" })).toEqual({ ok: true, id: "conv-1" });
  });

  it("should refuse notes that are too long, and anyone but the owner, before starting anything", async () => {
    // Arrange
    store.ownedVerification.mockRejectedValueOnce(new HttpError(403, "only the verification's owner can change it"));

    // Act
    const refused = await actions.draftVisualRegressionSetup({ verificationId: "v1" });
    const long = await actions.draftVisualRegressionSetup({ verificationId: "v1", notes: "x".repeat(9000) });

    // Assert
    expect(refused).toEqual({ ok: false, error: "only the verification's owner can change it" });
    expect(long).toEqual({ ok: false, error: "notes: must be at most 8,000 characters" });
    expect(startConversation).not.toHaveBeenCalled();
  });

  it("should pass on a conversation that could not be started", async () => {
    startConversation.mockResolvedValueOnce({ ok: false, error: "the CFT Workspace is off" });

    expect(await actions.draftVisualRegressionSetup({ verificationId: "v1" })).toEqual({ ok: false, error: "the CFT Workspace is off" });
  });

  it("should refuse a message too long to send", async () => {
    setups.secretList.mockResolvedValueOnce(Array.from({ length: 2000 }, (_, i) => ({ name: `secret-name-${i}`, source: null })));

    expect(await actions.draftVisualRegressionSetup({ verificationId: "v1" })).toMatchObject({ ok: false, error: expect.stringMatching(/too long/) });
    expect(startConversation).not.toHaveBeenCalled();
  });
});
