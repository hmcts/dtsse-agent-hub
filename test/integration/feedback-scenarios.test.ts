import { beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import { scenarioForTest } from "../../src/feedback/scenario-run-store.ts";
import {
  addScenarioGroup,
  addScenarios,
  deleteScenario,
  deleteScenarioGroup,
  listScenarioGroups,
  listScenariosForLink,
  moveScenario,
  moveScenarioGroup,
  refreshScenarios,
  renameScenarioGroup,
  replaceScenarios,
  scenarioGroupDetails,
  updateScenario
} from "../../src/feedback/scenario-store.ts";
import { scenarioImportBody } from "../../src/feedback/schemas.ts";
import { archiveProject, createProject, revokeLink, setSignInOrigins } from "../../src/feedback/store.ts";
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

  it("should clear the last run when an edit gives a different recipe, and keep it when the recipe is the same", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A"));
    const id = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios[0]?.id as string;
    const ran = { lastRunStatus: "failed", lastRunAt: new Date("2026-01-01T00:00:00Z"), lastRunError: "boom" };
    const lastRun = async () => {
      const row = await prisma.feedbackScenario.findUniqueOrThrow({ where: { id } });
      return { lastRunStatus: row.lastRunStatus, lastRunAt: row.lastRunAt, lastRunError: row.lastRunError };
    };
    await prisma.feedbackScenario.update({ where: { id }, data: ran });

    await updateScenario(prisma, BOB.oid, id, { title: "A2" });
    expect(await lastRun()).toEqual(ran);
    await updateScenario(prisma, BOB.oid, id, { recipe: { start: RECIPE.start, steps: RECIPE.steps } });
    expect(await lastRun()).toEqual(ran);
    await updateScenario(prisma, BOB.oid, id, { recipe: { ...RECIPE, start: "/new" } });
    expect(await lastRun()).toEqual({ lastRunStatus: null, lastRunAt: null, lastRunError: null });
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

describe("epics and stories added on the page", () => {
  it("should add epics in order, rename, move and delete them with their stories, for the team only", async () => {
    const project = await setUp();
    const one = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "One", jiraKey: "HDPI-1" });
    const two = await addScenarioGroup(prisma, BOB.oid, project.id, { title: "Two" });
    await addScenarios(prisma, ALICE.oid, one.id, [{ title: "S", story: "story" }]);
    await renameScenarioGroup(prisma, ALICE.oid, two.id, "Second");

    expect(await moveScenarioGroup(prisma, ALICE.oid, two.id, "up")).toBe(true);
    expect(await moveScenarioGroup(prisma, ALICE.oid, two.id, "up")).toBe(false);
    expect((await listScenarioGroups(prisma, ALICE.oid, project.id)).map((group) => [group.title, group.jiraKey])).toEqual([
      ["Second", null],
      ["One", "HDPI-1"]
    ]);
    expect(await scenarioGroupDetails(prisma, ALICE.oid, one.id)).toEqual({ projectId: project.id, title: "One", jiraKey: "HDPI-1" });
    expect(await status(deleteScenarioGroup(prisma, CAROL.oid, one.id))).toBe(404);

    await deleteScenarioGroup(prisma, ALICE.oid, one.id);

    expect((await listScenarioGroups(prisma, ALICE.oid, project.id)).map((group) => group.title)).toEqual(["Second"]);
    expect(await prisma.feedbackScenario.count()).toBe(0);
    expect(await status(renameScenarioGroup(prisma, ALICE.oid, one.id, "Gone"))).toBe(404);
    for (const work of [
      renameScenarioGroup(prisma, ALICE.oid, one.id, "Gone"),
      moveScenarioGroup(prisma, ALICE.oid, one.id, "up"),
      deleteScenarioGroup(prisma, ALICE.oid, one.id),
      scenarioGroupDetails(prisma, ALICE.oid, one.id),
      addScenarios(prisma, ALICE.oid, one.id, [{ title: "S", story: "s" }])
    ]) {
      await expect(work).rejects.toMatchObject({ status: 404, message: "that epic is not there" });
    }
    expect(await status(moveScenarioGroup(prisma, ALICE.oid, "not-a-uuid", "up"))).toBe(404);
  });

  it("should add stories after the epic's others on the first live link, with no recipe, drop a key repeated in the list, and skip a Jira key the project has", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic", jiraKey: "HDPI-1" });
    const other = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Other" });

    expect(
      await addScenarios(prisma, ALICE.oid, epic.id, [
        { title: "A", jiraKey: "HDPI-2", story: "a", acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }] },
        { title: "A again", jiraKey: "HDPI-2", story: "a" },
        { title: "B", story: "b", linkId: project.links[1]?.id }
      ])
    ).toEqual({ added: 2, skipped: 0, left: 0 });
    expect(await addScenarios(prisma, ALICE.oid, other.id, [{ title: "A elsewhere", jiraKey: "HDPI-2", story: "a" }])).toEqual({
      added: 0,
      skipped: 1,
      left: 0
    });

    const [group] = await listScenarioGroups(prisma, ALICE.oid, project.id);
    expect(group?.scenarios.map((s) => [s.title, s.position, s.linkLabel, s.recipe, s.startPath])).toEqual([
      ["A", 0, "Version 1", null, null],
      ["B", 1, "Version 2", null, null]
    ]);
    expect(group?.scenarios[0]?.acceptanceCriteria).toEqual([{ title: "AC1", gherkin: "Given x" }]);

    await addScenarios(prisma, ALICE.oid, epic.id, [{ title: "C", story: "c" }]);
    expect(((await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? []).map((s) => s.position)).toEqual([0, 1, 2]);
  });

  it("should refuse a link that is not a live link of the project, and a project with no live link", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic" });
    await revokeLink(prisma, ALICE.oid, project.id, project.links[1]?.id as string);

    expect(await status(addScenarios(prisma, ALICE.oid, epic.id, [{ title: "A", story: "a", linkId: project.links[1]?.id }]))).toBe(400);
    await revokeLink(prisma, ALICE.oid, project.id, project.links[0]?.id as string);
    expect(await status(addScenarios(prisma, ALICE.oid, epic.id, [{ title: "A", story: "a" }]))).toBe(400);
    expect(await prisma.feedbackScenario.count()).toBe(0);
  });

  it("should refuse an archived project, and a person off the team", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic" });

    expect(await status(addScenarioGroup(prisma, CAROL.oid, project.id, { title: "X" }))).toBe(404);
    expect(await status(addScenarios(prisma, CAROL.oid, epic.id, [{ title: "A", story: "a" }]))).toBe(404);
    await archiveProject(prisma, ALICE.oid, project.id);
    expect(await status(addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Y" }))).toBe(409);
    expect(await status(addScenarios(prisma, ALICE.oid, epic.id, [{ title: "A", story: "a" }]))).toBe(409);
  });

  it("should give the scenario to try the project's own sign-in origins", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A"));
    const [group] = await listScenarioGroups(prisma, ALICE.oid, project.id);
    await setSignInOrigins(prisma, ALICE.oid, project.id, ["https://idam-sim.example.com"]);

    const found = await scenarioForTest(prisma, ALICE.oid, group?.scenarios[0]?.id as string);

    expect(found.signInOrigins).toEqual(["https://idam-sim.example.com"]);
  });

  it("should not try a story with no set-up", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic" });
    await addScenarios(prisma, ALICE.oid, epic.id, [{ title: "A", story: "a" }]);
    const [group] = await listScenarioGroups(prisma, ALICE.oid, project.id);
    const id = group?.scenarios[0]?.id as string;

    expect(await status(scenarioForTest(prisma, ALICE.oid, id))).toBe(409);
  });
});

