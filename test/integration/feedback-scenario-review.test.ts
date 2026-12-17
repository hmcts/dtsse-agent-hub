import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "../../src/agent-api/http.ts";
import { MAX_RUNS_PER_WINDOW } from "../../src/feedback/limits.ts";
import { startRecording } from "../../src/feedback/recording-store.ts";
import {
  consumeScenarioRun,
  executeScenarioRun,
  getScenarioRun,
  listReviewerScenarios,
  RUN_COOKIES_SECONDS,
  readScenarioRun,
  STALE_QUEUED_MS,
  STALE_RUNNING_MS,
  startScenarioRun
} from "../../src/feedback/reviewer-run-store.ts";
import { changeScenarioSecret } from "../../src/feedback/scenario-run-store.ts";
import { addScenarioGroup, addScenarios, listScenarioGroups, replaceScenarios } from "../../src/feedback/scenario-store.ts";
import { scenarioImportBody } from "../../src/feedback/schemas.ts";
import { createProject, revokeLink, setSignInOrigins } from "../../src/feedback/store.ts";
import { sweepFeedback } from "../../src/feedback/sweep.ts";
import { createThread, listThreads } from "../../src/feedback/thread-store.ts";
import { insertUser, person, prisma, resetDatabase } from "./database.ts";

/**
 * A reviewer working through a scenario, through Postgres. Alice owns the project, Bob is on its team; Carol and Dan
 * are reviewers holding its first link, and Erin holds nothing.
 */

const ALICE = person("alice");
const BOB = person("bob");
const CAROL = person("carol");
const ERIN = person("erin");

const RECIPE = {
  steps: [
    { label: "Open", browser: [{ goto: "/" }] },
    { label: "Sign in", browser: [{ goto: "/in" }] }
  ],
  start: "/begin"
};
const ANCHOR = { selector: "#a", text: "t", tag: "p", rect: { x: 1, y: 2, width: 3, height: 4 }, viewport: { width: 1280, height: 800 } };
const SECRET = "integration-session-secret";
const COOKIE = {
  name: "session",
  value: "session-cookie-value-not-to-be-stored-in-clear",
  domain: "claims-v1.herokuapp.com",
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax" as const
};

let saved: string | undefined;

