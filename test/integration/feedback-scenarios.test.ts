import { beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import { deleteScenario, listScenarioGroups, listScenariosForLink, moveScenario, replaceScenarios, updateScenario } from "../../src/feedback/scenario-store.ts";
import { scenarioImportBody } from "../../src/feedback/schemas.ts";
import { archiveProject, createProject, revokeLink } from "../../src/feedback/store.ts";
import { createThread } from "../../src/feedback/thread-store.ts";
import { insertUser, person, prisma, resetDatabase } from "./database.ts";

/** Scenarios through Postgres. Alice owns the project, Bob is on its team, and Carol reviews through a link. */

const ALICE = person("alice");
const BOB = person("bob");
const CAROL = person("carol");

const RECIPE = { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/begin" };

function importOf(...titles: string[]) {
  return scenarioImportBody.parse({
    groups: [
      { title: "Epic one", jiraKey: "HDPI-1", scenarios: titles.map((title) => ({ title, story: `Story ${title}`, recipe: RECIPE })) },
      { title: "Epic two", scenarios: [{ title: "Other", story: "Story", recipe: { ...RECIPE, start: "/two" }, linkLabel: "Version 2" }] }
    ]
  });
}

beforeEach(async () => {
  await resetDatabase();
  for (const who of [ALICE, BOB, CAROL]) {
    await insertUser(who);
  }
});

async function setUp() {
  const made = await createProject(prisma, ALICE.oid, {
    name: "Claims prototype",
    links: [
      { label: "Version 1", targetUrl: "https://claims-v1.herokuapp.com/start", prototypeVersion: null },
      { label: "Version 2", targetUrl: "https://claims-v2.herokuapp.com/start", prototypeVersion: null }
    ],
    memberOids: [BOB.oid],
    maskInputs: false,
    retentionDays: 90
  });
  return made;
}

async function status(work: Promise<unknown>): Promise<number | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof HttpError ? error.status : -1;
  }
}

