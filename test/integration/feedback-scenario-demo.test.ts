import { beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import { listReviewerScenarios } from "../../src/feedback/reviewer-run-store.ts";
import { scenarioImportJson } from "../../src/feedback/scenario-export.ts";
import {
  demoImageTarget,
  listLiveLinks,
  listScenarioGroups,
  replaceScenarios,
  reviewerDemoImagePath,
  reviewerDemoScript,
  updateScenario
} from "../../src/feedback/scenario-store.ts";
import { scenarioImportBody } from "../../src/feedback/schemas.ts";
import { archiveProject, createProject, revokeLink } from "../../src/feedback/store.ts";
import { insertUser, person, prisma, resetDatabase } from "./database.ts";

/**
 * A scenario's demo script through Postgres. Alice owns the project, Bob is on its team, and Carol reviews through a
 * link.
 */

const ALICE = person("alice");
const BOB = person("bob");
const CAROL = person("carol");

const RECIPE = { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/begin" };
const DEMO = {
  goLive: ["Sign in before you share your screen"],
  opening: "I am going to show how a landlord builds a rent statement.",
  sections: [
    {
      title: "Walkthrough",
      steps: [
        {
          say: "I start on the page that asks when the statement begins.",
          do: "Enter 1 9 2026",
          images: [{ name: "s01-start.png", caption: "The start date" }]
        }
      ]
    }
  ]
};

beforeEach(async () => {
  await resetDatabase();
  for (const who of [ALICE, BOB, CAROL]) {
    await insertUser(who);
  }
});

async function setUp() {
  const project = await createProject(prisma, ALICE.oid, {
    name: "Rent statement prototype",
    links: [
      { label: "Version 1", targetUrl: "https://rent-v1.herokuapp.com/start", prototypeVersion: null },
      { label: "Version 2", targetUrl: "https://rent-v2.herokuapp.com/start", prototypeVersion: null }
    ],
    memberOids: [BOB.oid],
    maskInputs: false,
    retentionDays: 90
  });
  await replaceScenarios(
    prisma,
    ALICE.oid,
    project.id,
    scenarioImportBody.parse({
      groups: [
        {
          title: "Rent arrears",
          scenarios: [
            { title: "A landlord builds a rent statement", story: "As a landlord I want to build a rent statement.", recipe: RECIPE, demo: DEMO },
            { title: "No script", story: "As a landlord", recipe: RECIPE },
            { title: "Other link", story: "As a landlord", recipe: RECIPE, demo: DEMO, linkLabel: "Version 2" }
          ]
        }
      ]
    })
  );
  const scenarios = (await listScenarioGroups(prisma, ALICE.oid, project.id))[0]?.scenarios ?? [];
  const byTitle = (title: string) => scenarios.find((scenario) => scenario.title === title)?.id as string;
  return {
    project,
    token: project.links[0]?.token as string,
    withDemo: byTitle("A landlord builds a rent statement"),
    without: byTitle("No script"),
    other: byTitle("Other link")
  };
}

async function status(work: Promise<unknown>): Promise<number | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof HttpError ? error.status : -1;
  }
}

async function demoOf(viewerOid: string, projectId: string, title: string) {
  const groups = await listScenarioGroups(prisma, viewerOid, projectId);
  return groups.flatMap((group) => group.scenarios).find((scenario) => scenario.title === title)?.demo;
}

describe("a scenario's demo through the import", () => {
  it("should keep a demo an import leaves out, when pruning and when not", async () => {
    const { project } = await setUp();
    const bare = scenarioImportBody.parse({
      groups: [{ title: "Rent arrears", scenarios: [{ title: "A landlord builds a rent statement", story: "Changed story", recipe: RECIPE }] }]
    });

    await replaceScenarios(prisma, BOB.oid, project.id, bare, { prune: false });
    expect(await demoOf(ALICE.oid, project.id, "A landlord builds a rent statement")).toEqual(DEMO);

    await replaceScenarios(prisma, BOB.oid, project.id, bare);
    expect(await demoOf(ALICE.oid, project.id, "A landlord builds a rent statement")).toEqual(DEMO);
  });

  it("should remove a demo an import gives as null", async () => {
    const { project } = await setUp();
    const cleared = scenarioImportBody.parse({
      groups: [{ title: "Rent arrears", scenarios: [{ title: "A landlord builds a rent statement", demo: null }] }]
    });

    await replaceScenarios(prisma, ALICE.oid, project.id, cleared, { prune: false });

    expect(await demoOf(ALICE.oid, project.id, "A landlord builds a rent statement")).toBeNull();
  });

  it("should put back what it exports unchanged, demo and all", async () => {
    const { project } = await setUp();
    const exported = scenarioImportJson(await listScenarioGroups(prisma, ALICE.oid, project.id), await listLiveLinks(prisma, ALICE.oid, project.id));

    await replaceScenarios(prisma, ALICE.oid, project.id, scenarioImportBody.parse(JSON.parse(JSON.stringify(exported))));

    const again = scenarioImportJson(await listScenarioGroups(prisma, ALICE.oid, project.id), await listLiveLinks(prisma, ALICE.oid, project.id));
    expect(again).toEqual(exported);
    expect(again.groups[0]?.scenarios[0]?.demo).toEqual(DEMO);
    expect(again.groups[0]?.scenarios[1]).not.toHaveProperty("demo");
  });

  it("should set and remove a demo a scenario at a time", async () => {
    const { project, without } = await setUp();

    await updateScenario(prisma, BOB.oid, without, { demo: DEMO });
    expect(await demoOf(ALICE.oid, project.id, "No script")).toEqual(DEMO);

    await updateScenario(prisma, BOB.oid, without, { title: "Still no script" });
    expect(await demoOf(ALICE.oid, project.id, "Still no script")).toEqual(DEMO);

    await updateScenario(prisma, BOB.oid, without, { demo: null });
    expect(await demoOf(ALICE.oid, project.id, "Still no script")).toBeNull();
  });
});

