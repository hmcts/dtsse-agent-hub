"use server";

import { revalidatePath } from "next/cache";
import { credentialBackend } from "@/credentials/backend";
import { isCredentialKind } from "@/credentials/names";
import { deleteCredential, putCredential } from "@/credentials/store";
import { isShortLivedGithubToken, SHORT_LIVED_GITHUB_REFUSAL } from "@/credentials/validate";
import { prisma } from "@/store/prisma";
import { requireViewer } from "@/viewer/current";
import { removeCredential as removeHeldCredential } from "@/virtual-agents/credential-removal";
import { virtualAgentsEnabled } from "@/virtual-agents/settings";
import { liveModelRoutes } from "@/virtual-agents/store";
import { claudeTokenUsable } from "@/virtual-agents/views";
import { type ActionResult, runAction, text } from "@/web/action";

/**
 * Saving and deleting the signed-in person's own credentials. The owner is the session's identity, never a value
 * from the form. Neither action returns a value, and no action reads one.
 *
 * A GitHub token, a Jenkins API token and a Figma personal access token can be pasted, and a Claude token when any agent of theirs is on their own
 * licence: the Azure token cache and the Atlassian sign-in come from the virtual agent's own device-code logins, and
 * the gateway route has no model credential to paste at all.
 *
 * A CLAUDE.md and a git identity each have their own two actions, because they are written and reset rather than
 * pasted, in the Assistant's settings, and only exist for virtual agents.
 */

/** Every Assistant page, since each one renders the settings these change. */
function revalidate(): void {
  revalidatePath("/assistant", "layout");
}

const PASTEABLE = { github: "GitHub token", claude: "Claude token", jenkins: "Jenkins API token", figma: "Figma personal access token" } as const;

function isPasteable(kind: string): kind is keyof typeof PASTEABLE {
  return Object.hasOwn(PASTEABLE, kind);
}

export async function saveCredential(form: FormData): Promise<ActionResult<{ confirmation: string }>> {
  return await runAction<{ confirmation: string }>("save credential", async () => {
    const viewer = await requireViewer();
    const kind = text(form.get("kind"));
    if (!isPasteable(kind)) {
      return { ok: false, error: "only a GitHub token, a Claude token, a Jenkins API token or a Figma personal access token can be pasted here" };
    }
    // Asked of the agents rather than of the viewer: a pod boots on its row's route, so refusing by the route in the
    // session locks out anyone whose `AIGateway.User` app role changed after an agent of theirs was created.
    if (kind === "claude" && !claudeTokenUsable(viewer.modelRoute, await liveModelRoutes(prisma, viewer.oid))) {
      return { ok: false, error: "your virtual agents reach Claude through HMCTS, so they need no Claude token" };
    }
    if (kind === "github" && isShortLivedGithubToken(form.get("value"))) {
      return { ok: false, error: SHORT_LIVED_GITHUB_REFUSAL };
    }
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      return { ok: false, error: backend.reason };
    }
    await putCredential(prisma, backend.store, { actorOid: viewer.oid, ownerOid: viewer.oid, kind, value: form.get("value"), via: "web" });
    revalidate();
    return {
      ok: true,
      confirmation: `Your ${PASTEABLE[kind]} is stored. Your assistant uses it from its next start.`
    };
  });
}

export async function removeCredential(form: FormData): Promise<ActionResult> {
  return await runAction("delete credential", async () => {
    const viewer = await requireViewer();
    const kind = text(form.get("kind"));
    if (!isCredentialKind(kind)) {
      return { ok: false, error: "no credential was named" };
    }
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      return { ok: false, error: backend.reason };
    }
    await removeHeldCredential(prisma, backend.store, { actorOid: viewer.oid, ownerOid: viewer.oid, kind });
    revalidate();
    return { ok: true };
  });
}

const VIRTUAL_AGENTS_OFF: { ok: false; error: string } = { ok: false, error: "virtual agents are not available on this deployment" };

export async function saveClaudeMd(form: FormData): Promise<ActionResult<{ confirmation: string }>> {
  return await runAction<{ confirmation: string }>("save CLAUDE.md", async () => {
    if (!virtualAgentsEnabled()) {
      return VIRTUAL_AGENTS_OFF;
    }
    const viewer = await requireViewer();
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      return { ok: false, error: backend.reason };
    }
    await putCredential(prisma, backend.store, { actorOid: viewer.oid, ownerOid: viewer.oid, kind: "claude_md", value: form.get("value"), via: "web" });
    revalidate();
    return { ok: true, confirmation: "Your CLAUDE.md is saved. Each agent uses it from its next Claude start" };
  });
}

export async function resetClaudeMd(): Promise<ActionResult<{ confirmation: string }>> {
  return await runAction<{ confirmation: string }>("reset CLAUDE.md", async () => {
    if (!virtualAgentsEnabled()) {
      return VIRTUAL_AGENTS_OFF;
    }
    const viewer = await requireViewer();
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      return { ok: false, error: backend.reason };
    }
    await deleteCredential(prisma, backend.store, { actorOid: viewer.oid, ownerOid: viewer.oid, kind: "claude_md" });
    revalidate();
    return { ok: true, confirmation: "Your CLAUDE.md is back to the default" };
  });
}

export async function saveGitIdentity(form: FormData): Promise<ActionResult<{ confirmation: string }>> {
  return await runAction<{ confirmation: string }>("save git identity", async () => {
    if (!virtualAgentsEnabled()) {
      return VIRTUAL_AGENTS_OFF;
    }
    const viewer = await requireViewer();
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      return { ok: false, error: backend.reason };
    }
    const value = JSON.stringify({ name: text(form.get("name")), email: text(form.get("email")) });
    await putCredential(prisma, backend.store, { actorOid: viewer.oid, ownerOid: viewer.oid, kind: "git_identity", value, via: "web" });
    revalidate();
    return { ok: true, confirmation: "Your git identity is saved. Each agent uses it from its next Claude start" };
  });
}

export async function clearGitIdentity(): Promise<ActionResult<{ confirmation: string }>> {
  return await runAction<{ confirmation: string }>("clear git identity", async () => {
    if (!virtualAgentsEnabled()) {
      return VIRTUAL_AGENTS_OFF;
    }
    const viewer = await requireViewer();
    const backend = credentialBackend(prisma);
    if (!backend.available) {
      return { ok: false, error: backend.reason };
    }
    await deleteCredential(prisma, backend.store, { actorOid: viewer.oid, ownerOid: viewer.oid, kind: "git_identity" });
    revalidate();
    return { ok: true, confirmation: "Your virtual agents are back to the default git identity" };
  });
}