beforeEach(async () => {
  saved = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = SECRET;
  await resetDatabase();
  for (const who of [ALICE, BOB, CAROL, ERIN]) {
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
    links: [
      { label: "Version 1", targetUrl: "https://claims-v1.herokuapp.com/start", prototypeVersion: null },
      { label: "Version 2", targetUrl: "https://claims-v2.herokuapp.com/", prototypeVersion: null }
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
          title: "Epic",
          jiraKey: "HDPI-1",
          scenarios: [
            { title: "A", story: "Story A", recipe: RECIPE },
            { title: "B", story: "Story B", recipe: RECIPE },
            { title: "Other link", story: "Story C", recipe: RECIPE, linkLabel: "Version 2" }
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
    otherToken: project.links[1]?.token as string,
    a: byTitle("A"),
    b: byTitle("B"),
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

const done = { status: "done" as const, startPath: "/begin?x=1", cookies: [COOKIE], signInCookies: {} };

describe("the scenarios a reviewer is shown", () => {
  it("should list the link's groups and scenarios without their recipe, for a reviewer and the team", async () => {
    const { token, otherToken } = await setUp();

    const groups = await listReviewerScenarios(prisma, CAROL.oid, token);

    expect(groups).toEqual([
      {
        id: expect.any(String),
        title: "Epic",
        jiraKey: "HDPI-1",
        scenarios: [
          {
            id: expect.any(String),
            title: "A",
            jiraKey: null,
            story: "Story A",
            background: "",
            acceptanceCriteria: [],
            hasSetUp: true,
            hasDemo: false,
            demo: null
          },
          {
            id: expect.any(String),
            title: "B",
            jiraKey: null,
            story: "Story B",
            background: "",
            acceptanceCriteria: [],
            hasSetUp: true,
            hasDemo: false,
            demo: null
          }
        ]
      }
    ]);
    expect(JSON.stringify(groups)).not.toContain("recipe");
    expect((await listReviewerScenarios(prisma, BOB.oid, otherToken))[0]?.scenarios.map((scenario) => scenario.title)).toEqual(["Other link"]);
  });

  it("should list a story with no set-up, and an epic with no stories, and refuse to start the story", async () => {
    const { project, token } = await setUp();
    const { id: groupId } = await addScenarioGroup(prisma, ALICE.oid, project.id, { title: "Bare epic" });
    const [first] = await listReviewerScenarios(prisma, CAROL.oid, token);
    const unsetUp = await addScenarios(prisma, ALICE.oid, first?.id as string, [{ title: "No recipe", story: "As a clerk" }]);
    const groups = await listReviewerScenarios(prisma, CAROL.oid, token);
    const bare = groups.flatMap((group) => group.scenarios).find((scenario) => scenario.title === "No recipe");

    expect(unsetUp).toEqual({ added: 1, skipped: 0, left: 0 });
    expect(bare?.hasSetUp).toBe(false);
    expect(groups.find((group) => group.id === groupId)?.scenarios).toEqual([]);
    expect(await status(startScenarioRun(prisma, CAROL.oid, token, bare?.id as string))).toBe(409);
  });

  it("should list nothing for a link with none, and refuse a person with no hold on the link", async () => {
    const { project, token } = await setUp();
    await replaceScenarios(
      prisma,
      ALICE.oid,
      project.id,
      scenarioImportBody.parse({ groups: [{ title: "Epic", scenarios: [{ title: "X", story: "s", recipe: RECIPE, linkLabel: "Version 2" }] }] })
    );

    expect(await listReviewerScenarios(prisma, CAROL.oid, token)).toEqual([]);
    expect(await status(listReviewerScenarios(prisma, CAROL.oid, "x".repeat(43)))).toBe(404);
    expect(await status(listReviewerScenarios(prisma, CAROL.oid, "short"))).toBe(404);
  });

  it("should refuse a revoked link", async () => {
    const { project, token } = await setUp();
    await revokeLink(prisma, ALICE.oid, project.id, project.links[0]?.id as string);

    expect(await status(listReviewerScenarios(prisma, CAROL.oid, token))).toBe(404);
  });
});

describe("starting a run", () => {
  it("should make a queued run for the reviewer with the recipe, the link's origin and the project's secrets", async () => {
    const { project, token, a } = await setUp();
    await changeScenarioSecret(prisma, ALICE.oid, project.id, "PASSWORD", "hunter2");

    const started = await startScenarioRun(prisma, CAROL.oid, token, a);

    expect(started.scenario).toEqual({ recipe: RECIPE, target: "https://claims-v1.herokuapp.com", signInOrigins: [], secrets: { PASSWORD: "hunter2" } });
    expect(await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: started.id } })).toMatchObject({
      scenarioId: a,
      reviewerOid: CAROL.oid,
      status: "queued",
      progress: { stepCount: 2, labels: [] },
      cookies: null
    });
  });

  it("should carry the project's own sign-in origins to the run", async () => {
    const { project, token, a } = await setUp();
    await setSignInOrigins(prisma, ALICE.oid, project.id, ["https://idam-sim.example.com"]);

    const started = await startScenarioRun(prisma, CAROL.oid, token, a);

    expect(started.scenario.signInOrigins).toEqual(["https://idam-sim.example.com"]);
  });

  it("should refuse a scenario of another link, one that is not there, and a person with no hold on the link", async () => {
    const { token, other, a } = await setUp();

    expect(await status(startScenarioRun(prisma, CAROL.oid, token, other))).toBe(404);
    expect(await status(startScenarioRun(prisma, CAROL.oid, token, "not-a-uuid"))).toBe(404);
    expect(await status(startScenarioRun(prisma, CAROL.oid, token, "00000000-0000-4000-8000-000000000000"))).toBe(404);
    expect(await status(startScenarioRun(prisma, ERIN.oid, "x".repeat(43), a))).toBe(404);
  });

  it("should refuse a second run while the reviewer has one queued or running, whichever scenario it is for", async () => {
    const { token, a, b } = await setUp();
    const first = await startScenarioRun(prisma, CAROL.oid, token, a);

    expect(await status(startScenarioRun(prisma, CAROL.oid, token, b))).toBe(409);
    await prisma.feedbackScenarioRun.update({ where: { id: first.id }, data: { status: "running" } });
    expect(await status(startScenarioRun(prisma, CAROL.oid, token, b))).toBe(409);
    expect(await status(startScenarioRun(prisma, BOB.oid, token, b))).toBeUndefined();
  });

  it("should let a second run start once the first has finished", async () => {
    const { token, a, b } = await setUp();
    const first = await startScenarioRun(prisma, CAROL.oid, token, a);
    await prisma.feedbackScenarioRun.update({ where: { id: first.id }, data: { status: "failed" } });

    expect(await status(startScenarioRun(prisma, CAROL.oid, token, b))).toBeUndefined();
  });

  it("should fail a run that has been queued too long and let the reviewer start another", async () => {
    const { token, a, b } = await setUp();
    const stale = await startScenarioRun(prisma, CAROL.oid, token, a, new Date(Date.now() - STALE_QUEUED_MS - 1000));

    const next = await startScenarioRun(prisma, CAROL.oid, token, b);

    expect(next.id).not.toBe(stale.id);
    expect(await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: stale.id } })).toMatchObject({
      status: "failed",
      error: "the run did not finish"
    });
  });

  it("should keep a run that has been queued long but began running recently, and fail one running past the runner's request", async () => {
    const { token, a, b } = await setUp();
    const first = await startScenarioRun(prisma, CAROL.oid, token, a, new Date(Date.now() - STALE_QUEUED_MS - 1000));
    await prisma.feedbackScenarioRun.update({ where: { id: first.id }, data: { status: "running", runningAt: new Date() } });

    expect(await status(startScenarioRun(prisma, CAROL.oid, token, b))).toBe(409);

    await prisma.feedbackScenarioRun.update({ where: { id: first.id }, data: { runningAt: new Date(Date.now() - STALE_RUNNING_MS - 1000) } });
    expect(await status(startScenarioRun(prisma, CAROL.oid, token, b))).toBeUndefined();
    expect(await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
      status: "failed",
      error: "the run did not finish"
    });
  });

  it("should refuse a reviewer's run past the limit for the window with the 429 threads and recordings give", async () => {
    const { token, a } = await setUp();
    for (let index = 0; index < MAX_RUNS_PER_WINDOW; index += 1) {
      const run = await startScenarioRun(prisma, CAROL.oid, token, a);
      await prisma.feedbackScenarioRun.update({ where: { id: run.id }, data: { status: "failed" } });
    }

    expect(await status(startScenarioRun(prisma, CAROL.oid, token, a))).toBe(429);
    expect(await status(startScenarioRun(prisma, BOB.oid, token, a))).toBeUndefined();
  });

  it("should refuse while the session secret is not set", async () => {
    const { token, a } = await setUp();
    delete process.env.SESSION_SECRET;

    expect(await status(startScenarioRun(prisma, CAROL.oid, token, a))).toBe(503);
  });
});

