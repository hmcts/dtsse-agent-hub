import { HttpError } from "../agent-api/http.ts";
import { MAX_SECRETS_PER_PROJECT, openScenarioSecrets, sealScenarioSecrets } from "../feedback/scenario-secrets.ts";
import type { Database, Prisma, PrismaClient } from "../store/prisma.ts";
import { byCodePoint } from "../topics/slug.ts";
import { type VerificationSetup, verificationSetup } from "./setup.ts";
import { announceVerification, ownedVerification, teamVerification, type VerificationPerson } from "./store.ts";

/**
 * A verification's set-up, saved as numbered versions, and the secrets it names. The team reads the set-up and the
 * secrets' names; only the owner saves either, and nobody reads a secret's value back.
 */

export interface SetupView {
  version: number;
  setup: VerificationSetup;
  savedBy: VerificationPerson;
  savedAt: string;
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

/** Saves `setup` as the next version and makes it the one new runs use. Runs already started keep the version they started with. */
export async function saveSetup(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  setup: VerificationSetup,
  now: Date = new Date()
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
    await announceVerification(tx, verificationId);
  });
  const saved = await currentSetup(prisma, viewerOid, verificationId);
  if (saved === null) {
    throw new Error("the set-up just saved is not there");
  }
  return saved;
}

/** The names of the verification's secrets, in code-point order, which its team may see. */
export async function secretNames(db: Database, viewerOid: string, verificationId: string, sessionSecret: string): Promise<string[]> {
  await teamVerification(db, viewerOid, verificationId);
  const row = await db.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { secrets: true } });
  return Object.keys(await openScenarioSecrets(row.secrets, sessionSecret)).sort(byCodePoint);
}

/** The secrets' values, for the runner the orchestrator starts and nothing the browser reaches. */
export async function runSecrets(db: Database, verificationId: string, sessionSecret: string): Promise<Record<string, string>> {
  const row = await db.visualRegressionVerification.findUniqueOrThrow({ where: { id: verificationId }, select: { secrets: true } });
  return await openScenarioSecrets(row.secrets, sessionSecret);
}

async function changeSecrets(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  sessionSecret: string,
  change: (secrets: Record<string, string>) => void,
  now: Date
): Promise<string[]> {
  await ownedVerification(prisma, viewerOid, verificationId);
  return await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ secrets: string | null }[]>`
      SELECT secrets FROM visual_regression_verification WHERE id = ${verificationId}::uuid FOR UPDATE`;
    const secrets = await openScenarioSecrets(row?.secrets ?? null, sessionSecret);
    change(secrets);
    const names = Object.keys(secrets);
    const sealed = names.length === 0 ? null : await sealScenarioSecrets(secrets, sessionSecret);
    await tx.visualRegressionVerification.update({ where: { id: verificationId }, data: { secrets: sealed, updatedAt: now } });
    await announceVerification(tx, verificationId);
    return names.sort(byCodePoint);
  });
}

/** Sets one secret's value, adding it when it is new. */
export async function setSecret(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  secret: { name: string; value: string },
  sessionSecret: string,
  now: Date = new Date()
): Promise<string[]> {
  return await changeSecrets(
    prisma,
    viewerOid,
    verificationId,
    sessionSecret,
    (secrets) => {
      if (!Object.hasOwn(secrets, secret.name) && Object.keys(secrets).length >= MAX_SECRETS_PER_PROJECT) {
        throw new HttpError(409, `a verification holds at most ${MAX_SECRETS_PER_PROJECT} secrets`);
      }
      secrets[secret.name] = secret.value;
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
): Promise<string[]> {
  return await changeSecrets(
    prisma,
    viewerOid,
    verificationId,
    sessionSecret,
    (secrets) => {
      delete secrets[name];
    },
    now
  );
}
