import { describe, expect, it } from "vitest";
import { POD_SCENARIO_GRANT_MS } from "../../src/access/rules.ts";
import { HttpError } from "../../src/agent-api/http.ts";
import * as setupRoute from "../../src/app/api/virtual/[virtualAgentId]/visual-regression/[verificationId]/setup/route.ts";
import { podSetupOwner, recordDrafting } from "../../src/visual-regression/drafting-store.ts";
import { currentSetup, setSecret } from "../../src/visual-regression/setup-store.ts";
import { archiveVerification, createVerification } from "../../src/visual-regression/store.ts";
import { insertUser, prisma } from "./database.ts";
import { ALICE, BOB, CAROL, pod, SECRET, started, virtualAgentSuite } from "./virtual-agent-suite.ts";

/**
 * A conversation Alice started to draft her verification's set-up, and what its pod may do through the virtual routes.
 * Bob is on the verification's team with a pod of his own, and Carol is nobody to it.
 */

const SETUP = { pages: [{ id: "home", description: "The start page", reference: "/", target: "/" }] };

virtualAgentSuite();

async function setUp() {
  const alice = await started(ALICE, "alice-pod");
  await insertUser(BOB);
  await insertUser(CAROL);
  const verification = await createVerification(prisma, ALICE.oid, {
    name: "CaTH release 4",
    referenceUrl: "https://pip-frontend.test.platform.hmcts.net",
    targetUrl: "https://cath.aat.platform.hmcts.net",
    scope: "all",
    scopeValue: null,
    signInOrigins: [],
    memberOids: [BOB.oid],
    retentionDays: 30
  });
  return { alice, verificationId: verification.id };
}

async function conversationOf(ownerOid: string, virtualAgentId: string): Promise<string> {
  return (await prisma.assistantConversation.create({ data: { ownerOid, virtualAgentId, title: "Draft set-up" }, select: { id: true } })).id;
}

async function drafting(alice: { id: string }, verificationId: string): Promise<string> {
  const conversation = await conversationOf(ALICE.oid, alice.id);
  await recordDrafting(prisma, ALICE.oid, verificationId, conversation);
  return conversation;
}

async function status(work: Promise<unknown>): Promise<number | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof HttpError ? error.status : -1;
  }
}

const virtualAgent = (agent: { id: string }) => ({ id: agent.id, ownerOid: ALICE.oid });

function call(method: "GET" | "PUT", agent: { id: string; token: string }, verificationId: string, conversationId: string | undefined, body?: unknown) {
  return pod(
    method === "GET" ? setupRoute.GET : setupRoute.PUT,
    agent.token,
    `/api/virtual/${agent.id}/visual-regression/${verificationId}/setup`,
    { virtualAgentId: agent.id, verificationId },
    method,
    body,
    conversationId === undefined ? {} : { "x-agent-hub-conversation": conversationId }
  );
}

describe("recording a drafting", () => {
  it("should let the owner alone record one, for a conversation of their own", async () => {
    // Arrange
    const { alice, verificationId } = await setUp();
    const conversation = await conversationOf(ALICE.oid, alice.id);

    // Act
    const refused = [
      await status(recordDrafting(prisma, BOB.oid, verificationId, conversation)),
      await status(recordDrafting(prisma, CAROL.oid, verificationId, conversation)),
      await status(recordDrafting(prisma, ALICE.oid, verificationId, "7a8b9c0d-0000-4000-8000-000000000009"))
    ];
    await recordDrafting(prisma, ALICE.oid, verificationId, conversation);

    // Assert
    expect(refused).toEqual([403, 404, 404]);
    expect(await prisma.visualRegressionDrafting.count()).toBe(1);
  });

  it("should go with its conversation", async () => {
    const { alice, verificationId } = await setUp();
    const conversation = await drafting(alice, verificationId);

    await prisma.assistantConversation.delete({ where: { id: conversation } });

    expect(await prisma.visualRegressionDrafting.count()).toBe(0);
  });
});

