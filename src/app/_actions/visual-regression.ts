"use server";

import { revalidatePath } from "next/cache";
import { parse } from "@/agent-api/http";
import { parseLines } from "@/feedback/scenario-actions";
import { requiredSessionSecret } from "@/feedback/scenario-run-store";
import { scenarioSecretNameBody } from "@/feedback/scenario-secrets";
import { prisma } from "@/store/prisma";
import { requireViewer } from "@/viewer/current";
import { cancelRun, type RunView, startRun } from "@/visual-regression/run-store";
import {
  createVerificationBody,
  startRunBody,
  verificationMembersBody,
  verificationSecretBody,
  verificationSettingsBody,
  verificationSetupBody
} from "@/visual-regression/schemas";
import { clearSecret, type SetupView, saveSetup, setSecret } from "@/visual-regression/setup-store";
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
 * Setting a visual regression verification up: its team, settings, set-up and secrets, and starting and cancelling its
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

/** Saves the set-up as its next version: what new runs play and capture. Every problem is said, one to a line. */
export async function saveVisualRegressionSetup(input: { verificationId: unknown; setup: unknown }): Promise<ActionResult<{ setup: SetupView }>> {
  return await runAction<{ setup: SetupView }>("save visual regression set-up", async () => {
    const viewer = await requireViewer();
    const setup = parseLines(verificationSetupBody, input.setup);
    const saved = await saveSetup(prisma, viewer.oid, text(input.verificationId), setup);
    revalidatePath("/assistant", "layout");
    return { ok: true, setup: saved };
  });
}

/** Stores a named secret the set-up reads as `{{secret:<name>}}`; its value is never shown again. */
export async function setVisualRegressionSecret(input: { verificationId: unknown; name: unknown; value: unknown }): Promise<ActionResult<{ names: string[] }>> {
  return await runAction<{ names: string[] }>("set visual regression secret", async () => {
    const viewer = await requireViewer();
    const secret = parseLines(verificationSecretBody, { name: input.name, value: input.value });
    const names = await setSecret(prisma, viewer.oid, text(input.verificationId), secret, requiredSessionSecret());
    revalidatePath("/assistant", "layout");
    return { ok: true, names };
  });
}

export async function clearVisualRegressionSecret(input: { verificationId: unknown; name: unknown }): Promise<ActionResult<{ names: string[] }>> {
  return await runAction<{ names: string[] }>("clear visual regression secret", async () => {
    const viewer = await requireViewer();
    const { name } = parseLines(scenarioSecretNameBody, { name: input.name });
    const names = await clearSecret(prisma, viewer.oid, text(input.verificationId), name, requiredSessionSecret());
    revalidatePath("/assistant", "layout");
    return { ok: true, names };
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