describe("importing without deleting", () => {
  it("should refresh the stories Jira changed, keeping their recipe and id, and add new ones and skip another epic's key", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic", jiraKey: "HDPI-1" });
    const other = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Other" });
    await addScenarios(prisma, ALICE.oid, epic.id, [
      { title: "A", jiraKey: "HDPI-2", story: "a", background: "typed", recipe: RECIPE, acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }] },
      { title: "B", jiraKey: "HDPI-3", story: "b", acceptanceCriteria: [{ title: "AC1", gherkin: "Given y" }] },
      { title: "Gone", jiraKey: "HDPI-6", story: "g" }
    ]);
    await addScenarios(prisma, ALICE.oid, other.id, [{ title: "Elsewhere", jiraKey: "HDPI-4", story: "e" }]);
    const before = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? [];
    const stamp = async (id: string) => (await prisma.feedbackScenario.findUniqueOrThrow({ where: { id } })).updatedAt;
    const bStamp = await stamp(before[1]?.id as string);

    const counts = await refreshScenarios(prisma, ALICE.oid, epic.id, [
      { title: "A renamed", jiraKey: "HDPI-2", story: "a changed", acceptanceCriteria: [{ title: "AC1", gherkin: "Given z" }] },
      { title: "B", jiraKey: "HDPI-3", story: "b", acceptanceCriteria: [{ title: "AC1", gherkin: "Given y" }] },
      { title: "Elsewhere", jiraKey: "HDPI-4", story: "changed" },
      { title: "New", jiraKey: "HDPI-5", story: "n" }
    ]);

    expect(counts).toEqual({ added: 1, updated: 1, skipped: 1, left: 0 });
    const [group, otherGroup] = await listScenarioGroups(prisma, ALICE.oid, project.id);
    expect(group?.scenarios.map((s) => [s.id, s.title, s.story, s.background, s.recipe === null, s.position])).toEqual([
      [before[0]?.id, "A renamed", "a changed", "typed", false, 0],
      [before[1]?.id, "B", "b", "", true, 1],
      [before[2]?.id, "Gone", "g", "", true, 2],
      [expect.any(String), "New", "n", "", true, 3]
    ]);
    expect(group?.scenarios[0]?.acceptanceCriteria).toEqual([{ title: "AC1", gherkin: "Given z" }]);
    expect(otherGroup?.scenarios.map((s) => [s.title, s.story])).toEqual([["Elsewhere", "e"]]);
    expect(await stamp(before[1]?.id as string)).toEqual(bStamp);

    expect(await refreshScenarios(prisma, ALICE.oid, epic.id, [{ title: "New", jiraKey: "HDPI-5", story: "n" }])).toEqual({
      added: 0,
      updated: 0,
      skipped: 0,
      left: 0
    });
  });

  it("should clear the last run of a story whose text or criteria Jira changed, and keep it when only the title changed", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic", jiraKey: "HDPI-1" });
    await addScenarios(prisma, ALICE.oid, epic.id, [
      { title: "A", jiraKey: "HDPI-2", story: "a", recipe: RECIPE },
      { title: "B", jiraKey: "HDPI-3", story: "b", recipe: RECIPE, acceptanceCriteria: [{ title: "AC1", gherkin: "Given y" }] },
      { title: "C", jiraKey: "HDPI-4", story: "c", recipe: RECIPE }
    ]);
    const ran = { lastRunStatus: "failed", lastRunAt: new Date("2026-01-01T00:00:00Z"), lastRunError: "boom" };
    await prisma.feedbackScenario.updateMany({ where: { group: { id: epic.id } }, data: ran });

    await refreshScenarios(prisma, ALICE.oid, epic.id, [
      { title: "A", jiraKey: "HDPI-2", story: "a changed" },
      { title: "B", jiraKey: "HDPI-3", story: "b", acceptanceCriteria: [{ title: "AC1", gherkin: "Given z" }] },
      { title: "C renamed", jiraKey: "HDPI-4", story: "c" }
    ]);

    const rows = await prisma.feedbackScenario.findMany({ where: { groupId: epic.id }, orderBy: { position: "asc" } });
    expect(rows.map((r) => [r.title, r.lastRunStatus, r.lastRunAt, r.lastRunError, r.recipe !== null])).toEqual([
      ["A", null, null, null, true],
      ["B", null, null, null, true],
      ["C renamed", ran.lastRunStatus, ran.lastRunAt, ran.lastRunError, true]
    ]);
  });

  it("should fill in the recipe of a story that has none, matched by Jira key, and keep every other scenario and its place", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic", jiraKey: "HDPI-1" });
    await addScenarios(prisma, ALICE.oid, epic.id, [
      { title: "A", jiraKey: "HDPI-2", story: "a" },
      { title: "B", jiraKey: "HDPI-3", story: "b" }
    ]);
    const before = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? [];

    const push = scenarioImportBody.parse({
      groups: [{ title: "Epic", jiraKey: "HDPI-1", scenarios: [{ title: "A", jiraKey: "HDPI-2", story: "a", recipe: RECIPE }] }]
    });
    expect(await replaceScenarios(prisma, ALICE.oid, project.id, push, { prune: false })).toEqual({ groups: 1, scenarios: 1 });

    const after = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? [];
    expect(after.map((s) => [s.id, s.title, s.position, s.recipe === null])).toEqual([
      [before[0]?.id, "A", 0, false],
      [before[1]?.id, "B", 1, true]
    ]);
  });

  it("should replace the recipe of a story that has one, in place, and clear its last run only when the recipe differs", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic", jiraKey: "HDPI-1" });
    await addScenarios(prisma, ALICE.oid, epic.id, [
      { title: "A", jiraKey: "HDPI-2", story: "a", recipe: RECIPE },
      { title: "B", jiraKey: "HDPI-3", story: "b", recipe: RECIPE }
    ]);
    const before = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? [];
    const ran = { lastRunStatus: "failed", lastRunAt: new Date("2026-01-01T00:00:00Z"), lastRunError: "boom" };
    await prisma.feedbackScenario.updateMany({ where: { groupId: epic.id }, data: ran });
    const NEW_RECIPE = { steps: [{ label: "Open", browser: [{ goto: "/new" }] }], start: "/new" };

    const push = scenarioImportBody.parse({
      groups: [
        {
          title: "Epic",
          jiraKey: "HDPI-1",
          scenarios: [
            { title: "A", jiraKey: "HDPI-2", recipe: NEW_RECIPE },
            { title: "B", jiraKey: "HDPI-3", recipe: { start: RECIPE.start, steps: RECIPE.steps } }
          ]
        }
      ]
    });
    await replaceScenarios(prisma, ALICE.oid, project.id, push, { prune: false });

    const rows = await prisma.feedbackScenario.findMany({ where: { groupId: epic.id }, orderBy: { position: "asc" } });
    expect(rows.map((r) => [r.id, r.recipe, r.lastRunStatus, r.lastRunAt, r.lastRunError])).toEqual([
      [before[0]?.id, NEW_RECIPE, null, null, null],
      [before[1]?.id, RECIPE, ran.lastRunStatus, ran.lastRunAt, ran.lastRunError]
    ]);
  });

  it("should add what is new after what is there, and keep a recipe an import without one leaves out, even when pruning", async () => {
    const project = await setUp();
    await replaceScenarios(prisma, ALICE.oid, project.id, importOf("A"));
    await replaceScenarios(
      prisma,
      ALICE.oid,
      project.id,
      scenarioImportBody.parse({
        groups: [
          { title: "Epic one", jiraKey: "HDPI-1", scenarios: [{ title: "N", story: "n" }] },
          { title: "New epic", scenarios: [] }
        ]
      }),
      { prune: false }
    );

    const groups = await listScenarioGroups(prisma, ALICE.oid, project.id);
    expect(groups.map((group) => [group.title, group.position])).toEqual([
      ["Epic one", 0],
      ["Epic two", 1],
      ["New epic", 2]
    ]);
    expect(groups[0]?.scenarios.map((s) => [s.title, s.position, s.recipe === null])).toEqual([
      ["A", 0, false],
      ["N", 1, true]
    ]);

    await replaceScenarios(
      prisma,
      ALICE.oid,
      project.id,
      scenarioImportBody.parse({ groups: [{ title: "Epic one", jiraKey: "HDPI-1", scenarios: [{ title: "A", story: "a2" }] }] })
    );
    const [kept] = await listScenarioGroups(prisma, ALICE.oid, project.id);
    expect(kept?.scenarios.map((s) => [s.title, s.story, s.recipe === null])).toEqual([["A", "a2", false]]);
  });
});

