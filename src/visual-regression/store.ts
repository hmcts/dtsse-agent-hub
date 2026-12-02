import { randomUUID } from "node:crypto";
import { visualRegressionMemberOids } from "../access/load.ts";
import { canChangeVisualRegression, type VisualRegressionAccess, visualRegressionAccess } from "../access/rules.ts";
import { HttpError } from "../agent-api/http.ts";
import { isUuid } from "../agents/ids.ts";
import { nameHasTerms } from "../assistant/search-store.ts";
import { SIDEBAR_LIMIT } from "../assistant/sidebar.ts";
import { notify } from "../realtime/notify.ts";
import { clientPrisma } from "../store/client-namespace.ts";
import type { Database, PrismaClient } from "../store/prisma.ts";
import { MAX_VERIFICATIONS_LISTED } from "./limits.ts";
import type { CreateVerificationInput, VerificationSettingsInput } from "./schemas.ts";
import { type ComparisonId, comparisonOf, isScope, type Scope } from "./verification.ts";

/**
 * Visual regression verifications and their teams: what the owner sets up and the team comes back to. Who may do what
 * is `src/access/rules.ts`; this applies it.
 */

export interface VerificationPerson {
  oid: string;
  name: string;
  email: string | null;
}

export interface VerificationView {
  id: string;
  name: string;
  owner: VerificationPerson;
  access: Exclude<VisualRegressionAccess, "none">;
  comparison: ComparisonId;
  /** Where runs check the new service: the verification's own address, or its comparison's default. */
  targetUrl: string;
  /** Whether `targetUrl` is the comparison's default rather than one the owner gave. */
  defaultTarget: boolean;
  scope: Scope;
  scopeValue: string | null;
  retentionDays: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  members: VerificationPerson[];
}

export interface VerificationSummary {
  id: string;
  name: string;
  owner: VerificationPerson;
  access: Exclude<VisualRegressionAccess, "none">;
  comparison: ComparisonId;
  scope: Scope;
  scopeValue: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A verification the viewer is on the team of, with what they are to it. */
export interface TeamVerification {
  verification: { id: string; name: string; ownerOid: string; archivedAt: Date | null };
  access: Exclude<VisualRegressionAccess, "none">;
  memberOids: string[];
}

/** A verification as the Assistant's sidebar lists it. */
export interface NavVerificationRow {
  id: string;
  name: string;
  pinnedAt: Date | null;
  lastActiveAt: Date;
  /** Whether the viewer may archive it (`canChangeVisualRegression`). */
  archivable: boolean;
}

export type VerificationMatchRow = Pick<NavVerificationRow, "id" | "name" | "lastActiveAt">;

const NOT_FOUND = "that verification is not there";
const OWNER_ONLY = "only the verification's owner can change it";
const ARCHIVED = "that verification is archived";

const PERSON = { select: { oid: true, name: true, email: true } } as const;

/** A stored comparison and scope, which the migration's checks keep to the lists in `verification.ts`. */
function stored(row: { comparison: string; scope: string }): { comparison: ComparisonId; defaultTargetUrl: string; scope: Scope } {
  const comparison = comparisonOf(row.comparison);
  if (comparison === undefined || !isScope(row.scope)) {
    throw new Error(`a verification holds a comparison or scope this build does not know: ${row.comparison}, ${row.scope}`);
  }
  return { comparison: comparison.id as ComparisonId, defaultTargetUrl: comparison.defaultTargetUrl, scope: row.scope };
}

async function announce(db: Database, verificationId: string, removedOids: readonly string[] = []): Promise<void> {
  await notify(db, { type: "visual_regression", verification_id: verificationId, removed_oids: [...removedOids] });
}

/** The verification when the viewer is on its team, or the 404 anyone else's is reported as. */
export async function teamVerification(db: Database, viewerOid: string, verificationId: string): Promise<TeamVerification> {
  const verification = isUuid(verificationId)
    ? await db.visualRegressionVerification.findUnique({ where: { id: verificationId }, select: { id: true, name: true, ownerOid: true, archivedAt: true } })
    : null;
  if (verification === null) {
    throw new HttpError(404, NOT_FOUND);
  }
  const memberOids = await visualRegressionMemberOids(db, verificationId);
  const access = visualRegressionAccess(viewerOid, verification, memberOids);
  if (access === "none") {
    throw new HttpError(404, NOT_FOUND);
  }
  return { verification, access, memberOids };
}

/** The verification when the viewer owns it and it is not archived, or why not. */
async function ownedVerification(db: Database, viewerOid: string, verificationId: string): Promise<TeamVerification> {
  const team = await teamVerification(db, viewerOid, verificationId);
  if (!canChangeVisualRegression(team.access)) {
    throw new HttpError(403, OWNER_ONLY);
  }
  if (team.verification.archivedAt !== null) {
    throw new HttpError(409, ARCHIVED);
  }
  return team;
}

/** Refuses a team that names someone the hub has never seen, or the owner. */
async function checkedMembers(db: Database, ownerOid: string, memberOids: readonly string[]): Promise<string[]> {
  const wanted = [...new Set(memberOids)];
  if (wanted.includes(ownerOid)) {
    throw new HttpError(400, "the verification's owner is on its team already");
  }
  const known = await db.user.count({ where: { oid: { in: wanted } } });
  if (known !== wanted.length) {
    throw new HttpError(400, "someone named has not used the hub yet, so cannot be added");
  }
  return wanted;
}

/** A new verification and its team, made at once by its owner. */
export async function createVerification(
  prisma: PrismaClient,
  ownerOid: string,
  input: CreateVerificationInput,
  now: Date = new Date()
): Promise<VerificationView> {
  const memberOids = await checkedMembers(prisma, ownerOid, input.memberOids);
  const id = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.visualRegressionVerification.create({
      data: {
        id,
        ownerOid,
        name: input.name,
        comparison: input.comparison,
        targetUrl: input.targetUrl,
        scope: input.scope,
        scopeValue: input.scopeValue,
        retentionDays: input.retentionDays,
        createdAt: now,
        updatedAt: now,
        members: { create: memberOids.map((memberOid) => ({ memberOid, addedByOid: ownerOid, createdAt: now })) }
      }
    });
    await announce(tx, id);
  });
  return await getVerification(prisma, ownerOid, id);
}