describe("running", () => {
  it("should record each step as it begins, then keep the cookies sealed and mark the run ready", async () => {
    const { token, a } = await setUp();
    const started = await startScenarioRun(prisma, CAROL.oid, token, a);

    await executeScenarioRun(prisma, started, {
      run: async (_scenario, onProgress) => {
        onProgress({ index: 0, label: "Open" });
        onProgress({ index: 1, label: "Sign in" });
        return done;
      }
    });

    const row = await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: started.id } });
    expect(row).toMatchObject({ status: "ready", progress: { stepCount: 2, labels: ["Open", "Sign in"] }, error: null });
    expect(row.finishedAt).not.toBeNull();
    expect(row.cookies).not.toBeNull();
    expect(row.cookies).not.toContain(COOKIE.value);
    expect(await getScenarioRun(prisma, CAROL.oid, token, started.id)).toEqual({
      id: started.id,
      scenarioId: a,
      status: "ready",
      steps: ["Open", "Sign in"],
      stepCount: 2,
      error: null
    });
  });

  it("should mark the run failed with the runner's error, cut to 2000 characters, and keep no cookies", async () => {
    const { token, a } = await setUp();
    const started = await startScenarioRun(prisma, CAROL.oid, token, a);

    await executeScenarioRun(prisma, started, { run: async () => ({ status: "failed", index: 1, error: "x".repeat(3000) }) });

    const row = await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: started.id } });
    expect(row).toMatchObject({ status: "failed", cookies: null });
    expect(row.error).toHaveLength(2000);
  });

  it("should mark the run failed with the hub's words when the runner cannot be used, and generally for anything else", async () => {
    const { token, a, b } = await setUp();
    const first = await startScenarioRun(prisma, CAROL.oid, token, a);
    await executeScenarioRun(prisma, first, {
      run: async () => {
        throw new HttpError(503, "the scenario runner is busy; try again shortly");
      }
    });
    const second = await startScenarioRun(prisma, CAROL.oid, token, b);
    await executeScenarioRun(prisma, second, {
      run: async () => {
        throw new Error("connect ECONNREFUSED 10.0.0.1:443 with a password in it");
      }
    });

    expect((await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: first.id } })).error).toBe("the scenario runner is busy; try again shortly");
    expect((await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: second.id } })).error).toBe("the scenario could not be run");
  });

  it("should leave a run the stale check already failed as it is", async () => {
    const { token, a } = await setUp();
    const started = await startScenarioRun(prisma, CAROL.oid, token, a);
    await prisma.feedbackScenarioRun.update({ where: { id: started.id }, data: { status: "failed", error: "the run did not finish" } });

    await executeScenarioRun(prisma, started, { run: async () => done });

    expect(await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: started.id } })).toMatchObject({ status: "failed", cookies: null });
  });

  it("should run the recipe through the default orchestration, which refuses a target the hub may not reach", async () => {
    const { token, a } = await setUp();
    await prisma.feedbackLink.updateMany({ data: { origin: "https://localhost" } });
    const started = await startScenarioRun(prisma, CAROL.oid, token, a);

    await executeScenarioRun(prisma, started);

    expect(await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: started.id } })).toMatchObject({
      status: "failed",
      error: "https://localhost must be on the public internet"
    });
  });
});

