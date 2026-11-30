import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import * as scenariosRoute from "../../src/app/api/virtual/[virtualAgentId]/feedback/scenarios/[projectId]/route.ts";
import * as testRoute from "../../src/app/api/virtual/[virtualAgentId]/feedback/scenarios/[projectId]/test/route.ts";
import { listGenerations, podScenarioOwner, recordGeneration } from "../../src/feedback/scenario-generation-store.ts";
import { listScenarioGroups, replaceScenarios } from "../../src/feedback/scenario-store.ts";
import { scenarioImportBody } from "../../src/feedback/schemas.ts";
import { archiveProject, createProject } from "../../src/feedback/store.ts";
import { insertUser, prisma } from "./database.ts";
import { ALICE, BOB, CAROL, pod, started, virtualAgentSuite } from "./virtual-agent-suite.ts";

/**
 * A conversation started to write a project's scenarios, and what its pod may do through the virtual routes. Alice
 * owns the project and her pod writes it, Bob is on its team with a pod of his own, and Carol is nobody to it.
 */

const RECIPE = { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/begin" };
const INPUTS = { jiraKeys: ["HDPI-10"], sources: [], linkLabel: null };

virtualAgentSuite();

beforeEach(() => {
  vi.stubEnv("FEEDBACK_ENABLED", "true");
  vi.stubEnv("AGENT_HUB_VIEWER_HOST", "agent-hub-viewer.aat.platform.hmcts.net");
  vi.stubEnv("ENTRA_REDIRECT_URI", "https://agent-hub.aat.platform.hmcts.net/auth/callback");
  vi.stubEnv("FEEDBACK_STORAGE_ACCOUNT_URL", "https://dtsseagenthubaat.blob.core.windows.net");
});

async function setUp() {
  const alice = await started(ALICE, "alice-pod");
  await insertUser(BOB);
  await insertUser(CAROL);
  const project = await createProject(prisma, ALICE.oid, {
    name: "Claims prototype",
    links: [{ label: "Version 1", targetUrl: "https://claims-v1.herokuapp.com/start", prototypeVersion: null }],
    memberOids: [BOB.oid],
    maskInputs: false,
    retentionDays: 90
  });
  return { alice, project };
}

async function conversationOf(ownerOid: string, virtualAgentId: string): Promise<string> {
  return (await prisma.assistantConversation.create({ data: { ownerOid, virtualAgentId, title: "Write scenarios" }, select: { id: true } })).id;
}

async function status(work: Promise<unknown>): Promise<number | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof HttpError ? error.status : -1;
  }
}

const IMPORT = { groups: [{ title: "Epic", jiraKey: "HDPI-10", scenarios: [{ title: "A", jiraKey: "HDPI-11", story: "Story", recipe: RECIPE }] }] };

function get(token: string, id: string, projectId: string) {
  return pod(scenariosRoute.GET, token, `/api/virtual/${id}/feedback/scenarios/${projectId}`, { virtualAgentId: id, projectId });
}

function put(token: string, id: string, projectId: string, body: unknown) {
  return pod(scenariosRoute.PUT, token, `/api/virtual/${id}/feedback/scenarios/${projectId}`, { virtualAgentId: id, projectId }, "PUT", body);
}

describe("recording a generation", () => {
  it("should list a generation for the team, newest first, with its conversation's title", async () => {
    const { alice, project } = await setUp();
    const first = await conversationOf(ALICE.oid, alice.id);
    const second = await conversationOf(ALICE.oid, alice.id);

    await recordGeneration(prisma, ALICE.oid, project.id, first, INPUTS);
    await recordGeneration(prisma, ALICE.oid, project.id, second, { ...INPUTS, jiraKeys: ["HDPI-20"] });

    const listed = await listGenerations(prisma, BOB.oid, project.id);
    expect(listed.map((generation) => generation.conversationId)).toEqual([second, first]);
    expect(listed[0]).toMatchObject({ title: "Write scenarios", inputs: { jiraKeys: ["HDPI-20"] } });
    expect(await status(listGenerations(prisma, CAROL.oid, project.id))).toBe(404);
  });

  it("should refuse a conversation that is not the viewer's, and a viewer who is not on the team", async () => {
    const { alice, project } = await setUp();
    const conversation = await conversationOf(ALICE.oid, alice.id);

    expect(await status(recordGeneration(prisma, BOB.oid, project.id, conversation, INPUTS))).toBe(404);
    expect(await status(recordGeneration(prisma, CAROL.oid, project.id, conversation, INPUTS))).toBe(404);
    expect(await prisma.feedbackScenarioGeneration.count()).toBe(0);
  });

  it("should go with its conversation", async () => {
    const { alice, project } = await setUp();
    const conversation = await conversationOf(ALICE.oid, alice.id);
    await recordGeneration(prisma, ALICE.oid, project.id, conversation, INPUTS);

    await prisma.assistantConversation.delete({ where: { id: conversation } });

    expect(await prisma.feedbackScenarioGeneration.count()).toBe(0);
  });
});

