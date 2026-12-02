import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import { ensureAssistant } from "../../src/assistant/assistant-store.ts";
import { createScheduledPrompt, performRun } from "../../src/assistant/scheduled-store.ts";
import { insertUser, person, prisma, resetDatabase } from "./database.ts";

/** A run whose message cannot be sent: its own file, because the send is replaced for every test in it. */

const send = vi.hoisted(() => vi.fn());
vi.mock("../../src/assistant/send.ts", () => ({ sendToConversation: send }));

const ALICE = person("alice");
const NOW = new Date("2026-10-26T08:10:00.000Z");

beforeEach(async () => {
  await resetDatabase();
  await insertUser(ALICE);
  await ensureAssistant(prisma, { oid: ALICE.oid, modelRoute: "own-licence" });
  send.mockReset();
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function claimed(): Promise<{ promptId: string; runId: string }> {
  const prompt = await createScheduledPrompt(prisma, ALICE.oid, { name: "Issues", body: "b", product: "pcs", folderId: null, days: [1], runTime: "08:00" });
  const run = await prisma.assistantScheduledRun.create({ data: { promptId: prompt.id, ownerOid: ALICE.oid, status: "starting" }, select: { id: true } });
  return { promptId: prompt.id, runId: run.id };
}

describe("performRun when the send fails", () => {
  it("should remove the chat it made and fail the run with the refusal", async () => {
    send.mockRejectedValue(new HttpError(409, "the assistant has gone"));
    const { runId } = await claimed();

    await performRun(prisma, { runId, ownerOid: ALICE.oid, name: "Issues", body: "b", product: "pcs", folderId: null, lastSentAt: null }, NOW);

    expect(await prisma.assistantScheduledRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
      status: "failed",
      detail: "the assistant has gone",
      conversationId: null
    });
    expect(await prisma.assistantConversation.count({ where: { ownerOid: ALICE.oid } })).toBe(0);
  });

  it("should fail the run with a general reason when the fault is not a refusal", async () => {
    send.mockRejectedValue(new Error("connection reset"));
    const { runId } = await claimed();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await performRun(prisma, { runId, ownerOid: ALICE.oid, name: "Issues", body: "b", product: "pcs", folderId: null, lastSentAt: null }, NOW);

    expect((await prisma.assistantScheduledRun.findUniqueOrThrow({ where: { id: runId } })).detail).toBe("the chat could not be started");
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
