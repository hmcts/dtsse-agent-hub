"use server";

import { revalidatePath } from "next/cache";
import { parseScheduledPrompt } from "@/assistant/scheduled";
import { createScheduledPrompt, deleteScheduledPrompt, pauseScheduledPrompt, runScheduledPromptNow, updateScheduledPrompt } from "@/assistant/scheduled-store";
import { prisma } from "@/store/prisma";
import { requireViewer } from "@/viewer/current";
import { eveningStop, virtualAgentsEnabled } from "@/virtual-agents/settings";
import { type ActionResult, runAction, text } from "@/web/action";

/**
 * The signed-in person's scheduled prompts. Each action re-reads the viewer and hands that oid to the store as the
 * owner, so the only prompts a request can reach are the requester's own.
 */

const OFF: { ok: false; error: string } = { ok: false, error: "the CFT Workspace is not available on this deployment" };

function inputOf(form: FormData) {
  return parseScheduledPrompt(
    {
      name: form.get("name"),
      body: form.get("body"),
      product: form.get("product"),
      folderId: form.get("folderId"),
      days: form.getAll("days"),
      runTime: form.get("runTime")
    },
    eveningStop()
  );
}

/** Adds a prompt, or replaces the one `id` names when the form carries one. */
export async function saveScheduledPrompt(form: FormData): Promise<ActionResult<{ confirmation: string }>> {
  return await runAction<{ confirmation: string }>("save scheduled prompt", async () => {
    if (!virtualAgentsEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const input = inputOf(form);
    const id = text(form.get("id"));
    if (id === "") {
      await createScheduledPrompt(prisma, viewer.oid, input);
    } else {
      await updateScheduledPrompt(prisma, viewer.oid, id, input);
    }
    revalidatePath("/assistant/scheduled");
    return { ok: true, confirmation: `Saved ${input.name}` };
  });
}

export async function pauseScheduled(input: { id: unknown; paused: unknown }): Promise<ActionResult> {
  return await runAction("pause scheduled prompt", async () => {
    if (!virtualAgentsEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await pauseScheduledPrompt(prisma, viewer.oid, text(input.id), input.paused);
    revalidatePath("/assistant/scheduled");
    return { ok: true };
  });
}

export async function deleteScheduled(input: { id: unknown }): Promise<ActionResult> {
  return await runAction("delete scheduled prompt", async () => {
    if (!virtualAgentsEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await deleteScheduledPrompt(prisma, viewer.oid, text(input.id));
    revalidatePath("/assistant/scheduled");
    return { ok: true };
  });
}

/** Runs the prompt now, and answers the chat it made, so the page can open it. */
export async function runScheduledNow(input: { id: unknown }): Promise<ActionResult<{ conversationId: string }>> {
  return await runAction<{ conversationId: string }>("run scheduled prompt", async () => {
    if (!virtualAgentsEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const run = await runScheduledPromptNow(prisma, viewer.oid, text(input.id));
    revalidatePath("/assistant", "layout");
    if (run.status !== "sent" || run.conversationId === null) {
      return { ok: false, error: run.detail ?? "the prompt could not be run" };
    }
    return { ok: true, conversationId: run.conversationId };
  });
}
