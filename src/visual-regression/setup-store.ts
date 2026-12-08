import { canChangeVisualRegression } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { MAX_SECRETS_PER_PROJECT, openScenarioSecrets, sealScenarioSecrets } from "../feedback/scenario-secrets.ts";
import { clientPrisma } from "../store/client-namespace.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import { byCodePoint } from "../topics/slug.ts";
import { type VerificationSetup, verificationSetup } from "./setup.ts";
import { announceVerification, ownedVerification, teamVerification, type VerificationPerson } from "./store.ts";
import { type Environment, offering, storedVaultSecrets, type VaultSecretInput, type VaultSecretRef, vaultOffer } from "./vault-secrets.ts";

/**
 * A verification's set-up, saved as numbered versions, and the secrets it names. The team reads the set-up and the
 * secrets' names; only the owner saves either, and nobody reads a secret's value back.
 *
 * The owner's Assistant saves a draft rather than a version: one at a time, which no run uses until the owner reviews
 * it on the Set-up tab and saves it, or discards it.
 *
 * A secret is either a value the owner pasted, sealed, or a reference to a Key Vault secret the hub reads when a run
 * starts (`vault-secrets.ts`). The two share one set of names, so saving either kind under a name replaces the other.
 */

/** One of a verification's secrets as its team sees it: its name, and the vault secret it reads, if it reads one. */
export interface SecretView {
  name: string;
  source: VaultSecretRef | null;
}

export interface SetupView {
  version: number;
  setup: VerificationSetup;
  savedBy: VerificationPerson;
  savedAt: string;
}

/** The set-up the owner's Assistant last drafted, with when it saved it and the conversation it was saved from. */
export interface SetupDraftView {
  setup: VerificationSetup;
  savedAt: string;
  conversationId: string | null;
}

const PERSON = { select: { oid: true, name: true, email: true } } as const;