/** The verifications the viewer owns or is on the team of, most recently changed first; archived ones only when asked for. */
export async function listVerifications(
  db: Database,
  viewerOid: string,
  { includeArchived = false }: { includeArchived?: boolean } = {}
): Promise<VerificationSummary[]> {
  const rows = await db.visualRegressionVerification.findMany({
    where: {
      OR: [{ ownerOid: viewerOid }, { members: { some: { memberOid: viewerOid } } }],
      ...(includeArchived ? {} : { archivedAt: null })
    },
    select: {
      id: true,
      name: true,
      ownerOid: true,
      comparison: true,
      scope: true,
      scopeValue: true,
      archivedAt: true,
      createdAt: true,
      updatedAt: true,
      owner: PERSON,
      members: { where: { memberOid: viewerOid }, select: { memberOid: true } }
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: MAX_VERIFICATIONS_LISTED
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    owner: row.owner,
    access: visualRegressionAccess(
      viewerOid,
      row,
      row.members.map((member) => member.memberOid)
    ) as VerificationSummary["access"],
    comparison: stored(row).comparison,
    scope: stored(row).scope,
    scopeValue: row.scopeValue,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }));
}

/** Whether the viewer owns or is on the team of any verification that is not archived, for whether the sidebar marks its kinds. */
export async function hasVerifications(db: Database, viewerOid: string): Promise<boolean> {
  const row = await db.visualRegressionVerification.findFirst({
    where: { archivedAt: null, OR: [{ ownerOid: viewerOid }, { members: { some: { memberOid: viewerOid } } }] },
    select: { id: true }
  });
  return row !== null;
}

/** One verification as its team sees it: what it checks, and the team. */
export async function getVerification(db: Database, viewerOid: string, verificationId: string): Promise<VerificationView> {
  const { access } = await teamVerification(db, viewerOid, verificationId);
  const row = await db.visualRegressionVerification.findUniqueOrThrow({
    where: { id: verificationId },
    select: {
      id: true,
      name: true,
      comparison: true,
      targetUrl: true,
      scope: true,
      scopeValue: true,
      retentionDays: true,
      archivedAt: true,
      createdAt: true,
      updatedAt: true,
      owner: PERSON,
      members: { select: { member: PERSON }, orderBy: [{ createdAt: "asc" }, { memberOid: "asc" }] }
    }
  });
  const { comparison, defaultTargetUrl, scope } = stored(row);
  return {
    id: row.id,
    name: row.name,
    owner: row.owner,
    access,
    comparison,
    targetUrl: row.targetUrl ?? defaultTargetUrl,
    defaultTarget: row.targetUrl === null,
    scope,
    scopeValue: row.scopeValue,
    retentionDays: row.retentionDays,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    members: row.members.map((member) => member.member)
  };
}

/** Replaces the team with `memberOids`, keeping when each person still on it was first added. */
export async function setVerificationMembers(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  memberOids: readonly string[],
  now: Date = new Date()
): Promise<VerificationPerson[]> {
  const { verification } = await ownedVerification(prisma, viewerOid, verificationId);
  const wanted = await checkedMembers(prisma, verification.ownerOid, memberOids);
  await prisma.$transaction(async (tx) => {
    const removed = await tx.visualRegressionMember.findMany({ where: { verificationId, memberOid: { notIn: wanted } }, select: { memberOid: true } });
    await tx.visualRegressionMember.deleteMany({ where: { verificationId, memberOid: { notIn: wanted } } });
    await tx.visualRegressionMember.createMany({
      data: wanted.map((memberOid) => ({ verificationId, memberOid, addedByOid: viewerOid, createdAt: now })),
      skipDuplicates: true
    });
    await tx.visualRegressionVerification.update({ where: { id: verificationId }, data: { updatedAt: now } });
    await announce(
      tx,
      verificationId,
      removed.map((member) => member.memberOid)
    );
  });
  return (await getVerification(prisma, viewerOid, verificationId)).members;
}

