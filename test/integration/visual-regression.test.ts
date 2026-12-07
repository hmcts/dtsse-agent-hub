import { beforeEach, describe, expect, it } from "vitest";
import { visualRegressionTeam } from "../../src/access/load.ts";
import { HttpError } from "../../src/agent-api/http.ts";
import { decodeEvent, HUB_CHANNEL } from "../../src/realtime/events.ts";
import { byCodePoint } from "../../src/topics/slug.ts";
import type { CreateVerificationInput } from "../../src/visual-regression/schemas.ts";
import {
  archiveVerification,
  createVerification,
  getVerification,
  hasVerifications,
  listVerifications,
  navVerifications,
  pinVerification,
  searchVerifications,
  setVerificationMembers,
  updateVerificationSettings
} from "../../src/visual-regression/store.ts";
import { sweepVisualRegression } from "../../src/visual-regression/sweep.ts";
import { connect, insertUser, person, prisma, resetDatabase } from "./database.ts";

/**
 * Visual regression verifications through Postgres. Alice owns the verification and Bob is on its team. Carol is
 * signed in but nobody to it, and there is no link that would make her anything.
 */

const ALICE = person("alice");
const BOB = person("bob");
const CAROL = person("carol");

const PIP = "https://pip-frontend.test.platform.hmcts.net";
const CATH = "https://cath.aat.platform.hmcts.net";
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await resetDatabase();
  for (const who of [ALICE, BOB, CAROL]) {
    await insertUser(who);
  }
});

function input(overrides: Partial<CreateVerificationInput> = {}): CreateVerificationInput {
  return {
    name: "CaTH release 4",
    referenceUrl: PIP,
    targetUrl: CATH,
    scope: "all",
    scopeValue: null,
    signInOrigins: [],
    memberOids: [BOB.oid],
    retentionDays: 30,
    ...overrides
  };
}

async function refusal(work: Promise<unknown>): Promise<number> {
  try {
    await work;
  } catch (error) {
    if (error instanceof HttpError) {
      return error.status;
    }
    throw error;
  }
  throw new Error("expected a refusal");
}

/** The `visual_regression` events `act` sent, heard on the hub's channel. */
async function announcements(act: () => Promise<unknown>): Promise<{ verification_id: string; removed_oids: string[] }[]> {
  const listener = await connect();
  try {
    const heard: { verification_id: string; removed_oids: string[] }[] = [];
    listener.on("notification", (notification) => {
      const event = decodeEvent(notification.payload);
      if (event?.type === "visual_regression") {
        heard.push({ verification_id: event.verification_id, removed_oids: event.removed_oids });
      }
    });
    await listener.query(`LISTEN ${HUB_CHANNEL}`);
    await act();
    await listener.query("SELECT 1");
    return heard;
  } finally {
    await listener.end();
  }
}

/** The ids of the `visual_regression` events `act` sent. */
async function announced(act: () => Promise<unknown>): Promise<string[]> {
  return (await announcements(act)).map((event) => event.verification_id);
}

