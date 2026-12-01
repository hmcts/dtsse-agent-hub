import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import { changeScenarioSecret, listScenarioSecretNames, recordScenarioTest, scenarioForTest } from "../../src/feedback/scenario-run-store.ts";
import { listScenarioGroups, replaceScenarios } from "../../src/feedback/scenario-store.ts";
import { scenarioImportBody } from "../../src/feedback/schemas.ts";
import { archiveProject, createProject, revokeLink } from "../../src/feedback/store.ts";
import { insertUser, person, prisma, resetDatabase } from "./database.ts";

/** Trying a scenario and the project's recipe secrets through Postgres. Alice owns the project, Bob is on its team, Carol is neither. */

const ALICE = person("alice");
const BOB = person("bob");
const CAROL = person("carol");

const RECIPE = { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/begin" };

let saved: string | undefined;

beforeEach(async () => {
  saved = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = "integration-session-secret";
  await resetDatabase();
  for (const who of [ALICE, BOB, CAROL]) {
    await insertUser(who);
  }
});

afterEach(() => {
  if (saved === undefined) {
    delete process.env.SESSION_SECRET;
  } else {
    process.env.SESSION_SECRET = saved;
  }
});

async function setUp() {
  const project = await createProject(prisma, ALICE.oid, {
    name: "Claims prototype",
    links: [{ label: "Version 1", targetUrl: "https://claims-v1.herokuapp.com/start", prototypeVersion: null }],
    memberOids: [BOB.oid],
    maskInputs: false,
    retentionDays: 90
  });
  await replaceScenarios(
    prisma,
    ALICE.oid,
    project.id,
    scenarioImportBody.parse({ groups: [{ title: "Epic", scenarios: [{ title: "A", story: "Story", recipe: RECIPE }] }] })
  );
  const scenario = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0];
  return { project, scenarioId: scenario?.id as string };
}

async function status(work: Promise<unknown>): Promise<number | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof HttpError ? error.status : -1;
  }
}

describe("trying a scenario", () => {
  it("should give the team the recipe, the link's origin and the project's secrets", async () => {
    const { project, scenarioId } = await setUp();
    await changeScenarioSecret(prisma, ALICE.oid, project.id, "PASSWORD", "hunter2");

    const scenario = await scenarioForTest(prisma, BOB.oid, scenarioId);

    expect(scenario).toEqual({
      projectId: project.id,
      recipe: RECIPE,
      target: "https://claims-v1.herokuapp.com",
      secrets: { PASSWORD: "hunter2" },
      signInOrigins: []
    });
  });

  it("should refuse anyone off the team, an archived project and a revoked link", async () => {
    const { project, scenarioId } = await setUp();

    expect(await status(scenarioForTest(prisma, CAROL.oid, scenarioId))).toBe(404);
    expect(await status(scenarioForTest(prisma, ALICE.oid, "not-a-uuid"))).toBe(404);
    await revokeLink(prisma, ALICE.oid, project.id, project.links[0]?.id as string);
    expect(await status(scenarioForTest(prisma, ALICE.oid, scenarioId))).toBe(409);
    await archiveProject(prisma, ALICE.oid, project.id);
    expect(await status(scenarioForTest(prisma, ALICE.oid, scenarioId))).toBe(409);
  });

  it("should record how the last try went, keeping at most 2000 characters of the error", async () => {
    const { project, scenarioId } = await setUp();

    await recordScenarioTest(prisma, project.id, scenarioId, {
      status: "failed",
      stepsCompleted: 0,
      stepCount: 1,
      durationMs: 5,
      error: "x".repeat(3000),
      startPath: null
    });
    const failed = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0];
    expect(failed).toMatchObject({ lastRunStatus: "failed" });
    expect(failed?.lastRunError).toHaveLength(2000);
    expect(failed?.lastRunAt).not.toBeNull();

    await recordScenarioTest(prisma, project.id, scenarioId, {
      status: "passed",
      stepsCompleted: 1,
      stepCount: 1,
      durationMs: 5,
      error: null,
      startPath: "/begin"
    });
    expect((await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0]).toMatchObject({ lastRunStatus: "passed", lastRunError: null });
  });
});

describe("scenario secrets", () => {
  it("should set, replace and clear secrets, listing only their names", async () => {
    const { project } = await setUp();

    expect(await changeScenarioSecret(prisma, ALICE.oid, project.id, "B", "one")).toEqual(["B"]);
    expect(await changeScenarioSecret(prisma, BOB.oid, project.id, "A", "two")).toEqual(["A", "B"]);
    expect(await changeScenarioSecret(prisma, BOB.oid, project.id, "A", "three")).toEqual(["A", "B"]);
    expect(await listScenarioSecretNames(prisma, BOB.oid, project.id)).toEqual(["A", "B"]);
    expect(await changeScenarioSecret(prisma, ALICE.oid, project.id, "A", null)).toEqual(["B"]);
    expect(await changeScenarioSecret(prisma, ALICE.oid, project.id, "B", null)).toEqual([]);
    const row = await prisma.feedbackProject.findUniqueOrThrow({ where: { id: project.id }, select: { scenarioSecrets: true } });
    expect(row.scenarioSecrets).toBeNull();
  });

  it("should store the secrets sealed", async () => {
    const { project } = await setUp();
    await changeScenarioSecret(prisma, ALICE.oid, project.id, "PASSWORD", "hunter2");

    const row = await prisma.feedbackProject.findUniqueOrThrow({ where: { id: project.id }, select: { scenarioSecrets: true } });

    expect(row.scenarioSecrets).not.toBeNull();
    expect(row.scenarioSecrets).not.toContain("hunter2");
  });

  it("should read as none once the session secret has changed", async () => {
    const { project } = await setUp();
    await changeScenarioSecret(prisma, ALICE.oid, project.id, "PASSWORD", "hunter2");
    process.env.SESSION_SECRET = "rotated";

    expect(await listScenarioSecretNames(prisma, ALICE.oid, project.id)).toEqual([]);
  });

  it("should refuse anyone off the team, an archived project, too many secrets and a deployment with no session secret", async () => {
    const { project } = await setUp();

    expect(await status(changeScenarioSecret(prisma, CAROL.oid, project.id, "A", "x"))).toBe(404);
    expect(await status(listScenarioSecretNames(prisma, CAROL.oid, project.id))).toBe(404);
    for (let n = 0; n < 30; n++) {
      await changeScenarioSecret(prisma, ALICE.oid, project.id, `S${n}`, "x");
    }
    expect(await status(changeScenarioSecret(prisma, ALICE.oid, project.id, "ONE_MORE", "x"))).toBe(400);
    expect(await changeScenarioSecret(prisma, ALICE.oid, project.id, "S0", "replaced")).toHaveLength(30);
    delete process.env.SESSION_SECRET;
    expect(await status(changeScenarioSecret(prisma, ALICE.oid, project.id, "S0", "y"))).toBe(503);
    process.env.SESSION_SECRET = "integration-session-secret";
    await archiveProject(prisma, ALICE.oid, project.id);
    expect(await status(changeScenarioSecret(prisma, ALICE.oid, project.id, "S0", "y"))).toBe(409);
  });
});