describe("scenarios", () => {
  it("should replace a project's scenarios, resolving each link label and defaulting to the first link", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A", "B"));
    expect(await replaceScenarios(prisma, BOB.oid, project.id, importOf("C", "D", "E"))).toEqual({ groups: 2, scenarios: 4 });
    const groups = await listScenarioGroups(prisma, BOB.oid, project.id);

    expect(groups.map((group) => [group.title, group.jiraKey, group.position])).toEqual([
      ["Epic one", "HDPI-1", 0],
      ["Epic two", null, 1]
    ]);
    expect(groups[0]?.scenarios.map((s) => [s.title, s.position, s.linkLabel, s.startPath])).toEqual([
      ["C", 0, "Version 1", "/begin"],
      ["D", 1, "Version 1", "/begin"],
      ["E", 2, "Version 1", "/begin"]
    ]);
    expect(groups[1]?.scenarios[0]).toMatchObject({ linkLabel: "Version 2", startPath: "/two", background: "", acceptanceCriteria: [], lastRunStatus: null });
  });

  it("should refuse an unknown or revoked link label and change nothing", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A"));
    await revokeLink(prisma, ALICE.oid, project.id, project.links[1]?.id as string);

    expect(await status(replaceScenarios(prisma, ALICE.oid, project.id, importOf("Z")))).toBe(400);
    const groups = await listScenarioGroups(prisma, ALICE.oid, project.id);
    expect(groups[0]?.scenarios.map((s) => s.title)).toEqual(["A"]);
  });

  it("should update in place on a re-import, keeping ids and the threads on them, and delete only what the import lacks", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A", "B", "C"));
    const before = ((await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? []) as { id: string; title: string }[];
    const a = before.find((s) => s.title === "A") as { id: string };
    await prisma.feedbackScenarioRun.create({ data: { scenarioId: a.id, linkId: project.links[0]?.id as string, reviewerOid: CAROL.oid, status: "ready" } });

    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("C", "A"));
    const after = ((await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? []) as { id: string; title: string; position: number }[];

    expect(after.map((s) => [s.title, s.position])).toEqual([
      ["C", 0],
      ["A", 1]
    ]);
    expect(after.find((s) => s.title === "A")?.id).toBe(a.id);
    expect(after.find((s) => s.title === "C")?.id).toBe(before.find((s) => s.title === "C")?.id);
    expect(await prisma.feedbackScenarioRun.count({ where: { scenarioId: a.id } })).toBe(1);
  });

  it("should match a scenario by Jira key when its title changes", async () => {
    const project = await setUp();
    const withKey = (title: string) =>
      scenarioImportBody.parse({ groups: [{ title: "Epic", scenarios: [{ title, jiraKey: "HDPI-5", story: "Story", recipe: RECIPE }] }] });
    await replaceScenarios(prisma, ALICE.oid, project.id, withKey("Old"));
    const id = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0]?.id;

    await replaceScenarios(prisma, ALICE.oid, project.id, withKey("New"));

    const scenario = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0];
    expect(scenario).toMatchObject({ id, title: "New" });
  });

  it("should refuse a label that more than one live link has", async () => {
    const project = await setUp();
    await prisma.feedbackLink.update({ where: { id: project.links[1]?.id as string }, data: { label: "Version 1" } });
    const input = scenarioImportBody.parse({ groups: [{ title: "Epic", scenarios: [{ title: "A", story: "S", recipe: RECIPE, linkLabel: "Version 1" }] }] });

    expect(await status(replaceScenarios(prisma, ALICE.oid, project.id, input))).toBe(400);
  });

  it("should refuse anyone off the team, as not found", async () => {
    const project = await setUp();

    expect(await status(replaceScenarios(prisma, CAROL.oid, project.id, importOf("A")))).toBe(404);
    expect(await status(listScenarioGroups(prisma, CAROL.oid, project.id))).toBe(404);
  });

  it("should refuse a write on an archived project", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A"));
    const id = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0]?.id as string;
    await archiveProject(prisma, ALICE.oid, project.id);

    expect(await status(replaceScenarios(prisma, ALICE.oid, project.id, importOf("B")))).toBe(409);
    expect(await status(deleteScenario(prisma, ALICE.oid, id))).toBe(409);
  });

  it("should update, move and delete a scenario", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A", "B", "C"));
    const [a, b, c] = ((await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? []) as { id: string }[];

    const updated = await updateScenario(prisma, BOB.oid, b?.id as string, { title: "B2", jiraKey: "HDPI-9", recipe: { ...RECIPE, start: "/new" } });
    expect(updated).toMatchObject({ title: "B2", jiraKey: "HDPI-9", startPath: "/new", story: "Story B" });
    expect((await updateScenario(prisma, BOB.oid, b?.id as string, { jiraKey: null })).jiraKey).toBeNull();

    expect(await moveScenario(prisma, ALICE.oid, c?.id as string, "up")).toBe(true);
    expect(await moveScenario(prisma, ALICE.oid, c?.id as string, "up")).toBe(true);
    expect(await moveScenario(prisma, ALICE.oid, c?.id as string, "up")).toBe(false);
    expect(await moveScenario(prisma, ALICE.oid, a?.id as string, "down")).toBe(true);
    expect(await moveScenario(prisma, ALICE.oid, a?.id as string, "down")).toBe(false);
    const order = async () => (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios.map((s) => s.title);
    expect(await order()).toEqual(["C", "B2", "A"]);

    await deleteScenario(prisma, ALICE.oid, b?.id as string);
    expect(await order()).toEqual(["C", "A"]);
    expect(await status(deleteScenario(prisma, ALICE.oid, b?.id as string))).toBe(404);
    expect(await status(updateScenario(prisma, ALICE.oid, "nope", { title: "x" }))).toBe(404);
  });

  it("should refuse to change a scenario of a project the person is not on", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A"));
    const id = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0]?.id as string;

    expect(await status(updateScenario(prisma, CAROL.oid, id, { title: "x" }))).toBe(404);
    expect(await status(moveScenario(prisma, CAROL.oid, id, "down"))).toBe(404);
  });

  it("should show a reviewer only the scenarios of the link they hold", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A", "B"));
    const [v1, v2] = project.links;

    expect((await listScenariosForLink(prisma, CAROL.oid, v1?.token as string)).map((s) => s.title)).toEqual(["A", "B"]);
    expect((await listScenariosForLink(prisma, CAROL.oid, v2?.token as string)).map((s) => s.title)).toEqual(["Other"]);
    expect((await listScenariosForLink(prisma, ALICE.oid, v2?.token as string)).map((s) => s.title)).toEqual(["Other"]);
  });

  it("should keep a thread when its scenario is deleted", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A"));
    const id = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0]?.id as string;
    const { thread } = await createThread(prisma, CAROL.oid, project.links[0]?.token as string, {
      pagePath: "/check",
      pageTitle: null,
      anchor: { selector: "#a", text: "t", tag: "p", rect: { x: 1, y: 2, width: 3, height: 4 }, viewport: { width: 1280, height: 800 } },
      body: "Hello",
      snapshot: false,
      recordingId: null,
      offsetMs: null
    });
    await prisma.feedbackThread.update({ where: { id: thread.id }, data: { scenarioId: id } });

    await deleteScenario(prisma, ALICE.oid, id);

    expect((await prisma.feedbackThread.findUniqueOrThrow({ where: { id: thread.id } })).scenarioId).toBeNull();
  });
});