/** A stored set-up, which was checked when it was saved; one this build cannot read is a fault, not the viewer's problem. */
function storedSetup(content: unknown): VerificationSetup {
  const parsed = verificationSetup.safeParse(content);
  if (!parsed.success) {
    throw new Error(`a verification holds a set-up this build cannot read: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** The set-up new runs use, or null until the owner first saves one. */
export async function currentSetup(db: Database, viewerOid: string, verificationId: string): Promise<SetupView | null> {
  await teamVerification(db, viewerOid, verificationId);
  const row = await db.visualRegressionVerification.findUniqueOrThrow({
    where: { id: verificationId },
    select: { setup: { select: { version: true, content: true, createdAt: true, savedBy: PERSON } } }
  });
  if (row.setup === null) {
    return null;
  }
  return { version: row.setup.version, setup: storedSetup(row.setup.content), savedBy: row.setup.savedBy, savedAt: row.setup.createdAt.toISOString() };
}

/** One saved version, for a run's page to say what it ran. */
export async function setupVersion(db: Database, viewerOid: string, verificationId: string, version: number): Promise<SetupView> {
  await teamVerification(db, viewerOid, verificationId);
  const row = await db.visualRegressionSetup.findUnique({
    where: { verificationId_version: { verificationId, version } },
    select: { version: true, content: true, createdAt: true, savedBy: PERSON }
  });
  if (row === null) {
    throw new HttpError(404, "that version of the set-up is not there");
  }
  return { version: row.version, setup: storedSetup(row.content), savedBy: row.savedBy, savedAt: row.createdAt.toISOString() };
}

/**
 * Saves `setup` as the next version and makes it the one new runs use. Runs already started keep the version they
 * started with. `fromDraft` is when the draft the owner reviewed was saved, which this save settles: that draft is
 * cleared, and one the Assistant saved since is kept for the owner to see.
 */
export async function saveSetup(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  setup: VerificationSetup,
  now: Date = new Date(),
  fromDraft: Date | null = null
): Promise<SetupView> {
  await ownedVerification(prisma, viewerOid, verificationId);
  await prisma.$transaction(async (tx) => {
    // Locks the verification's row, so two saves at once take the next two versions rather than the same one.
    await tx.$queryRaw`SELECT 1 FROM visual_regression_verification WHERE id = ${verificationId}::uuid FOR UPDATE`;
    const latest = await tx.visualRegressionSetup.aggregate({ where: { verificationId }, _max: { version: true } });
    const version = (latest._max.version ?? 0) + 1;
    await tx.visualRegressionSetup.create({
      data: { verificationId, version, content: setup as Prisma.InputJsonValue, savedByOid: viewerOid, createdAt: now }
    });
    await tx.visualRegressionVerification.update({ where: { id: verificationId }, data: { setupVersion: version, updatedAt: now } });
    if (fromDraft !== null) {
      await tx.visualRegressionVerification.updateMany({
        where: { id: verificationId, setupDraftSavedAt: fromDraft },
        data: { setupDraft: clientPrisma().DbNull, setupDraftSavedAt: null, setupDraftConversationId: null }
      });
    }
    await announceVerification(tx, verificationId);
  });
  const saved = await currentSetup(prisma, viewerOid, verificationId);
  if (saved === null) {
    throw new Error("the set-up just saved is not there");
  }
  return saved;
}

/**
 * The set-up the Assistant last drafted, for its owner alone, or null when there is none to review. An archived
 * verification has none, since nothing can be saved on it, rather than refusing the read its pages make.
 */
export async function setupDraft(db: Database, viewerOid: string, verificationId: string): Promise<SetupDraftView | null> {
  const { verification, access } = await teamVerification(db, viewerOid, verificationId);
  if (!canChangeVisualRegression(access)) {
    throw new HttpError(403, "only the verification's owner reviews its draft");
  }
  return verification.archivedAt === null ? await draftOf(db, verificationId) : null;
}

async function draftOf(db: Database, verificationId: string): Promise<SetupDraftView | null> {
  const row = await db.visualRegressionVerification.findUniqueOrThrow({
    where: { id: verificationId },
    select: { setupDraft: true, setupDraftSavedAt: true, setupDraftConversationId: true }
  });
  if (row.setupDraft === null || row.setupDraftSavedAt === null) {
    return null;
  }
  return { setup: storedSetup(row.setupDraft), savedAt: row.setupDraftSavedAt.toISOString(), conversationId: row.setupDraftConversationId };
}

/**
 * Saves `setup` as the verification's draft, replacing any before it, from the conversation the owner started to draft
 * it. Nothing a run uses changes: the owner reviews the draft and saves it as a version.
 */
export async function saveSetupDraft(
  prisma: PrismaClient,
  ownerOid: string,
  verificationId: string,
  setup: VerificationSetup,
  conversationId: string,
  now: Date = new Date()
): Promise<SetupDraftView> {
  await ownedVerification(prisma, ownerOid, verificationId);
  await prisma.$transaction(async (tx) => {
    await tx.visualRegressionVerification.update({
      where: { id: verificationId },
      data: { setupDraft: setup as Prisma.InputJsonValue, setupDraftSavedAt: now, setupDraftConversationId: conversationId, updatedAt: now }
    });
    await announceVerification(tx, verificationId);
  });
  const saved = await draftOf(prisma, verificationId);
  if (saved === null) {
    throw new Error("the draft just saved is not there");
  }
  return saved;
}

/** Discards the draft saved at `savedAt`; a newer one the Assistant has saved since is kept. */
export async function discardSetupDraft(prisma: PrismaClient, viewerOid: string, verificationId: string, savedAt: Date, now: Date = new Date()): Promise<void> {
  await ownedVerification(prisma, viewerOid, verificationId);
  await prisma.$transaction(async (tx) => {
    const cleared = await tx.visualRegressionVerification.updateMany({
      where: { id: verificationId, setupDraftSavedAt: savedAt },
      data: { setupDraft: clientPrisma().DbNull, setupDraftSavedAt: null, setupDraftConversationId: null, updatedAt: now }
    });
    if (cleared.count > 0) {
      await announceVerification(tx, verificationId);
    }
  });
}

/** The verification's secrets, in code-point order of name, as its team may see them. */
export async function secretList(db: Database, viewerOid: string, verificationId: string, sessionSecret: string): Promise<SecretView[]> {
  await teamVerification(db, viewerOid, verificationId);
  const row = await db.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { secrets: true, vaultSecrets: true } });
  return viewsOf(await openScenarioSecrets(row.secrets, sessionSecret), storedVaultSecrets(row.vaultSecrets));
}

/** The names of the verification's secrets, in code-point order, which its team may see. */
export async function secretNames(db: Database, viewerOid: string, verificationId: string, sessionSecret: string): Promise<string[]> {
  return (await secretList(db, viewerOid, verificationId, sessionSecret)).map((secret) => secret.name);
}

/**
 * The pasted secrets' values and the vault secrets' references, for the runner the orchestrator starts and nothing the
 * browser reaches. The run's spec reads the vault secrets, once it has checked the verification may use them.
 */
export async function runSecrets(
  db: Database,
  verificationId: string,
  sessionSecret: string
): Promise<{ values: Record<string, string>; vault: Record<string, VaultSecretRef>; signInOrigins: string[] }> {
  const row = await db.visualRegressionVerification.findUniqueOrThrow({
    where: { id: verificationId },
    select: { secrets: true, vaultSecrets: true, signInOrigins: true }
  });
  return { values: await openScenarioSecrets(row.secrets, sessionSecret), vault: storedVaultSecrets(row.vaultSecrets), signInOrigins: row.signInOrigins };
}

function viewsOf(values: Readonly<Record<string, string>>, vault: Readonly<Record<string, VaultSecretRef>>): SecretView[] {
  const names = [...new Set([...Object.keys(values), ...Object.keys(vault)])].sort(byCodePoint);
  return names.map((name) => ({ name, source: vault[name] ?? null }));
}

async function changeSecrets(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  sessionSecret: string,
  change: (values: Record<string, string>, vault: Record<string, VaultSecretRef>) => void,
  now: Date
): Promise<SecretView[]> {
  await ownedVerification(prisma, viewerOid, verificationId);
  return await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ secrets: string | null; vault_secrets: unknown }[]>`
      SELECT secrets, vault_secrets FROM visual_regression_verification WHERE id = ${verificationId}::uuid FOR UPDATE`;
    const values = await openScenarioSecrets(row?.secrets ?? null, sessionSecret);
    const vault = storedVaultSecrets(row?.vault_secrets);
    change(values, vault);
    const sealed = Object.keys(values).length === 0 ? null : await sealScenarioSecrets(values, sessionSecret);
    await tx.visualRegressionVerification.update({
      where: { id: verificationId },
      data: { secrets: sealed, vaultSecrets: vault as Prisma.InputJsonValue, updatedAt: now }
    });
    await announceVerification(tx, verificationId);
    return viewsOf(values, vault);
  });
}

function checkRoom(values: Readonly<Record<string, string>>, vault: Readonly<Record<string, VaultSecretRef>>, name: string): void {
  const names = new Set([...Object.keys(values), ...Object.keys(vault)]);
  if (!names.has(name) && names.size >= MAX_SECRETS_PER_PROJECT) {
    throw new HttpError(409, `a verification holds at most ${MAX_SECRETS_PER_PROJECT} secrets`);
  }
}

/** Sets one secret's value, adding it when it is new. */
export async function setSecret(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  secret: { name: string; value: string },
  sessionSecret: string,
  now: Date = new Date()
): Promise<SecretView[]> {
  return await changeSecrets(
    prisma,
    viewerOid,
    verificationId,
    sessionSecret,
    (values, vault) => {
      checkRoom(values, vault, secret.name);
      delete vault[secret.name];
      values[secret.name] = secret.value;
    },
    now
  );
}

/** Makes one secret read a Key Vault secret, which has to be one `VISUAL_REGRESSION_VAULT_SECRETS` offers, adding it when it is new. */
export async function setVaultSecret(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  secret: VaultSecretInput,
  sessionSecret: string,
  env: Environment = process.env,
  now: Date = new Date()
): Promise<SecretView[]> {
  const offer = vaultOffer(env);
  if (!offer.ok) {
    throw new HttpError(503, `this hub cannot read Key Vault secrets for now: ${offer.error}`);
  }
  const ref = { vault: secret.vault, secret: secret.secret };
  if (offering(offer.entries, ref) === undefined) {
    throw new HttpError(400, `this hub is not set up to read ${ref.vault}/${ref.secret}`);
  }
  return await changeSecrets(
    prisma,
    viewerOid,
    verificationId,
    sessionSecret,
    (values, vault) => {
      checkRoom(values, vault, secret.name);
      delete values[secret.name];
      vault[secret.name] = ref;
    },
    now
  );
}

/** Removes one secret; removing one that is not there changes nothing. */
export async function clearSecret(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  name: string,
  sessionSecret: string,
  now: Date = new Date()
): Promise<SecretView[]> {
  return await changeSecrets(
    prisma,
    viewerOid,
    verificationId,
    sessionSecret,
    (values, vault) => {
      delete values[name];
      delete vault[name];
    },
    now
  );
}
