"use server";

import { revalidatePath } from "next/cache";
import { HttpError, parse } from "@/agent-api/http";
import { startConversation } from "@/app/_actions/assistant";
import { parseLines } from "@/feedback/scenario-actions";
import { requiredSessionSecret } from "@/feedback/scenario-run-store";
import { scenarioSecretNameBody } from "@/feedback/scenario-secrets";
import { prisma } from "@/store/prisma";
import { requireViewer } from "@/viewer/current";
import { draftRequest, draftSetupBody } from "@/visual-regression/drafting";
import { podVerification, recordDrafting } from "@/visual-regression/drafting-store";
import { cancelRun, type RunView, startRun } from "@/visual-regression/run-store";
import {
  createVerificationBody,
  startRunBody,
  verificationMembersBody,
  verificationSecretBody,
  verificationSettingsBody,
  verificationSetupBody
} from "@/visual-regression/schemas";
import {
  clearSecret,
  currentSetup,
  discardSetupDraft,
  type SecretView,
  type SetupView,
  saveSetup,
  secretList,
  setSecret,
  setVaultSecret
} from "@/visual-regression/setup-store";
import {
  archiveVerification,
  createVerification,
  getVerification,
  ownedVerification,
  pinVerification,
  setVerificationMembers,
  updateVerificationSettings,
  type VerificationPerson,
  type VerificationView
} from "@/visual-regression/store";
import { vaultSecretBody } from "@/visual-regression/vault-secrets";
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

/** When a draft was saved, as the page sent it back, or null when the set-up did not come from one. */
function draftTime(value: unknown): Date | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const at = new Date(text(value));
  if (Number.isNaN(at.getTime())) {
    throw new HttpError(400, "that is not when a draft was saved");
  }
  return at;
}

/**
 * Saves the set-up as its next version: what new runs play and capture. Every problem is said, one to a line. With
 * `fromDraft`, when the Assistant's draft the owner reviewed was saved, that draft is settled and cleared.
 */
export async function saveVisualRegressionSetup(input: {
  verificationId: unknown;
  setup: unknown;
  fromDraft?: unknown;
}): Promise<ActionResult<{ setup: SetupView }>> {
  return await runAction<{ setup: SetupView }>("save visual regression set-up", async () => {
    const viewer = await requireViewer();
    const setup = parseLines(verificationSetupBody, input.setup);
    const saved = await saveSetup(prisma, viewer.oid, text(input.verificationId), setup, new Date(), draftTime(input.fromDraft));
    revalidatePath("/assistant", "layout");
    return { ok: true, setup: saved };
  });
}

/** Discards the Assistant's draft without saving it; one it has saved since is kept. */
export async function discardVisualRegressionSetupDraft(input: { verificationId: unknown; savedAt: unknown }): Promise<ActionResult<object>> {
  return await runAction<object>("discard visual regression set-up draft", async () => {
    const viewer = await requireViewer();
    const savedAt = draftTime(input.savedAt);
    if (savedAt === null) {
      throw new HttpError(400, "say which draft to discard");
    }
    await discardSetupDraft(prisma, viewer.oid, text(input.verificationId), savedAt);
    revalidatePath("/assistant", "layout");
    return { ok: true };
  });
}

/**
 * Starts a conversation that drafts the verification's set-up, and records that it does, which is what lets its pod
 * save set-ups. The owner's alone, as saving one is. The conversation is started as any is, so it is refused the same
 * way while the Workspace is off or the person has accounts still to connect.
 */
export async function draftVisualRegressionSetup(input: { verificationId: unknown; notes?: unknown }): Promise<ActionResult<{ id: string }>> {
  return await runAction<{ id: string }>("draft visual regression set-up", async () => {
    const viewer = await requireViewer();
    const verificationId = text(input.verificationId);
    const { notes } = parseLines(draftSetupBody, { notes: input.notes ?? "" });
    await ownedVerification(prisma, viewer.oid, verificationId);
    const [verification, setup, secrets] = await Promise.all([
      podVerification(prisma, verificationId),
      currentSetup(prisma, viewer.oid, verificationId),
      secretList(prisma, viewer.oid, verificationId, requiredSessionSecret())
    ]);
    const request = draftRequest({
      verification: {
        id: verification.id,
        name: verification.name,
        referenceUrl: verification.reference_url,
        targetUrl: verification.target_url,
        scope: verification.scope,
        scopeValue: verification.scope_value,
        signInOrigins: verification.sign_in_origins
      },
      setupVersion: setup?.version ?? null,
      secretNames: secrets.map((secret) => secret.name),
      vaultSecretNames: secrets.filter((secret) => secret.source !== null).map((secret) => secret.name),
      notes,
      now: new Date()
    });
    if ("error" in request) {
      return { ok: false, error: request.error };
    }
    // Recorded before the first message is sent, so the pod's first command already has its grant.
    const started = await startConversation({ ...request, beforeSend: (conversationId) => recordDrafting(prisma, viewer.oid, verificationId, conversationId) });
    if (!started.ok) {
      return started;
    }
    revalidatePath("/assistant", "layout");
    return { ok: true, id: started.id };
  });
}

/** Stores a named secret the set-up reads as `{{secret:<name>}}`; its value is never shown again. */
export async function setVisualRegressionSecret(input: {
  verificationId: unknown;
  name: unknown;
  value: unknown;
}): Promise<ActionResult<{ secrets: SecretView[] }>> {
  return await runAction<{ secrets: SecretView[] }>("set visual regression secret", async () => {
    const viewer = await requireViewer();
    const secret = parseLines(verificationSecretBody, { name: input.name, value: input.value });
    const secrets = await setSecret(prisma, viewer.oid, text(input.verificationId), secret, requiredSessionSecret());
    revalidatePath("/assistant", "layout");
    return { ok: true, secrets };
  });
}

/** Makes a named secret read one of the Key Vault secrets the hub offers, which it reads when a run starts. */
export async function setVisualRegressionVaultSecret(input: {
  verificationId: unknown;
  name: unknown;
  vault: unknown;
  secret: unknown;
}): Promise<ActionResult<{ secrets: SecretView[] }>> {
  return await runAction<{ secrets: SecretView[] }>("set visual regression vault secret", async () => {
    const viewer = await requireViewer();
    const secret = parseLines(vaultSecretBody, { name: input.name, vault: input.vault, secret: input.secret });
    const secrets = await setVaultSecret(prisma, viewer.oid, text(input.verificationId), secret, requiredSessionSecret());
    revalidatePath("/assistant", "layout");
    return { ok: true, secrets };
  });
}

export async function clearVisualRegressionSecret(input: { verificationId: unknown; name: unknown }): Promise<ActionResult<{ secrets: SecretView[] }>> {
  return await runAction<{ secrets: SecretView[] }>("clear visual regression secret", async () => {
    const viewer = await requireViewer();
    const { name } = parseLines(scenarioSecretNameBody, { name: input.name });
    const secrets = await clearSecret(prisma, viewer.oid, text(input.verificationId), name, requiredSessionSecret());
    revalidatePath("/assistant", "layout");
    return { ok: true, secrets };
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
