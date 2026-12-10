import { HttpError, json, readJson } from "@/agent-api/http";
import { virtualRoute } from "@/agent-api/route";
import { podConversationId } from "@/feedback/scenario-pod";
import { requiredSessionSecret } from "@/feedback/scenario-run-store";
import { issueLines } from "@/feedback/schemas";
import { prisma } from "@/store/prisma";
import { podSetupOwner, podVerification } from "@/visual-regression/drafting-store";
import { verificationSetupBody } from "@/visual-regression/schemas";
import { currentSetup, saveSetup, secretList } from "@/visual-regression/setup-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { virtualAgentId: string; verificationId: string };

/** The verification, its current set-up and its secrets' names, those read from a Key Vault named again, for the pod drafting its set-up. */
export const GET = virtualRoute<Params>(async ({ virtualAgent, request, params }) => {
  const ownerOid = await podSetupOwner(prisma, virtualAgent, params.verificationId, podConversationId(request));
  const [verification, setup, secrets] = await Promise.all([
    podVerification(prisma, params.verificationId),
    currentSetup(prisma, ownerOid, params.verificationId),
    secretList(prisma, ownerOid, params.verificationId, requiredSessionSecret())
  ]);
  return json({
    verification,
    setup: setup === null ? null : { version: setup.version, saved_at: setup.savedAt, content: setup.setup },
    secret_names: secrets.map((secret) => secret.name),
    vault_secret_names: secrets.filter((secret) => secret.source !== null).map((secret) => secret.name)
  });
});

/** Saves the body as the set-up's next version, as the owner, refused whole with every problem, one to a line. */
export const PUT = virtualRoute<Params>(async ({ virtualAgent, request, params }) => {
  const ownerOid = await podSetupOwner(prisma, virtualAgent, params.verificationId, podConversationId(request));
  const parsed = verificationSetupBody.safeParse(await readJson(request));
  if (!parsed.success) {
    throw new HttpError(400, issueLines(parsed.error, 50).join("\n"));
  }
  const saved = await saveSetup(prisma, ownerOid, params.verificationId, parsed.data);
  return json({ version: saved.version });
});