describe("visual regression verifications", () => {
  it("should make a verification of two services with its team", async () => {
    // Act
    const made = await createVerification(prisma, ALICE.oid, input());

    // Assert
    expect(made).toMatchObject({
      name: "CaTH release 4",
      access: "owner",
      referenceUrl: PIP,
      targetUrl: CATH,
      scope: "all",
      scopeValue: null,
      signInOrigins: [],
      retentionDays: 30,
      archivedAt: null,
      owner: { oid: ALICE.oid },
      members: [{ oid: BOB.oid }]
    });
  });

  it("should announce a new verification", async () => {
    // Act
    let id = "";
    const heard = await announced(async () => {
      id = (await createVerification(prisma, ALICE.oid, input())).id;
    });

    // Assert
    expect(heard).toEqual([id]);
  });

  it("should list a verification to its owner and its team and to nobody else", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input({ scope: "list-type", scopeValue: "CIVIL_DAILY_CAUSE_LIST" }));

    // Act
    const [alice, bob, carol] = await Promise.all([
      listVerifications(prisma, ALICE.oid),
      listVerifications(prisma, BOB.oid),
      listVerifications(prisma, CAROL.oid)
    ]);

    // Assert
    expect(alice).toMatchObject([{ id: made.id, access: "owner", scope: "list-type", scopeValue: "CIVIL_DAILY_CAUSE_LIST" }]);
    expect(bob).toMatchObject([{ id: made.id, access: "member", owner: { oid: ALICE.oid } }]);
    expect(carol).toEqual([]);
    expect(await hasVerifications(prisma, CAROL.oid)).toBe(false);
    expect(await hasVerifications(prisma, BOB.oid)).toBe(true);
  });

  it("should answer anyone off the team as if the verification were not there", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input());

    // Act and assert
    expect(await refusal(getVerification(prisma, CAROL.oid, made.id))).toBe(404);
    expect(await refusal(getVerification(prisma, ALICE.oid, "not-a-uuid"))).toBe(404);
    expect(await refusal(pinVerification(prisma, CAROL.oid, made.id, true))).toBe(404);
    expect(await refusal(archiveVerification(prisma, CAROL.oid, made.id))).toBe(404);
  });

  it("should let only the owner change the settings, the team or archive it", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input());
    const settings = { name: "Renamed", referenceUrl: PIP, targetUrl: CATH, scope: "all" as const, scopeValue: null, signInOrigins: [], retentionDays: 30 };

    // Act and assert
    expect(await refusal(updateVerificationSettings(prisma, BOB.oid, made.id, settings))).toBe(403);
    expect(await refusal(setVerificationMembers(prisma, BOB.oid, made.id, []))).toBe(403);
    expect(await refusal(archiveVerification(prisma, BOB.oid, made.id))).toBe(403);
    expect((await getVerification(prisma, ALICE.oid, made.id)).name).toBe("CaTH release 4");
  });

  it("should change what it checks and where, and announce the change", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input());

    // Act
    let changed = await getVerification(prisma, ALICE.oid, made.id);
    const heard = await announced(async () => {
      changed = await updateVerificationSettings(prisma, ALICE.oid, made.id, {
        name: "PR 812",
        referenceUrl: PIP,
        targetUrl: "https://cath-pr-812.preview.platform.hmcts.net",
        scope: "ticket",
        scopeValue: "812",
        signInOrigins: ["https://idam-web-public.aat.platform.hmcts.net"],
        retentionDays: 7
      });
    });

    // Assert
    expect(changed).toMatchObject({
      name: "PR 812",
      targetUrl: "https://cath-pr-812.preview.platform.hmcts.net",
      scope: "ticket",
      scopeValue: "812",
      signInOrigins: ["https://idam-web-public.aat.platform.hmcts.net"],
      retentionDays: 7
    });
    expect(heard).toEqual([made.id]);
  });

  it("should replace the team, refusing the owner and anyone the hub has never seen", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input());

    // Act
    const members = await setVerificationMembers(prisma, ALICE.oid, made.id, [CAROL.oid]);

    // Assert
    expect(members.map((member) => member.oid)).toEqual([CAROL.oid]);
    expect(await refusal(getVerification(prisma, BOB.oid, made.id))).toBe(404);
    expect(await visualRegressionTeam(prisma, made.id)).toEqual({ ownerOid: ALICE.oid, memberOids: [CAROL.oid] });
    expect(await refusal(setVerificationMembers(prisma, ALICE.oid, made.id, [ALICE.oid]))).toBe(400);
    expect(await refusal(setVerificationMembers(prisma, ALICE.oid, made.id, ["never-signed-in"]))).toBe(400);
    expect(await refusal(createVerification(prisma, ALICE.oid, input({ memberOids: ["never-signed-in"] })))).toBe(400);
  });

  it("should name the people a team change took off it, so their sidebars hear of it", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input());

    // Act
    const heard = await announcements(() => setVerificationMembers(prisma, ALICE.oid, made.id, [CAROL.oid]));

    // Assert
    expect(heard).toEqual([{ verification_id: made.id, removed_oids: [BOB.oid] }]);
  });

  it("should list the most recently changed verification first", async () => {
    // Arrange
    const older = await createVerification(prisma, ALICE.oid, input({ name: "Older" }), new Date("2026-12-01T09:00:00Z"));
    const newer = await createVerification(prisma, ALICE.oid, input({ name: "Newer" }), new Date("2026-12-02T09:00:00Z"));
    await setVerificationMembers(prisma, ALICE.oid, older.id, [], new Date("2026-12-03T09:00:00Z"));

    // Act
    const listed = await listVerifications(prisma, ALICE.oid);

    // Assert
    expect(listed.map((row) => row.id)).toEqual([older.id, newer.id]);
  });

  it("should take an archived verification out of every list but the archived one, and refuse to change it", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input());

    // Act
    const heard = await announced(() => archiveVerification(prisma, ALICE.oid, made.id));

    // Assert
    expect(heard).toEqual([made.id]);
    expect(await listVerifications(prisma, BOB.oid)).toEqual([]);
    expect(await listVerifications(prisma, BOB.oid, { includeArchived: true })).toMatchObject([{ id: made.id }]);
    expect(await navVerifications(prisma, ALICE.oid)).toEqual([]);
    expect(await searchVerifications(prisma, ALICE.oid, ["cath"], 10)).toEqual([]);
    expect(await refusal(archiveVerification(prisma, ALICE.oid, made.id))).toBe(409);
  });
});