describe("podSetupOwner", () => {
  it("should answer the pod's owner for the conversation that drafts the set-up", async () => {
    const { alice, verificationId } = await setUp();
    const conversation = await drafting(alice, verificationId);

    expect(await podSetupOwner(prisma, virtualAgent(alice), verificationId, conversation)).toBe(ALICE.oid);
  });

  it("should refuse another conversation, none, another virtual agent and an old drafting", async () => {
    // Arrange
    const { alice, verificationId } = await setUp();
    const conversation = await drafting(alice, verificationId);
    const other = await conversationOf(ALICE.oid, alice.id);
    const later = new Date(Date.now() + POD_SCENARIO_GRANT_MS);

    // Act
    const statuses = [
      await status(podSetupOwner(prisma, virtualAgent(alice), verificationId, other)),
      await status(podSetupOwner(prisma, virtualAgent(alice), verificationId, null)),
      await status(podSetupOwner(prisma, virtualAgent(alice), verificationId, "not-a-uuid")),
      await status(podSetupOwner(prisma, { id: "7a8b9c0d-0000-4000-8000-000000000009", ownerOid: ALICE.oid }, verificationId, conversation)),
      await status(podSetupOwner(prisma, virtualAgent(alice), verificationId, conversation, later))
    ];

    // Assert
    expect(statuses).toEqual([403, 403, 403, 403, 403]);
  });

  it("should refuse a member's pod, and hide the verification from anyone off its team", async () => {
    const { alice, verificationId } = await setUp();
    const conversation = await drafting(alice, verificationId);

    expect(await status(podSetupOwner(prisma, { id: alice.id, ownerOid: BOB.oid }, verificationId, conversation))).toBe(403);
    expect(await status(podSetupOwner(prisma, { id: alice.id, ownerOid: CAROL.oid }, verificationId, conversation))).toBe(404);
    expect(await status(podSetupOwner(prisma, virtualAgent(alice), "not-a-uuid", conversation))).toBe(404);
  });
});

describe("the pod's set-up route", () => {
  it("should give the pod the verification, no set-up and the secrets' names, then save what it puts as the next version", async () => {
    // Arrange
    const { alice, verificationId } = await setUp();
    const conversation = await drafting(alice, verificationId);
    await setSecret(prisma, ALICE.oid, verificationId, { name: "password", value: "hunter2" }, SECRET);

    // Act
    const before = await call("GET", alice, verificationId, conversation);
    const saved = await call("PUT", alice, verificationId, conversation, SETUP);
    const after = await call("GET", alice, verificationId, conversation);

    // Assert
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({
      verification: {
        id: verificationId,
        name: "CaTH release 4",
        reference_url: "https://pip-frontend.test.platform.hmcts.net",
        target_url: "https://cath.aat.platform.hmcts.net",
        scope: "all",
        scope_value: null,
        sign_in_origins: [],
        archived: false
      },
      setup: null,
      secret_names: ["password"],
      vault_secret_names: []
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ version: 1 });
    expect(await after.json()).toMatchObject({ setup: { version: 1, content: SETUP } });
    expect(await currentSetup(prisma, BOB.oid, verificationId)).toMatchObject({ version: 1, savedBy: { oid: ALICE.oid } });
    expect(JSON.stringify(await (await call("GET", alice, verificationId, conversation)).json())).not.toContain("hunter2");
  });

  it("should refuse a set-up that is wrong, listing every problem and saving nothing", async () => {
    // Arrange
    const { alice, verificationId } = await setUp();
    const conversation = await drafting(alice, verificationId);

    // Act
    const refused = await call("PUT", alice, verificationId, conversation, { pages: [{ id: "Home", reference: "/" }], other: 1 });

    // Assert
    expect(refused.status).toBe(400);
    const { error } = (await refused.json()) as { error: string };
    expect(error.split("\n").length).toBeGreaterThan(1);
    expect(await currentSetup(prisma, ALICE.oid, verificationId)).toBeNull();
  });

  it("should refuse a conversation that was not started to draft it, and a save once the verification is archived", async () => {
    // Arrange
    const { alice, verificationId } = await setUp();
    const conversation = await drafting(alice, verificationId);
    const other = await conversationOf(ALICE.oid, alice.id);

    // Act
    const elsewhere = await call("PUT", alice, verificationId, other, SETUP);
    await archiveVerification(prisma, ALICE.oid, verificationId);
    const archived = await call("PUT", alice, verificationId, conversation, SETUP);

    // Assert
    expect([elsewhere.status, archived.status]).toEqual([403, 409]);
  });
});