describe("reading a run", () => {
  it("should show a reviewer only their own run, on its own link and scenario", async () => {
    const { token, otherToken, a } = await setUp();
    const started = await startScenarioRun(prisma, CAROL.oid, token, a);

    expect(await getScenarioRun(prisma, CAROL.oid, token, started.id)).toMatchObject({ id: started.id, status: "queued", steps: [], stepCount: 2 });
    expect(await status(getScenarioRun(prisma, BOB.oid, token, started.id))).toBe(404);
    expect(await status(getScenarioRun(prisma, CAROL.oid, otherToken, started.id))).toBe(404);
    expect(await status(getScenarioRun(prisma, CAROL.oid, token, "not-a-uuid"))).toBe(404);
  });

  it("should read a run that went stale as failed, and keep it failed", async () => {
    const { token, a } = await setUp();
    const started = await startScenarioRun(prisma, CAROL.oid, token, a, new Date(Date.now() - STALE_QUEUED_MS - 1000));

    expect(await getScenarioRun(prisma, CAROL.oid, token, started.id)).toMatchObject({ status: "failed", error: "the run did not finish" });
    expect((await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: started.id } })).status).toBe("failed");
  });
});

describe("handing the cookies over", () => {
  async function ready() {
    const made = await setUp();
    const started = await startScenarioRun(prisma, CAROL.oid, made.token, made.a);
    await executeScenarioRun(prisma, started, { run: async () => done });
    return { ...made, runId: started.id };
  }

  it("should give the reviewer the run's cookies once, then nothing", async () => {
    const { token, runId } = await ready();

    const first = await consumeScenarioRun(prisma, { token, runId, oid: CAROL.oid, sessionSecret: SECRET });
    const second = await consumeScenarioRun(prisma, { token, runId, oid: CAROL.oid, sessionSecret: SECRET });

    expect(first).toEqual({ startPath: "/begin?x=1", cookies: [COOKIE], signInCookies: {} });
    expect(second).toBeUndefined();
    expect(await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "consumed", cookies: null });
  });

  it("should let the run be read without taking it, until it is consumed", async () => {
    const { token, runId } = await ready();
    const request = { token, runId, oid: CAROL.oid, sessionSecret: SECRET };

    expect(await readScenarioRun(prisma, request)).toEqual({ startPath: "/begin?x=1", cookies: [COOKIE], signInCookies: {} });
    expect(await readScenarioRun(prisma, { ...request, oid: BOB.oid })).toBeUndefined();
    expect(await consumeScenarioRun(prisma, request)).toBeDefined();
    expect(await readScenarioRun(prisma, request)).toBeUndefined();
  });

  it("should give one winner when two requests race for the same run", async () => {
    const { token, runId } = await ready();

    const taken = await Promise.all(Array.from({ length: 5 }, () => consumeScenarioRun(prisma, { token, runId, oid: CAROL.oid, sessionSecret: SECRET })));

    expect(taken.filter((result) => result !== undefined)).toHaveLength(1);
  });

  it("should give nothing to someone else, for another link, for a run that is not ready, or for what is not an id", async () => {
    const { token, otherToken, runId, b } = await ready();
    const pending = await startScenarioRun(prisma, CAROL.oid, token, b);

    expect(await consumeScenarioRun(prisma, { token, runId, oid: BOB.oid, sessionSecret: SECRET })).toBeUndefined();
    expect(await consumeScenarioRun(prisma, { token: otherToken, runId, oid: CAROL.oid, sessionSecret: SECRET })).toBeUndefined();
    expect(await consumeScenarioRun(prisma, { token, runId: pending.id, oid: CAROL.oid, sessionSecret: SECRET })).toBeUndefined();
    expect(await consumeScenarioRun(prisma, { token, runId: "nope", oid: CAROL.oid, sessionSecret: SECRET })).toBeUndefined();
    expect(await consumeScenarioRun(prisma, { token, runId, oid: CAROL.oid, sessionSecret: SECRET })).toBeDefined();
  });

  it("should give nothing once the cookies have waited ten minutes", async () => {
    const { token, runId } = await ready();
    await prisma.feedbackScenarioRun.update({ where: { id: runId }, data: { finishedAt: new Date(Date.now() - (RUN_COOKIES_SECONDS + 5) * 1000) } });

    expect(await consumeScenarioRun(prisma, { token, runId, oid: CAROL.oid, sessionSecret: SECRET })).toBeUndefined();
  });

  it("should give nothing, and keep the run, when the session secret has changed", async () => {
    const { token, runId } = await ready();

    expect(await consumeScenarioRun(prisma, { token, runId, oid: CAROL.oid, sessionSecret: "rotated" })).toBeUndefined();
    expect((await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("ready");
  });

  it("should give nothing for a sealed run copied onto another run's row", async () => {
    const { token, runId, b } = await ready();
    const other = await startScenarioRun(prisma, BOB.oid, token, b);
    const row = await prisma.feedbackScenarioRun.findUniqueOrThrow({ where: { id: runId } });
    await prisma.feedbackScenarioRun.update({ where: { id: other.id }, data: { status: "ready", cookies: row.cookies, finishedAt: new Date() } });

    expect(await consumeScenarioRun(prisma, { token, runId: other.id, oid: BOB.oid, sessionSecret: SECRET })).toBeUndefined();
  });
});

describe("tagging feedback with the scenario", () => {
  const input = (scenarioId: string | null) => ({
    pagePath: "/check",
    pageTitle: null,
    anchor: ANCHOR,
    body: "Hello",
    snapshot: false,
    recordingId: null,
    offsetMs: null,
    scenarioId
  });

  it("should tag a thread and a recording with a scenario of the link, and show its title", async () => {
    const { token, a } = await setUp();

    const { thread } = await createThread(prisma, CAROL.oid, token, input(a));
    const recording = await startRecording(prisma, CAROL.oid, token, new Date(), a);

    expect(thread.scenario).toEqual({ id: a, title: "A" });
    expect(recording.scenario).toEqual({ id: a, title: "A" });
  });

  it("should leave a thread and a recording untagged when none is given", async () => {
    const { token } = await setUp();

    expect((await createThread(prisma, CAROL.oid, token, input(null))).thread.scenario).toBeNull();
    expect((await startRecording(prisma, CAROL.oid, token)).scenario).toBeNull();
  });

  it("should refuse a scenario of another link, and one that is not there", async () => {
    const { token, other } = await setUp();

    expect(await status(createThread(prisma, CAROL.oid, token, input(other)))).toBe(400);
    expect(await status(startRecording(prisma, CAROL.oid, token, new Date(), other))).toBe(400);
    expect(await status(createThread(prisma, CAROL.oid, token, input("00000000-0000-4000-8000-000000000000")))).toBe(400);
    expect(await prisma.feedbackThread.count()).toBe(0);
    expect(await prisma.feedbackRecording.count()).toBe(0);
  });

  it("should let the team narrow the project's threads to one scenario", async () => {
    const { project, token, a, b } = await setUp();
    await createThread(prisma, CAROL.oid, token, input(a));
    await createThread(prisma, CAROL.oid, token, input(b));
    await createThread(prisma, CAROL.oid, token, input(null));

    const forA = await listThreads(prisma, BOB.oid, { projectId: project.id }, { scenarioId: a });

    expect(forA.map((thread) => thread.scenario?.title)).toEqual(["A"]);
    expect(await listThreads(prisma, BOB.oid, { projectId: project.id }, { scenarioId: "not-a-uuid" })).toEqual([]);
    expect(await listThreads(prisma, BOB.oid, { projectId: project.id })).toHaveLength(3);
  });
});

describe("sweeping runs", () => {
  it("should delete the runs a day old and keep newer ones", async () => {
    const { token, a, b } = await setUp();
    const old = await startScenarioRun(prisma, CAROL.oid, token, a);
    await prisma.feedbackScenarioRun.update({ where: { id: old.id }, data: { status: "failed", startedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    const fresh = await startScenarioRun(prisma, CAROL.oid, token, b);

    const result = await sweepFeedback(prisma, { deleteBlobs: async () => [], deletePrefix: async () => 0 });

    expect(result?.scenarioRuns).toBe(1);
    expect((await prisma.feedbackScenarioRun.findMany()).map((run) => run.id)).toEqual([fresh.id]);
  });
});