describe("the sidebar's verifications", () => {
  it("should list the viewer's verifications, pinned ones first, saying which they may archive", async () => {
    // Arrange
    const older = await createVerification(prisma, ALICE.oid, input({ name: "Older" }), new Date("2026-12-01T09:00:00Z"));
    const newer = await createVerification(prisma, ALICE.oid, input({ name: "Newer" }), new Date("2026-12-02T09:00:00Z"));
    await pinVerification(prisma, BOB.oid, older.id, true);

    // Act
    const [alice, bob, carol] = await Promise.all([
      navVerifications(prisma, ALICE.oid),
      navVerifications(prisma, BOB.oid),
      navVerifications(prisma, CAROL.oid)
    ]);

    // Assert
    expect(alice.map((row) => [row.name, row.archivable, row.pinnedAt === null])).toEqual([
      ["Newer", true, true],
      ["Older", true, true]
    ]);
    expect(bob.map((row) => [row.id, row.archivable, row.pinnedAt === null])).toEqual([
      [older.id, false, false],
      [newer.id, false, true]
    ]);
    expect(carol).toEqual([]);
  });

  it("should keep when it was first pinned, and unpin it", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input());
    await pinVerification(prisma, ALICE.oid, made.id, true, new Date("2026-12-01T09:00:00Z"));

    // Act
    await pinVerification(prisma, ALICE.oid, made.id, true, new Date("2026-12-02T09:00:00Z"));
    const pinned = await navVerifications(prisma, ALICE.oid);
    await pinVerification(prisma, ALICE.oid, made.id, false);
    const unpinned = await navVerifications(prisma, ALICE.oid);

    // Assert
    expect(pinned[0]?.pinnedAt?.toISOString()).toBe("2026-12-01T09:00:00.000Z");
    expect(unpinned[0]?.pinnedAt).toBeNull();
    expect(await refusal(pinVerification(prisma, ALICE.oid, made.id, "yes"))).toBe(400);
  });

  it("should find the viewer's verifications whose name holds every term", async () => {
    // Arrange
    const made = await createVerification(prisma, ALICE.oid, input({ name: "CaTH release 4" }));
    await createVerification(prisma, ALICE.oid, input({ name: "Lists only" }));

    // Act
    const found = await searchVerifications(prisma, BOB.oid, ["cath", "release"], 10);

    // Assert
    expect(found.map((row) => row.id)).toEqual([made.id]);
    expect(await searchVerifications(prisma, CAROL.oid, ["cath"], 10)).toEqual([]);
    expect(await searchVerifications(prisma, BOB.oid, [], 10)).toEqual([]);
  });
});

describe("sweepVisualRegression", () => {
  it("should delete verifications archived longer ago than the archive period, and keep the rest", async () => {
    // Arrange
    const now = new Date("2026-12-20T09:00:00Z");
    const old = await createVerification(prisma, ALICE.oid, input({ name: "Old" }));
    const recent = await createVerification(prisma, ALICE.oid, input({ name: "Recent" }));
    const live = await createVerification(prisma, ALICE.oid, input({ name: "Live" }));
    await archiveVerification(prisma, ALICE.oid, old.id, new Date(now.getTime() - 8 * DAY_MS));
    await archiveVerification(prisma, ALICE.oid, recent.id, new Date(now.getTime() - 6 * DAY_MS));

    // Act
    const deleted = await sweepVisualRegression(prisma, { now });

    // Assert
    expect(deleted).toBe(1);
    const left = await listVerifications(prisma, ALICE.oid, { includeArchived: true });
    expect(left.map((row) => row.id).sort(byCodePoint)).toEqual([recent.id, live.id].sort(byCodePoint));
    expect(await prisma.visualRegressionMember.count({ where: { verificationId: old.id } })).toBe(0);
  });
});
