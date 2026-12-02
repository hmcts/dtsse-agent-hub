import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ensureAssistant } from "../../src/assistant/assistant-store.ts";
import { createConversation } from "../../src/assistant/conversation-store.ts";
import { createFolder } from "../../src/assistant/folder-store.ts";
import { MAX_SCHEDULED_PROMPTS, type ScheduledPromptInput, unattendedNote } from "../../src/assistant/scheduled.ts";
import {
  createScheduledPrompt,
  deleteScheduledPrompt,
  listScheduledPrompts,
  markScheduledRunOpened,
  pauseScheduledPrompt,
  runScheduledPromptNow,
  updateScheduledPrompt
} from "../../src/assistant/scheduled-store.ts";
import { startScheduledPromptSweep, sweepScheduledPrompts } from "../../src/assistant/scheduled-sweep.ts";
import { Prisma } from "../../src/store/generated/client.js";
import { autoStartAssistants, usedAssistantSince } from "../../src/virtual-agents/start.ts";
import { connect, insertUser, person, prisma, resetDatabase } from "./database.ts";

/** A person's scheduled prompts, and the sweep that sends each to their Assistant in a chat of its own. */

const ALICE = person("alice");
const BOB = person("bob");
const NO_SUCH = "00000000-0000-0000-0000-000000000000";
const SEVEN_PM = { hour: 19, minute: 0 };
/** Monday 26 October 2026, 08:10 UK time (GMT): 08:00's window is open, 07:30's has closed. */
const NOW = new Date("2026-10-26T08:10:00.000Z");
const OPTIONS = { now: NOW, eveningStop: SEVEN_PM };

const DIGEST: ScheduledPromptInput = {
  name: "Issues",
  body: "What moved since the last run?",
  product: "pcs",
  folderId: null,
  days: [1, 2, 3, 4, 5],
  runTime: "08:00"
};

beforeEach(async () => {
  await resetDatabase();
  await insertUser(ALICE);
  await insertUser(BOB);
  await ensureAssistant(prisma, { oid: ALICE.oid, modelRoute: "own-licence" });
});

afterAll(async () => {
  await prisma.$disconnect();
});

/** A chat of Alice's she was active in `at`, which is what counts as using the Assistant. */
async function usedAt(at: Date): Promise<void> {
  const conversation = await createConversation(prisma, ALICE.oid, { product: "pcs", title: "Mine" });
  await prisma.assistantConversation.update({ where: { id: conversation.id }, data: { lastActiveAt: at } });
}

async function create(input: Partial<ScheduledPromptInput> = {}, created: Date = new Date("2026-10-20T09:00:00.000Z")): Promise<string> {
  return (await createScheduledPrompt(prisma, ALICE.oid, { ...DIGEST, ...input }, created)).id;
}

async function runs(promptId: string) {
  return await prisma.assistantScheduledRun.findMany({ where: { promptId }, orderBy: { createdAt: "asc" } });
}

async function firstMessage(conversationId: string): Promise<{ body: string; title: string | null }> {
  const conversation = await prisma.assistantConversation.findUniqueOrThrow({ where: { id: conversationId }, select: { agentId: true, title: true } });
  const message = await prisma.message.findFirstOrThrow({ where: { targetAgentId: conversation.agentId }, select: { body: true } });
  return { body: message.body, title: conversation.title };
}