describe("importing into a project that has scenarios", () => {
  async function withOne() {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic", jiraKey: "HDPI-1" });
    await addScenarios(prisma, ALICE.oid, epic.id, [
      {
        title: "A",
        jiraKey: "HDPI-2",
        story: "the story",
        background: "the background",
        acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }],
        linkId: project.links[1]?.id
      }
    ]);
    return { project, epic };
  }

  it("should keep the story, background, criteria and link of a scenario a merge names only by key and recipe", async () => {
    const { project } = await withOne();

    await replaceScenarios(
      prisma,
      ALICE.oid,
      project.id,
      scenarioImportBody.parse({ groups: [{ title: "Epic", jiraKey: "HDPI-1", scenarios: [{ title: "A", jiraKey: "HDPI-2", recipe: RECIPE }] }] }),
      { prune: false }
    );

    const [scenario] = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? [];
    expect(scenario).toMatchObject({
      story: "the story",
      background: "the background",
      acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }],
      linkLabel: "Version 2",
      startPath: "/begin"
    });
  });

  it("should write an empty background in a merge when the file gives one, and move the link only when it names one", async () => {
    const { project } = await withOne();

    await replaceScenarios(
      prisma,
      ALICE.oid,
      project.id,
      scenarioImportBody.parse({
        groups: [{ title: "Epic", jiraKey: "HDPI-1", scenarios: [{ title: "A", jiraKey: "HDPI-2", background: "", linkLabel: "Version 1" }] }]
      }),
      { prune: false }
    );

    const [scenario] = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? [];
    expect(scenario).toMatchObject({ background: "", linkLabel: "Version 1", story: "the story" });
  });

  it("should refuse a new scenario with no story, and change nothing", async () => {
    const { project } = await withOne();
    const push = scenarioImportBody.parse({ groups: [{ title: "Epic", jiraKey: "HDPI-1", scenarios: [{ title: "New", recipe: RECIPE }] }] });

    await expect(replaceScenarios(prisma, ALICE.oid, project.id, push, { prune: false })).rejects.toMatchObject({ status: 400 });
    expect(await prisma.feedbackScenario.count()).toBe(1);
  });

  it("should refuse a merge that takes the project past a limit, naming it", async () => {
    const { project } = await withOne();
    const groups = Array.from({ length: 50 }, (_, index) => ({ title: `New ${index}`, scenarios: [] }));

    await expect(replaceScenarios(prisma, ALICE.oid, project.id, scenarioImportBody.parse({ groups }), { prune: false })).rejects.toMatchObject({
      status: 400,
      message: "at most 50 epics"
    });
    expect(await prisma.feedbackScenarioGroup.count()).toBe(1);

    const stories = Array.from({ length: 100 }, (_, index) => ({ title: `S${index}`, story: "s" }));
    await expect(
      replaceScenarios(prisma, ALICE.oid, project.id, scenarioImportBody.parse({ groups: [{ title: "Epic", jiraKey: "HDPI-1", scenarios: stories }] }), {
        prune: false
      })
    ).rejects.toMatchObject({ status: 400, message: "at most 100 stories in an epic" });
    expect(await prisma.feedbackScenario.count()).toBe(1);
  });

  it("should put what is new after the highest position, not after the count, when a delete left a gap", async () => {
    const { project, epic } = await withOne();
    await addScenarios(prisma, ALICE.oid, epic.id, [
      { title: "B", story: "b" },
      { title: "C", story: "c" }
    ]);
    const [group] = await listScenarioGroups(prisma, ALICE.oid, project.id);
    await deleteScenario(prisma, ALICE.oid, group?.scenarios[1]?.id as string);
    const second = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Second" });
    const third = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Third" });
    await deleteScenarioGroup(prisma, ALICE.oid, second.id);

    await replaceScenarios(
      prisma,
      ALICE.oid,
      project.id,
      scenarioImportBody.parse({
        groups: [
          { title: "Epic", jiraKey: "HDPI-1", scenarios: [{ title: "D", story: "d" }] },
          { title: "Fourth", scenarios: [] }
        ]
      }),
      { prune: false }
    );

    const groups = await listScenarioGroups(prisma, ALICE.oid, project.id);
    expect(groups.map((g) => [g.title, g.position])).toEqual([
      ["Epic", 0],
      ["Third", 2],
      ["Fourth", 3]
    ]);
    expect(groups[0]?.scenarios.map((s) => [s.title, s.position])).toEqual([
      ["A", 0],
      ["C", 2],
      ["D", 3]
    ]);
    expect(third.id).toBe(groups[1]?.id);
  });
});