describe("podScenarioOwner", () => {
  it("should answer the pod's owner when one of its conversations writes the project", async () => {
    const { alice, project } = await setUp();
    await recordGeneration(prisma, ALICE.oid, project.id, await conversationOf(ALICE.oid, alice.id), INPUTS);

    expect(await podScenarioOwner(prisma, { id: alice.id, ownerOid: ALICE.oid }, project.id)).toBe(ALICE.oid);
  });

  it("should refuse a pod that has no conversation writing the project", async () => {
    const { alice, project } = await setUp();

    expect(await status(podScenarioOwner(prisma, { id: alice.id, ownerOid: ALICE.oid }, project.id))).toBe(403);
  });

  it("should refuse a team member's pod that writes no project, and an owner who is not on the team", async () => {
    const { alice, project } = await setUp();
    await recordGeneration(prisma, ALICE.oid, project.id, await conversationOf(ALICE.oid, alice.id), INPUTS);
    const bob = await started(BOB, "bob-pod");

    expect(await status(podScenarioOwner(prisma, { id: bob.id, ownerOid: BOB.oid }, project.id))).toBe(403);
    expect(await status(podScenarioOwner(prisma, { id: alice.id, ownerOid: CAROL.oid }, project.id))).toBe(404);
  });
});

describe("the pod's scenario routes", () => {
  it("should put, read back and replace the scenarios with the pod's launch token", async () => {
    const { alice, project } = await setUp();
    await recordGeneration(prisma, ALICE.oid, project.id, await conversationOf(ALICE.oid, alice.id), INPUTS);

    const stored = await put(alice.token, alice.id, project.id, IMPORT);
    const read = await get(alice.token, alice.id, project.id);

    expect(stored.status).toBe(200);
    expect(await stored.json()).toEqual({ groups: 1, scenarios: 1 });
    const body = await read.json();
    expect(scenarioImportBody.safeParse({ groups: body.groups }).success).toBe(true);
    expect(body.groups[0].scenarios[0]).toMatchObject({ title: "A", jiraKey: "HDPI-11", linkLabel: "Version 1" });
    expect(body.scenarios).toEqual([expect.objectContaining({ title: "A", group_title: "Epic", jira_key: "HDPI-11", last_run_status: null })]);
    expect((await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios).toHaveLength(1);
  });

  it("should refuse a put that is not an import, listing what is wrong", async () => {
    const { alice, project } = await setUp();
    await recordGeneration(prisma, ALICE.oid, project.id, await conversationOf(ALICE.oid, alice.id), INPUTS);

    const refused = await put(alice.token, alice.id, project.id, { groups: [{ title: "", scenarios: [] }] });

    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain("groups.0.title");
  });

  it("should refuse a pod with no generation for the project, whoever owns the project", async () => {
    const { alice, project } = await setUp();

    expect((await get(alice.token, alice.id, project.id)).status).toBe(403);
    expect((await put(alice.token, alice.id, project.id, IMPORT)).status).toBe(403);
    expect(await listScenarioGroups(prisma, ALICE.oid, project.id)).toEqual([]);
  });

  it("should not let a pod reach a project its owner is not on the team of", async () => {
    const { project } = await setUp();
    const carol = await started(CAROL, "carol-pod");

    expect((await get(carol.token, carol.id, project.id)).status).toBe(404);
  });

  it("should not let a pod act with another pod's token", async () => {
    const { alice, project } = await setUp();
    const bob = await started(BOB, "bob-pod");

    expect((await get(bob.token, alice.id, project.id)).status).toBe(403);
  });

  it("should refuse a write on an archived project", async () => {
    const { alice, project } = await setUp();
    await recordGeneration(prisma, ALICE.oid, project.id, await conversationOf(ALICE.oid, alice.id), INPUTS);
    await archiveProject(prisma, ALICE.oid, project.id);

    expect((await put(alice.token, alice.id, project.id, IMPORT)).status).toBe(409);
  });

  it("should answer 404 while feedback is off", async () => {
    const { alice, project } = await setUp();
    await recordGeneration(prisma, ALICE.oid, project.id, await conversationOf(ALICE.oid, alice.id), INPUTS);
    vi.stubEnv("FEEDBACK_ENABLED", "false");

    expect((await get(alice.token, alice.id, project.id)).status).toBe(404);
  });
});

describe("trying a scenario from the pod", () => {
  function test(token: string, id: string, projectId: string, body: unknown) {
    return pod(testRoute.POST, token, `/api/virtual/${id}/feedback/scenarios/${projectId}/test`, { virtualAgentId: id, projectId }, "POST", body);
  }

  it("should refuse a body without a scenario id, and a scenario that is not the project's", async () => {
    const { alice, project } = await setUp();
    await recordGeneration(prisma, ALICE.oid, project.id, await conversationOf(ALICE.oid, alice.id), INPUTS);
    const other = await createProject(prisma, ALICE.oid, {
      name: "Other",
      links: [{ label: "V", targetUrl: "https://other.herokuapp.com/start", prototypeVersion: null }],
      memberOids: [],
      maskInputs: false,
      retentionDays: 90
    });
    await replaceScenarios(prisma, ALICE.oid, other.id, scenarioImportBody.parse(IMPORT));
    const foreign = (await listScenarioGroups(prisma, ALICE.oid, other.id))[0]?.scenarios[0]?.id as string;

    expect((await test(alice.token, alice.id, project.id, {})).status).toBe(400);
    expect((await test(alice.token, alice.id, project.id, { scenario_id: foreign })).status).toBe(404);
    expect((await test(alice.token, alice.id, project.id, { scenario_id: "6f1d1c1e-0000-4000-8000-000000000000" })).status).toBe(404);
  });

  it("should refuse a pod with no generation for the project", async () => {
    const { alice, project } = await setUp();

    expect((await test(alice.token, alice.id, project.id, { scenario_id: "6f1d1c1e-0000-4000-8000-000000000000" })).status).toBe(403);
  });
});