describe("scheduled prompt store", () => {
  it("should list a person's prompts, oldest first, with none of anyone else's", async () => {
    const first = await create({ name: "First" }, new Date("2026-10-01T09:00:00.000Z"));
    const second = await create({ name: "Second" }, new Date("2026-10-02T09:00:00.000Z"));
    await createScheduledPrompt(prisma, BOB.oid, DIGEST);

    const listed = await listScheduledPrompts(prisma, ALICE.oid);
    expect(listed.map((prompt) => prompt.id)).toEqual([first, second]);
    expect(listed[0]).toMatchObject({ name: "First", days: [1, 2, 3, 4, 5], runTime: "08:00", pausedAt: null, lastRunOn: null, runs: [] });
  });

  it("should refuse another prompt when the person has as many as they can have", async () => {
    for (let index = 0; index < MAX_SCHEDULED_PROMPTS; index += 1) {
      await create({ name: `Prompt ${index}` });
    }
    await expect(create()).rejects.toMatchObject({ status: 409 });
    await createScheduledPrompt(prisma, BOB.oid, DIGEST);
  });

  it("should put a prompt's chats in the person's own folder and refuse someone else's", async () => {
    const mine = await createFolder(prisma, ALICE.oid, "Digests");
    const bobs = await createFolder(prisma, BOB.oid, "Bob's");

    const id = await create({ folderId: mine.id });
    expect((await listScheduledPrompts(prisma, ALICE.oid))[0]?.folderId).toBe(mine.id);
    await expect(create({ folderId: bobs.id })).rejects.toMatchObject({ status: 404 });
    await expect(updateScheduledPrompt(prisma, ALICE.oid, id, { ...DIGEST, folderId: bobs.id })).rejects.toMatchObject({ status: 404 });
  });

  it("should edit, pause, resume and delete a prompt of the person's own, and refuse anyone else's", async () => {
    const id = await create();

    await updateScheduledPrompt(prisma, ALICE.oid, id, { ...DIGEST, name: "Renamed", days: [2], runTime: "09:30" });
    expect((await listScheduledPrompts(prisma, ALICE.oid))[0]).toMatchObject({ name: "Renamed", days: [2], runTime: "09:30" });

    await pauseScheduledPrompt(prisma, ALICE.oid, id, true, NOW);
    await pauseScheduledPrompt(prisma, ALICE.oid, id, true, new Date("2026-10-27T08:00:00.000Z"));
    expect((await listScheduledPrompts(prisma, ALICE.oid))[0]?.pausedAt).toEqual(NOW);
    await pauseScheduledPrompt(prisma, ALICE.oid, id, false);
    expect((await listScheduledPrompts(prisma, ALICE.oid))[0]?.pausedAt).toBeNull();
    await expect(pauseScheduledPrompt(prisma, ALICE.oid, id, "yes")).rejects.toMatchObject({ status: 400 });

    for (const attempt of [
      () => updateScheduledPrompt(prisma, BOB.oid, id, DIGEST),
      () => pauseScheduledPrompt(prisma, BOB.oid, id, true),
      () => deleteScheduledPrompt(prisma, BOB.oid, id),
      () => runScheduledPromptNow(prisma, BOB.oid, id),
      () => deleteScheduledPrompt(prisma, ALICE.oid, NO_SUCH),
      () => deleteScheduledPrompt(prisma, ALICE.oid, "not-a-uuid"),
      () => runScheduledPromptNow(prisma, ALICE.oid, "not-a-uuid")
    ]) {
      await expect(attempt()).rejects.toMatchObject({ status: 404 });
    }

    await deleteScheduledPrompt(prisma, ALICE.oid, id);
    expect(await listScheduledPrompts(prisma, ALICE.oid)).toEqual([]);
  });
});

