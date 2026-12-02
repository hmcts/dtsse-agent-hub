"use server";

import { revalidatePath } from "next/cache";
import { parse } from "@/agent-api/http";
import { prisma } from "@/store/prisma";
import { requireViewer } from "@/viewer/current";
import { createVerificationBody, verificationMembersBody, verificationSettingsBody } from "@/visual-regression/schemas";
import { visualRegressionEnabled } from "@/visual-regression/settings";
import {
  archiveVerification,
  createVerification,
  getVerification,
  pinVerification,
  setVerificationMembers,
  updateVerificationSettings,
  type VerificationPerson,
  type VerificationView
} from "@/visual-regression/store";
import { type ActionResult, runAction, text } from "@/web/action";

/**
 * Setting a visual regression verification up, and its team and settings. Each re-reads the viewer; who may do which
 * is the store's, through `src/access/rules.ts`. Every write revalidates the Assistant's layout, since each changes a
 * row of the sidebar as well as the verification's own pages.
 */

const OFF: { ok: false; error: string } = { ok: false, error: "the visual regression tool is not available on this deployment" };

export async function createVisualRegressionVerification(input: unknown): Promise<ActionResult<{ verification: VerificationView }>> {
  return await runAction<{ verification: VerificationView }>("create visual regression verification", async () => {
    if (!visualRegressionEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const body = parse(createVerificationBody, input);
    const verification = await createVerification(prisma, viewer.oid, body);
    revalidatePath("/assistant", "layout");
    return { ok: true, verification };
  });
}

export async function setVisualRegressionMembers(input: {
  verificationId: unknown;
  memberOids: unknown;
}): Promise<ActionResult<{ members: VerificationPerson[] }>> {
  return await runAction<{ members: VerificationPerson[] }>("set visual regression members", async () => {
    if (!visualRegressionEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const { memberOids } = parse(verificationMembersBody, { member_oids: input.memberOids });
    const members = await setVerificationMembers(prisma, viewer.oid, text(input.verificationId), memberOids);
    revalidatePath("/assistant", "layout");
    return { ok: true, members };
  });
}

/** The verification's owner and team, which any of the team may read, as its page shows them. */
export async function getVisualRegressionTeam(input: {
  verificationId: unknown;
}): Promise<ActionResult<{ owner: VerificationPerson; members: VerificationPerson[] }>> {
  return await runAction<{ owner: VerificationPerson; members: VerificationPerson[] }>("get visual regression team", async () => {
    if (!visualRegressionEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const { owner, members } = await getVerification(prisma, viewer.oid, text(input.verificationId));
    return { ok: true, owner, members };
  });
}

export async function updateVisualRegressionSettings(input: {
  verificationId: unknown;
  settings: unknown;
}): Promise<ActionResult<{ verification: VerificationView }>> {
  return await runAction<{ verification: VerificationView }>("update visual regression settings", async () => {
    if (!visualRegressionEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    const settings = parse(verificationSettingsBody, input.settings);
    const verification = await updateVerificationSettings(prisma, viewer.oid, text(input.verificationId), settings);
    revalidatePath("/assistant", "layout");
    return { ok: true, verification };
  });
}

export async function archiveVisualRegressionVerification(input: { verificationId: unknown }): Promise<ActionResult> {
  return await runAction("archive visual regression verification", async () => {
    if (!visualRegressionEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await archiveVerification(prisma, viewer.oid, text(input.verificationId));
    revalidatePath("/assistant", "layout");
    return { ok: true };
  });
}

export async function pinVisualRegressionVerification(input: { verificationId: unknown; pinned: unknown }): Promise<ActionResult> {
  return await runAction("pin visual regression verification", async () => {
    if (!visualRegressionEnabled()) {
      return OFF;
    }
    const viewer = await requireViewer();
    await pinVerification(prisma, viewer.oid, text(input.verificationId), input.pinned);
    revalidatePath("/assistant", "layout");
    return { ok: true };
  });
}
