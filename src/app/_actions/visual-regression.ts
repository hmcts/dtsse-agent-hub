"use server";

import { revalidatePath } from "next/cache";
import { parse } from "@/agent-api/http";
import { prisma } from "@/store/prisma";
import { requireViewer } from "@/viewer/current";
import { type FixView, requestFix } from "@/visual-regression/fix-store";
import { cancelRun, type RunView, startRun } from "@/visual-regression/run-store";
import { createVerificationBody, requestFixBody, startRunBody, verificationMembersBody, verificationSettingsBody } from "@/visual-regression/schemas";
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
 * Setting a visual regression verification up: its team and settings, and starting and cancelling its
 * runs. Each re-reads the viewer; who may do which is the store's, through `src/access/rules.ts`. Every write
 * revalidates the Assistant's layout, since each changes a row of the sidebar as well as the verification's own pages.
 */

export async function createVisualRegressionVerification(input: unknown): Promise<ActionResult<{ verification: VerificationView }>> {
  return await runAction<{ verification: VerificationView }>("create visual regression verification", async () => {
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
    const viewer = await requireViewer();
    const settings = parse(verificationSettingsBody, input.settings);
    const verification = await updateVerificationSettings(prisma, viewer.oid, text(input.verificationId), settings);
    revalidatePath("/assistant", "layout");
    return { ok: true, verification };
  });
}

export async function archiveVisualRegressionVerification(input: { verificationId: unknown }): Promise<ActionResult> {
  return await runAction("archive visual regression verification", async () => {
    const viewer = await requireViewer();
    await archiveVerification(prisma, viewer.oid, text(input.verificationId));
    revalidatePath("/assistant", "layout");
    return { ok: true };
  });
}

export async function pinVisualRegressionVerification(input: { verificationId: unknown; pinned: unknown }): Promise<ActionResult> {
  return await runAction("pin visual regression verification", async () => {
    const viewer = await requireViewer();
    await pinVerification(prisma, viewer.oid, text(input.verificationId), input.pinned);
    revalidatePath("/assistant", "layout");
    return { ok: true };
  });
}

/** Queues a baseline or a check; the orchestrator starts it once the verification has nothing else running. */
export async function startVisualRegressionRun(input: { verificationId: unknown; run: unknown }): Promise<ActionResult<{ run: RunView }>> {
  return await runAction<{ run: RunView }>("start visual regression run", async () => {
    const viewer = await requireViewer();
    const body = parse(startRunBody, input.run);
    const run = await startRun(prisma, viewer.oid, text(input.verificationId), body);
    revalidatePath("/assistant", "layout");
    return { ok: true, run };
  });
}

export async function cancelVisualRegressionRun(input: { verificationId: unknown; runId: unknown }): Promise<ActionResult<{ run: RunView }>> {
  return await runAction<{ run: RunView }>("cancel visual regression run", async () => {
    const viewer = await requireViewer();
    const run = await cancelRun(prisma, viewer.oid, text(input.verificationId), text(input.runId));
    revalidatePath("/assistant", "layout");
    return { ok: true, run };
  });
}

/** Starts cath-service's ui-baseline-fix workflow for one target of a check, with the findings ticked. */
export async function requestVisualRegressionFix(input: { verificationId: unknown; runId: unknown; fix: unknown }): Promise<ActionResult<{ fix: FixView }>> {
  return await runAction<{ fix: FixView }>("request visual regression fix", async () => {
    const viewer = await requireViewer();
    const { target, finding_ids: findingIds } = parse(requestFixBody, input.fix);
    const fix = await requestFix(prisma, viewer.oid, text(input.verificationId), text(input.runId), { target, findingIds });
    revalidatePath("/assistant", "layout");
    return { ok: true, fix };
  });
}