describe("an epic that is already there", () => {
  it("should refuse adding an epic whose Jira key the project has, and an import naming one twice", async () => {
    const project = await setUp();
    await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "One", jiraKey: "HDPI-1" });

    await expect(addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Again", jiraKey: "HDPI-1" })).rejects.toMatchObject({
      status: 400,
      message: "that epic is already here"
    });
    const twice = scenarioImportBody.parse({
      groups: [
        { title: "A", jiraKey: "HDPI-9", scenarios: [] },
        { title: "B", jiraKey: "HDPI-9", scenarios: [] }
      ]
    });
    expect(await status(replaceScenarios(prisma, ALICE.oid, project.id, twice))).toBe(400);
    expect(await prisma.feedbackScenarioGroup.count()).toBe(1);
  });

  it("should add an epic and the stories that fit in one step, and say how many were left out", async () => {
    const project = await setUp();
    const stories = Array.from({ length: 105 }, (_, index) => ({ title: `S${index}`, jiraKey: `HDPI-${index + 10}`, story: "s" }));

    const added = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Big", jiraKey: "HDPI-1" }, stories);

    expect(added).toMatchObject({ added: 100, skipped: 0, left: 5 });
    expect(await prisma.feedbackScenario.count({ where: { groupId: added.id } })).toBe(100);
  });

  it("should add no epic when the project has no live link for its stories", async () => {
    const project = await setUp();
    for (const link of project.links) {
      await revokeLink(prisma, ALICE.oid, project.id, link.id);
    }

    expect(await status(addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic" }, [{ title: "A", story: "a" }]))).toBe(400);
    expect(await prisma.feedbackScenarioGroup.count()).toBe(0);
  });

  it("should add the stories that fit and report the rest when an import goes past the project's limit", async () => {
    const project = await setUp();
    const epic = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Epic" });
    const stories = Array.from({ length: 102 }, (_, index) => ({ title: `S${index}`, story: "s" }));

    expect(await status(addScenarios(prisma, ALICE.oid, epic.id, stories))).toBe(400);
    expect(await addScenarios(prisma, ALICE.oid, epic.id, stories, { partial: true })).toEqual({ added: 100, skipped: 0, left: 2 });
  });
});