/** Renames the verification, or changes where and how much it checks and how long its runs are kept. */
export async function updateVerificationSettings(
  prisma: PrismaClient,
  viewerOid: string,
  verificationId: string,
  input: VerificationSettingsInput,
  now: Date = new Date()
): Promise<VerificationView> {
  await ownedVerification(prisma, viewerOid, verificationId);
  await prisma.$transaction(async (tx) => {
    await tx.visualRegressionVerification.update({
      where: { id: verificationId },
      data: {
        name: input.name,
        targetUrl: input.targetUrl,
        scope: input.scope,
        scopeValue: input.scopeValue,
        retentionDays: input.retentionDays,
        updatedAt: now
      }
    });
    await announce(tx, verificationId);
  });
  return await getVerification(prisma, viewerOid, verificationId);
}

/** Archives the verification: it leaves every list, and the sweep deletes it once it has been archived for `ARCHIVED_VERIFICATION_DAYS`. */
export async function archiveVerification(prisma: PrismaClient, viewerOid: string, verificationId: string, now: Date = new Date()): Promise<void> {
  await ownedVerification(prisma, viewerOid, verificationId);
  await prisma.$transaction(async (tx) => {
    await tx.visualRegressionVerification.update({ where: { id: verificationId }, data: { archivedAt: now, updatedAt: now } });
    await announce(tx, verificationId);
  });
}

/**
 * Pins the verification in the viewer's own sidebar, or unpins it; any of its team may, and nobody else sees it.
 * Pinning one already pinned keeps when it was first pinned. No NOTIFY: nobody else's sidebar changes.
 */
export async function pinVerification(prisma: PrismaClient, viewerOid: string, verificationId: string, pinned: unknown, now: Date = new Date()): Promise<void> {
  if (typeof pinned !== "boolean") {
    throw new HttpError(400, "say whether the verification is pinned");
  }
  await teamVerification(prisma, viewerOid, verificationId);
  const key = { verificationId_personOid: { verificationId, personOid: viewerOid } };
  const current = await prisma.visualRegressionPerson.findUnique({ where: key, select: { pinnedAt: true } });
  if ((current?.pinnedAt != null) === pinned) {
    return;
  }
  const pinnedAt = pinned ? now : null;
  await prisma.visualRegressionPerson.upsert({ where: key, create: { verificationId, personOid: viewerOid, pinnedAt }, update: { pinnedAt } });
}

function onTeam(viewerOid: string) {
  return clientPrisma().sql`v.archived_at IS NULL
    AND (v.owner_oid = ${viewerOid} OR EXISTS (SELECT 1 FROM visual_regression_member m WHERE m.verification_id = v.id AND m.member_oid = ${viewerOid}))`;
}

/** The viewer's verifications for the sidebar: pinned ones first, so the limit never drops a pin, then by when each last changed. */
export async function navVerifications(db: Database, viewerOid: string): Promise<NavVerificationRow[]> {
  const rows = await db.$queryRaw<{ id: string; name: string; ownerOid: string; pinnedAt: Date | null; lastActiveAt: Date }[]>`
    SELECT v.id::text AS id,
           v.name,
           v.owner_oid AS "ownerOid",
           s.pinned_at AS "pinnedAt",
           v.updated_at AS "lastActiveAt"
      FROM visual_regression_verification v
      LEFT JOIN visual_regression_person s ON s.verification_id = v.id AND s.person_oid = ${viewerOid}
     WHERE ${onTeam(viewerOid)}
     ORDER BY s.pinned_at IS NULL, v.updated_at DESC, v.id
     LIMIT ${SIDEBAR_LIMIT}
  `;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    pinnedAt: row.pinnedAt,
    lastActiveAt: row.lastActiveAt,
    // Every row is one the viewer is on the team of, so a member row of their own stands for the rest.
    archivable: canChangeVisualRegression(visualRegressionAccess(viewerOid, row, [viewerOid]))
  }));
}

/** Up to `limit` of the verifications `navVerifications` lists whose name holds every one of `terms`, which are lower-case already. */
export async function searchVerifications(db: Database, viewerOid: string, terms: readonly string[], limit: number): Promise<VerificationMatchRow[]> {
  if (terms.length === 0) {
    return [];
  }
  return await db.$queryRaw<VerificationMatchRow[]>`
    SELECT v.id::text AS id, v.name, v.updated_at AS "lastActiveAt"
      FROM visual_regression_verification v
     WHERE ${onTeam(viewerOid)}
       AND ${nameHasTerms("v.name", terms)}
     ORDER BY v.updated_at DESC, v.id
     LIMIT ${limit}
  `;
}