describe("runScheduledPromptNow", () => {
  it("should send the prompt in a new chat named after it, with the unattended note after it", async () => {
    const folder = await createFolder(prisma, ALICE.oid, "Digests");
    const id = await create({ folderId: folder.id });

    const run = await runScheduledPromptNow(prisma, ALICE.oid, id, NOW);

    expect(run).toMatchObject({ manual: true, status: "sent", detail: null });
    const conversation = await prisma.assistantConversation.findUniqueOrThrow({ where: { id: run.conversationId ?? "" } });
    expect(conversation).toMatchObject({ ownerOid: ALICE.oid, product: "pcs", folderId: folder.id });
    expect(await firstMessage(conversation.id)).toEqual({
      title: "Issues, Monday 26 October",
      body: `What moved since the last run?\n\n${unattendedNote("Issues", NOW, null)}`
    });
    // Run now is not the day's scheduled run.
    expect((await listScheduledPrompts(prisma, ALICE.oid))[0]?.lastRunOn).toBeNull();
  });

  it("should tell the run when the prompt last sent its message", async () => {
    const id = await create();
    const earlier = await runScheduledPromptNow(prisma, ALICE.oid, id, new Date("2026-10-23T08:00:00.000Z"));
    const sentAt = (await prisma.assistantScheduledRun.findUniqueOrThrow({ where: { id: earlier.id } })).sentAt as Date;

    const run = await runScheduledPromptNow(prisma, ALICE.oid, id, NOW);

    expect((await firstMessage(run.conversationId ?? "")).body).toContain(`means from ${sentAt.toISOString().replace(/\.\d{3}Z$/, "Z")}.`);
  });

  it("should refuse a second run now within a minute of the last", async () => {
    const id = await create();
    await runScheduledPromptNow(prisma, ALICE.oid, id, new Date());

    await expect(runScheduledPromptNow(prisma, ALICE.oid, id, new Date())).rejects.toMatchObject({ status: 409 });
    expect(await runs(id)).toHaveLength(1);
  });

  it("should record a failed run with the reason when the person has no assistant", async () => {
    const id = (await createScheduledPrompt(prisma, BOB.oid, DIGEST)).id;

    const run = await runScheduledPromptNow(prisma, BOB.oid, id, NOW);

    expect(run).toMatchObject({ status: "failed", detail: "open the CFT Workspace first, so it can be set up", conversationId: null });
  });
});