describe("a scenario's demo for a reviewer", () => {
  it("should give a reviewer the demo of the link's scenarios, and say which have one", async () => {
    const { token } = await setUp();

    const scenarios = (await listReviewerScenarios(prisma, CAROL.oid, token)).flatMap((group) => group.scenarios);

    expect(scenarios.map((scenario) => [scenario.title, scenario.hasDemo])).toEqual([
      ["A landlord builds a rent statement", true],
      ["No script", false]
    ]);
    expect(scenarios[0]?.demo).toEqual(DEMO);
    expect(scenarios[1]?.demo).toBeNull();
  });
});

describe("a demo's pictures", () => {
  it("should let the team write a picture under the project and the scenario", async () => {
    const { project, withDemo } = await setUp();

    expect(await demoImageTarget(prisma, BOB.oid, project.id, withDemo, "s01-start.png")).toBe(`${project.id}/scenario-demo/${withDemo}/s01-start.png`);
  });

  it("should refuse a picture from anyone off the team, as not found", async () => {
    const { project, withDemo } = await setUp();

    expect(await status(demoImageTarget(prisma, CAROL.oid, project.id, withDemo, "s01-start.png"))).toBe(404);
  });

  it("should refuse a picture for another project's scenario, as not found", async () => {
    const { withDemo } = await setUp();
    const { project: second } = await setUp();

    expect(await status(demoImageTarget(prisma, ALICE.oid, second.id, withDemo, "s01-start.png"))).toBe(404);
  });

  it("should refuse a picture on an archived project, and a name the demo cannot hold", async () => {
    const { project, withDemo } = await setUp();

    expect(await status(demoImageTarget(prisma, ALICE.oid, project.id, withDemo, "../s01.png"))).toBe(400);
    await archiveProject(prisma, ALICE.oid, project.id);
    expect(await status(demoImageTarget(prisma, ALICE.oid, project.id, withDemo, "s01-start.png"))).toBe(409);
  });

  it("should give a reviewer the path of a picture the link's scenario's demo shows", async () => {
    const { project, token, withDemo } = await setUp();

    expect(await reviewerDemoImagePath(prisma, CAROL.oid, token, withDemo, "s01-start.png")).toBe(`${project.id}/scenario-demo/${withDemo}/s01-start.png`);
  });

  it("should refuse a picture the demo does not show, a scenario with no demo, and a scenario of another link", async () => {
    const { token, withDemo, without, other } = await setUp();

    expect(await status(reviewerDemoImagePath(prisma, CAROL.oid, token, withDemo, "s02-other.png"))).toBe(404);
    expect(await status(reviewerDemoImagePath(prisma, CAROL.oid, token, without, "s01-start.png"))).toBe(404);
    expect(await status(reviewerDemoImagePath(prisma, CAROL.oid, token, other, "s01-start.png"))).toBe(404);
    expect(await status(reviewerDemoImagePath(prisma, CAROL.oid, token, "not-a-uuid", "s01-start.png"))).toBe(404);
  });

  it("should refuse a picture through a link that has been turned off, or a token nobody holds", async () => {
    const { project, token, withDemo } = await setUp();

    expect(await status(reviewerDemoImagePath(prisma, CAROL.oid, "x".repeat(43), withDemo, "s01-start.png"))).toBe(404);
    await revokeLink(prisma, ALICE.oid, project.id, project.links[0]?.id as string);
    expect(await status(reviewerDemoImagePath(prisma, CAROL.oid, token, withDemo, "s01-start.png"))).toBe(404);
  });
});

describe("a demo script in a tab of its own", () => {
  it("should give a reviewer the title and demo of a scenario of their link", async () => {
    const { token, withDemo } = await setUp();

    expect(await reviewerDemoScript(prisma, CAROL.oid, token, withDemo)).toEqual({ title: "A landlord builds a rent statement", demo: DEMO });
  });

  it("should refuse a scenario with no demo, one of another link and an id that is not one, as not found", async () => {
    const { token, without, other } = await setUp();

    expect(await status(reviewerDemoScript(prisma, CAROL.oid, token, without))).toBe(404);
    expect(await status(reviewerDemoScript(prisma, CAROL.oid, token, other))).toBe(404);
    expect(await status(reviewerDemoScript(prisma, CAROL.oid, token, "not-a-uuid"))).toBe(404);
  });

  it("should refuse a script through a link that has been turned off, or a token nobody holds", async () => {
    const { project, token, withDemo } = await setUp();

    expect(await status(reviewerDemoScript(prisma, CAROL.oid, "x".repeat(43), withDemo))).toBe(404);
    await revokeLink(prisma, ALICE.oid, project.id, project.links[0]?.id as string);
    expect(await status(reviewerDemoScript(prisma, CAROL.oid, token, withDemo))).toBe(404);
  });
});