describe("sweepScheduledPrompts", () => {
  beforeEach(async () => {
    await usedAt(new Date("2026-10-23T15:00:00.000Z"));
  });

  it("should run a prompt whose window is open once a day, and claim it for the day", async () => {
    const id = await create();

    expect(await sweepScheduledPrompts(prisma, OPTIONS)).toEqual({ started: 1, skipped: 0, missed: 0, timedOut: 0 });
    expect(await sweepScheduledPrompts(prisma, { ...OPTIONS, now: new Date(NOW.getTime() + 60_000) })).toMatchObject({ started: 0 });

    const [run] = await runs(id);
    expect(run).toMatchObject({ manual: false, status: "sent" });
    expect((await firstMessage(run?.conversationId ?? "")).title).toBe("Issues, Monday 26 October");
    expect((await listScheduledPrompts(prisma, ALICE.oid))[0]?.lastRunOn).toBe("2026-10-26");
  });

  it("should leave a prompt that is paused, not on today, at another time, or at the weekend", async () => {
    const paused = await create({ name: "Paused" });
    await pauseScheduledPrompt(prisma, ALICE.oid, paused, true, new Date("2026-10-21T09:00:00.000Z"));
    await create({ name: "Tuesday", days: [2] });
    await create({ name: "Later", runTime: "09:00" });
    await create({ name: "Weekend" });

    expect(await sweepScheduledPrompts(prisma, OPTIONS)).toMatchObject({ started: 1 });
    expect(await sweepScheduledPrompts(prisma, { ...OPTIONS, now: new Date("2026-10-24T08:10:00.000Z") })).toMatchObject({ started: 0, missed: 0 });
    expect(await prisma.assistantScheduledRun.count({ where: { promptId: paused } })).toBe(0);
  });

  it("should skip a run, and say why, when the person has not used their assistant for 14 days", async () => {
    await prisma.assistantConversation.updateMany({ data: { lastActiveAt: new Date("2026-10-01T09:00:00.000Z") } });
    const id = await create();

    expect(await sweepScheduledPrompts(prisma, OPTIONS)).toMatchObject({ started: 0, skipped: 1 });
    expect((await runs(id))[0]).toMatchObject({ status: "skipped", detail: "you had not used CFT Workspace for 14 days" });
  });

  it("should not count a scheduled run's own chat as use, and count the person answering in it", async () => {
    const id = await create();
    const run = await runScheduledPromptNow(prisma, ALICE.oid, id, new Date());
    // As the sweep's own run would be: a Run now is the person's doing, which counts.
    await prisma.assistantScheduledRun.update({ where: { id: run.id }, data: { manual: false } });
    // Her only other chat is from before the 14 days.
    await prisma.assistantConversation.updateMany({
      where: { id: { not: run.conversationId ?? "" } },
      data: { lastActiveAt: new Date("2026-10-01T09:00:00.000Z") }
    });
    const scheduled = await prisma.assistantConversation.findUniqueOrThrow({ where: { id: run.conversationId ?? "" } });
    const used = new Date(NOW.getTime() - 14 * 24 * 60 * 60_000);

    const usedQuery = () =>
      autoStartAssistants(prisma, "08:00", "2026-10-26", NOW).then(
        async () => (await prisma.virtualAgent.findFirstOrThrow({ where: { ownerOid: ALICE.oid } })).desired
      );
    await prisma.assistantSchedule.create({ data: { ownerOid: ALICE.oid, autoStartTime: "08:00" } });
    await prisma.virtualAgent.updateMany({ where: { ownerOid: ALICE.oid }, data: { desired: "stopped", status: "stopped" } });
    expect(scheduled.lastActiveAt.getTime()).toBeGreaterThan(used.getTime());
    expect(await usedQuery()).toBe("stopped");

    await prisma.assistantSchedule.update({ where: { ownerOid: ALICE.oid }, data: { lastAutoStartOn: null } });
    await prisma.assistantConversation.update({ where: { id: scheduled.id }, data: { lastActiveAt: new Date(Date.now() + 60_000) } });
    expect(await usedQuery()).toBe("running");
  });

  it("should count the person opening a scheduled run's chat as use, and record only their first opening", async () => {
    const id = await create();
    const run = await runScheduledPromptNow(prisma, ALICE.oid, id, new Date());
    await prisma.assistantScheduledRun.update({ where: { id: run.id }, data: { manual: false } });
    await prisma.assistantConversation.updateMany({
      where: { id: { not: run.conversationId ?? "" } },
      data: { lastActiveAt: new Date("2026-10-01T09:00:00.000Z") }
    });
    await prisma.assistantSchedule.create({ data: { ownerOid: ALICE.oid, autoStartTime: "08:00" } });
    await prisma.virtualAgent.updateMany({ where: { ownerOid: ALICE.oid }, data: { desired: "stopped", status: "stopped" } });
    const desired = async () => {
      await prisma.assistantSchedule.update({ where: { ownerOid: ALICE.oid }, data: { lastAutoStartOn: null } });
      await autoStartAssistants(prisma, "08:00", "2026-10-26", NOW);
      return (await prisma.virtualAgent.findFirstOrThrow({ where: { ownerOid: ALICE.oid } })).desired;
    };
    expect(await desired()).toBe("stopped");

    // Someone else's opening of that id is nothing.
    await markScheduledRunOpened(prisma, BOB.oid, run.conversationId ?? "", NOW);
    expect((await prisma.assistantScheduledRun.findUniqueOrThrow({ where: { id: run.id } })).openedAt).toBeNull();
    expect(await desired()).toBe("stopped");

    await markScheduledRunOpened(prisma, ALICE.oid, run.conversationId ?? "", NOW);
    await markScheduledRunOpened(prisma, ALICE.oid, run.conversationId ?? "", new Date(NOW.getTime() + 60_000));
    expect((await prisma.assistantScheduledRun.findUniqueOrThrow({ where: { id: run.id } })).openedAt).toEqual(NOW);
    expect(await desired()).toBe("running");
    expect((await listScheduledPrompts(prisma, ALICE.oid))[0]?.runs[0]?.openedAt).toEqual(NOW);
  });

  it("should count a Run now's chat as use, and still not a scheduled run's once its prompt is deleted", async () => {
    const manual = await runScheduledPromptNow(prisma, ALICE.oid, await create(), new Date());
    const other = await create({ name: "Other" });
    const scheduled = await runScheduledPromptNow(prisma, ALICE.oid, other, new Date());
    await prisma.assistantScheduledRun.update({ where: { id: scheduled.id }, data: { manual: false } });
    await prisma.assistantConversation.updateMany({
      where: { id: { notIn: [manual.conversationId ?? "", scheduled.conversationId ?? ""] } },
      data: { lastActiveAt: new Date("2026-10-01T09:00:00.000Z") }
    });
    const used = async () => {
      const [row] = await prisma.$queryRaw<{ used: boolean }[]>`
        SELECT ${usedAssistantSince(Prisma.sql`${ALICE.oid}`, new Date(NOW.getTime() - 14 * 24 * 60 * 60_000))} AS used
      `;
      return row?.used;
    };
    expect(await used()).toBe(true);

    await prisma.assistantConversation.update({ where: { id: manual.conversationId ?? "" }, data: { lastActiveAt: new Date("2026-10-01T09:00:00.000Z") } });
    await deleteScheduledPrompt(prisma, ALICE.oid, other);
    expect(await prisma.assistantScheduledRun.findUniqueOrThrow({ where: { id: scheduled.id } })).toMatchObject({ promptId: null });
    expect(await used()).toBe(false);
  });

  it("should refuse more prompts than the limit when they are created at once", async () => {
    await Promise.allSettled(
      Array.from({ length: MAX_SCHEDULED_PROMPTS + 2 }, (_, index) => createScheduledPrompt(prisma, ALICE.oid, { ...DIGEST, name: `Prompt ${index}` }))
    );
    expect(await prisma.assistantScheduledPrompt.count({ where: { ownerOid: ALICE.oid } })).toBe(MAX_SCHEDULED_PROMPTS);
  });

  it("should record a prompt whose window closed today as missed, and not one changed after it opened", async () => {
    const missed = await create({ name: "Early", runTime: "07:30" });
    const changed = await create({ name: "Changed", runTime: "07:30" }, new Date("2026-10-26T07:45:00.000Z"));

    expect(await sweepScheduledPrompts(prisma, OPTIONS)).toMatchObject({ missed: 1 });
    expect((await runs(missed))[0]).toMatchObject({ status: "missed" });
    expect(await runs(changed)).toEqual([]);
    expect(await sweepScheduledPrompts(prisma, OPTIONS)).toMatchObject({ missed: 0 });
  });

  it("should fail a run still starting after ten minutes and delete runs older than 30 days", async () => {
    const id = await create();
    await prisma.assistantScheduledRun.createMany({
      data: [
        { promptId: id, ownerOid: ALICE.oid, status: "starting", createdAt: new Date(NOW.getTime() - 11 * 60_000) },
        { promptId: id, ownerOid: ALICE.oid, status: "sent", createdAt: new Date("2026-09-20T08:00:00.000Z") }
      ]
    });
    await pauseScheduledPrompt(prisma, ALICE.oid, id, true);

    expect(await sweepScheduledPrompts(prisma, OPTIONS)).toMatchObject({ timedOut: 1 });
    expect(await runs(id)).toEqual([expect.objectContaining({ status: "failed", detail: "the chat took too long to start" })]);
  });

  it("should do nothing while another pod holds the lock", async () => {
    const id = await create();
    const other = await connect();
    try {
      await other.query("BEGIN");
      await other.query("SELECT pg_advisory_xact_lock($1)", [0x73636864_70726d74n.toString()]);

      expect(await sweepScheduledPrompts(prisma, OPTIONS)).toBeUndefined();
      expect(await runs(id)).toEqual([]);

      await other.query("COMMIT");
      expect(await sweepScheduledPrompts(prisma, OPTIONS)).toMatchObject({ started: 1 });
    } finally {
      await other.end();
    }
  });

  it("should stop its interval and wait for the tick in flight", async () => {
    const sweeper = startScheduledPromptSweep(prisma, 10);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await sweeper.stop();
  });
});
