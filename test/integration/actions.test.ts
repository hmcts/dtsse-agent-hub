import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { listActions } from "../../src/actions/store.ts";
import { sweepActions } from "../../src/actions/sweep.ts";
import { POST as upload } from "../../src/app/api/agent/actions/route.ts";
import { GET as actionInputRoute } from "../../src/app/api/ui/actions/[id]/input/route.ts";
import { actionLogPerson, actions } from "../../src/web/data.ts";
import { devUser, insertUser, prisma } from "./database.ts";
import { call, jsonOf } from "./routes.ts";
import { ALICE, BOB, pod, started, virtualAgentSuite } from "./virtual-agent-suite.ts";

virtualAgentSuite();

afterAll(async () => {
  await prisma.$disconnect();
});

const BASE = Date.parse("2026-12-14T09:00:00.000Z");
const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

function at(offsetMs: number): string {
  return new Date(BASE + offsetMs).toISOString();
}

function action(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: "session-1",
    tool_use_id: id,
    tool_name: "Bash",
    summary: `run ${id}`,
    input: { command: id },
    is_error: false,
    cwd: null,
    repo: null,
    host: "laptop",
    occurred_at: at(0),
    ...overrides
  };
}

async function send(as: typeof ALICE, actions: unknown[]): Promise<Response> {
  return await call(upload, { as, path: "/api/agent/actions", method: "POST", body: { actions } });
}

async function accepted(as: typeof ALICE, actions: unknown[]): Promise<number> {
  const response = await send(as, actions);
  expect(response.status).toBe(200);
  return (await jsonOf<{ accepted: number }>(response)).accepted;
}

const WIDE = { from: new Date(BASE - 100 * DAY_MS), to: new Date(BASE + DAY_MS) };

describe("POST /api/agent/actions", () => {
  it("should store each action for the caller when a batch is sent", async () => {
    expect(await accepted(ALICE, [action("a"), action("b", { repo: "apps/pcs/pcs-api", is_error: true, input: { truncated: "xx" } })])).toBe(2);

    const rows = await prisma.agentAction.findMany({ orderBy: { toolUseId: "asc" } });
    expect(rows.map((row) => [row.userOid, row.virtualAgentId, row.toolUseId, row.isError, row.repo])).toEqual([
      [ALICE.oid, null, "a", false, null],
      [ALICE.oid, null, "b", true, "apps/pcs/pcs-api"]
    ]);
    expect(rows[1]?.input).toEqual({ truncated: "xx" });
    expect(rows[0]?.occurredAt.toISOString()).toBe(at(0));
  });

  it("should store the input of an action that sends it as input_json as it would store input", async () => {
    const { input: _input, ...rest } = action("q", { tool_name: "AskUserQuestion" });
    const answers = { "Leaving V077-V079 free is unsafe: three open PRs claim V077, and any of them?": "Yes" };

    expect(await accepted(ALICE, [{ ...rest, input_json: JSON.stringify({ answers }) }])).toBe(1);

    const [row] = await prisma.agentAction.findMany();
    expect(row?.input).toEqual({ answers });
  });

  it("should count only the new actions when a batch is sent again", async () => {
    await accepted(ALICE, [action("a")]);

    expect(await accepted(ALICE, [action("a"), action("b")])).toBe(1);
    expect(await accepted(ALICE, [action("a"), action("b")])).toBe(0);
    expect(await prisma.agentAction.count()).toBe(2);
  });

  it("should keep the same tool call id for two people when each sends it", async () => {
    await insertUser(BOB);
    await accepted(ALICE, [action("a")]);

    expect(await accepted(BOB, [action("a")])).toBe(1);
  });

  it("should record the virtual agent when its launch token sends the batch", async () => {
    const { id, token } = await started(ALICE, "pcs-api");

    const response = await pod(upload, token, "/api/agent/actions", {}, "POST", { actions: [action("a")] });

    expect(response.status).toBe(200);
    expect(await prisma.agentAction.findFirstOrThrow()).toMatchObject({ userOid: ALICE.oid, virtualAgentId: id });
  });

  it("should keep the action when its virtual agent is deleted", async () => {
    const { id, token } = await started(ALICE, "pcs-api");
    await pod(upload, token, "/api/agent/actions", {}, "POST", { actions: [action("a")] });

    await prisma.virtualAgent.delete({ where: { id } });

    expect((await prisma.agentAction.findFirstOrThrow()).virtualAgentId).toBeNull();
  });

  it("should name the first invalid field when an action is refused", async () => {
    const response = await send(ALICE, [action("a"), action("b", { tool_use_id: "bad id" })]);

    expect(response.status).toBe(400);
    expect((await jsonOf(response)).error).toContain("actions.1.tool_use_id");
    expect(await prisma.agentAction.count()).toBe(0);
  });

  it.each([
    ["summary", "a\u0000b"],
    ["tool_name", "\ud800"],
    ["input", { nested: ["x\u0000"] }]
  ])("should answer 400 and store nothing when %s holds text Postgres cannot store", async (field, value) => {
    const response = await send(ALICE, [action("a"), action("b", { [field]: value })]);

    expect(response.status).toBe(400);
    expect((await jsonOf(response)).error).toContain(`actions.1.${field}`);
    expect(await prisma.agentAction.count()).toBe(0);
  });

  it("should store an input whose numbers jsonb prints in full when the API accepted it", async () => {
    const input = Array.from({ length: 580 }, () => 1e308);

    expect(await accepted(ALICE, [action("a", { input })])).toBe(1);
  });

  it.each(["1999-12-31T23:59:59.000Z", "3000-01-01T00:00:00.000Z", "0000-01-01T00:00:00.000Z"])(
    "should answer 400 when occurred_at is %s",
    async (occurred_at) => {
      const response = await send(ALICE, [action("a", { occurred_at })]);

      expect(response.status).toBe(400);
      expect((await jsonOf(response)).error).toContain("actions.0.occurred_at");
    }
  );

  it("should answer 400 when an input nests thousands of levels deep or holds a huge array", async () => {
    // Written out as text: JSON.stringify of a value this deep can itself overflow a smaller stack than this machine's.
    const body = JSON.stringify({ actions: [action("a", { input: "DEEP" })] }).replace('"DEEP"', `${"[".repeat(5000)}"x"${"]".repeat(5000)}`);
    const deep = await upload(
      new Request("http://localhost:3000/api/agent/actions", {
        method: "POST",
        headers: { "x-dev-user": devUser(ALICE), "content-type": "application/json" },
        body
      }),
      { params: Promise.resolve({}) }
    );

    expect(deep.status).toBe(400);
    expect((await send(ALICE, [action("b", { input: new Array(100_000).fill(0) })])).status).toBe(400);
  });

  it("should answer 400 when the batch is empty", async () => {
    expect((await send(ALICE, [])).status).toBe(400);
  });

  it("should answer 401 when no token is sent", async () => {
    const response = await upload(new Request("http://localhost:3000/api/agent/actions", { method: "POST", body: "{}" }), { params: Promise.resolve({}) });

    expect(response.status).toBe(401);
  });
});

describe("listActions", () => {
  beforeEach(async () => {
    await insertUser(ALICE);
    await insertUser(BOB);
  });

  it("should list one person's actions newest first when filtered by user", async () => {
    await accepted(ALICE, [action("a", { occurred_at: at(0) }), action("b", { occurred_at: at(MINUTE) })]);
    await accepted(BOB, [action("c", { occurred_at: at(2 * MINUTE) })]);

    const mine = await listActions(prisma, { ...WIDE, userOid: ALICE.oid, limit: 10 });
    const everyone = await listActions(prisma, { ...WIDE, limit: 10 });

    expect(mine.rows.map((row) => row.toolUseId)).toEqual(["b", "a"]);
    expect(mine.rows[0]).toMatchObject({ userName: ALICE.name, userEmail: ALICE.email, toolName: "Bash" });
    expect(mine.rows[0]).not.toHaveProperty("input");
    expect(everyone.rows.map((row) => row.toolUseId)).toEqual(["c", "b", "a"]);
    expect(everyone.more).toBe(false);
  });

  it("should list only the actions in the range when filtered by date, from inclusive and to exclusive", async () => {
    await accepted(ALICE, [action("early", { occurred_at: at(-DAY_MS) }), action("in", { occurred_at: at(0) }), action("end", { occurred_at: at(DAY_MS) })]);

    const page = await listActions(prisma, { from: new Date(BASE - DAY_MS), to: new Date(BASE + DAY_MS), limit: 10 });

    expect(page.rows.map((row) => row.toolUseId)).toEqual(["in", "early"]);
  });

  describe("search", () => {
    beforeEach(async () => {
      await accepted(ALICE, [
        action("a", { tool_name: "Bash", summary: "gradle test integration", repo: "apps/pcs/pcs-api", occurred_at: at(0) }),
        action("b", { tool_name: "Edit", summary: "src/main/Claim.java", repo: "apps/pcs/pcs-api", occurred_at: at(MINUTE) }),
        action("c", { tool_name: "Bash", summary: "yarn lint", repo: "apps/xui/ccd-case-ui-toolkit", occurred_at: at(2 * MINUTE) })
      ]);
    });

    async function found(q: string): Promise<string[]> {
      return (await listActions(prisma, { ...WIDE, q, limit: 10 })).rows.map((row) => row.toolUseId);
    }

    it("should match a prefix of a word when q is part typed", async () => {
      expect(await found("grad")).toEqual(["a"]);
    });

    it("should match the tool name and the repo as well as the summary", async () => {
      expect(await found("edit")).toEqual(["b"]);
      expect(await found("pcs")).toEqual(["b", "a"]);
    });

    it("should require every term when q has several", async () => {
      expect(await found("bash pcs")).toEqual(["a"]);
      expect(await found("bash edit")).toEqual([]);
    });

    it("should match nothing when a term matches nothing", async () => {
      expect(await found("bash nonexistent")).toEqual([]);
    });

    it("should apply no text filter when q has no word of two letters or more, or is punctuation alone", async () => {
      expect(await found("&&")).toEqual(["c", "b", "a"]);
      expect(await found("a b")).toEqual(["c", "b", "a"]);
      expect(await found("a. b.")).toEqual(["c", "b", "a"]);
      expect(await found("  ")).toEqual(["c", "b", "a"]);
    });

    it("should ignore a word the database strips to nothing when others are given", async () => {
      expect(await found("edit \u00b2\u00b2")).toEqual(["b"]);
    });

    it("should ignore the punctuation-only words of q when it has others", async () => {
      expect(await found("edit &&")).toEqual(["b"]);
    });

    it("should treat tsquery syntax as plain text when q carries it", async () => {
      expect(await found("bash | !edit")).toEqual([]);
      expect(await found("a'b")).toEqual([]);
    });
  });

  describe("paging", () => {
    it("should return disjoint pages in order when paged by keyset, with ties on occurred_at", async () => {
      const batch = Array.from({ length: 23 }, (_, index) => action(`t${String(index).padStart(2, "0")}`, { occurred_at: at(Math.floor(index / 4) * MINUTE) }));
      await accepted(ALICE, batch);
      await accepted(BOB, [action("bob", { occurred_at: at(MINUTE) })]);

      const seen: string[] = [];
      let before: { occurredAt: Date; id: string } | undefined;
      for (;;) {
        const page = await listActions(prisma, { ...WIDE, limit: 5, ...(before ? { before } : {}) });
        seen.push(...page.rows.map((row) => row.id));
        if (!page.more) {
          break;
        }
        const last = page.rows.at(-1)!;
        before = { occurredAt: last.occurredAt, id: last.id };
      }

      const everything = await prisma.agentAction.findMany();
      const expected = everything.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || Number(b.id - a.id)).map((row) => row.id.toString());
      expect(seen).toEqual(expected);
      expect(new Set(seen).size).toBe(24);
    });

    it("should agree with a plain filter over every row when user, range, search and cursor are combined", async () => {
      const rows = Array.from({ length: 120 }, (_, index) =>
        action(`e${index}`, {
          tool_name: index % 3 === 0 ? "Bash" : "Read",
          summary: index % 5 === 0 ? "gradle build" : `file ${index}`,
          repo: index % 2 === 0 ? "apps/pcs/pcs-api" : null,
          occurred_at: at(((index * 37) % 50) * MINUTE)
        })
      );
      await accepted(ALICE, rows.slice(0, 80));
      await accepted(
        BOB,
        rows.slice(80).map((row, index) => ({ ...row, tool_use_id: `b${index}` }))
      );
      const from = new Date(BASE + 5 * MINUTE);
      const to = new Date(BASE + 40 * MINUTE);

      const page = await listActions(prisma, { userOid: ALICE.oid, from, to, q: "bash pcs", limit: 1000 });
      const cursor = page.rows[3]!;
      const next = await listActions(prisma, {
        userOid: ALICE.oid,
        from,
        to,
        q: "bash pcs",
        before: { occurredAt: cursor.occurredAt, id: cursor.id },
        limit: 1000
      });

      const naive = (await prisma.agentAction.findMany({ where: { userOid: ALICE.oid } }))
        .filter((row) => row.occurredAt >= from && row.occurredAt < to && row.toolName === "Bash" && row.repo === "apps/pcs/pcs-api")
        .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || Number(b.id - a.id))
        .map((row) => row.id.toString());
      expect(page.rows.map((row) => row.id)).toEqual(naive);
      expect(next.rows.map((row) => row.id)).toEqual(naive.slice(4));
      expect(naive.length).toBeGreaterThan(4);
    });
  });
});

describe("actions, the read seam", () => {
  const MEMBER_ALICE = { ...ALICE, tid: "dev", modelRoute: "gateway" as const, actionLogReader: false };
  const READER_BOB = { ...BOB, tid: "dev", modelRoute: "gateway" as const, actionLogReader: true };
  const MEMBER_BOB = { ...READER_BOB, actionLogReader: false };
  const READER_ALICE = { ...MEMBER_ALICE, actionLogReader: true };

  beforeEach(async () => {
    await insertUser(ALICE);
    await insertUser(BOB);
    await accepted(ALICE, [
      action("a1", { occurred_at: at(0), summary: "run the pcs-api build", repo: "apps/pcs/pcs-api" }),
      action("a2", { occurred_at: at(MINUTE), summary: "read the ccd config" })
    ]);
    await accepted(BOB, [action("b1", { occurred_at: at(2 * MINUTE), summary: "run the pcs-api tests" }), action("b2", { occurred_at: at(-2 * DAY_MS) })]);
  });

  const ids = (page: { rows: { toolUseId: string }[] }) => page.rows.map((row) => row.toolUseId);

  it.each([[undefined], [""], [BOB.oid]])("should give a person without the role only their own actions when the request names %j", async (person) => {
    expect(ids(await actions(MEMBER_ALICE, { ...WIDE, limit: 10, ...(person === undefined ? {} : { person }) }))).toEqual(["a2", "a1"]);
  });

  it("should give a reader everybody's actions when the request names nobody", async () => {
    expect(ids(await actions(READER_BOB, { ...WIDE, limit: 10 }))).toEqual(["b1", "a2", "a1", "b2"]);
  });

  it("should give a reader one person's actions when the request names them", async () => {
    expect(ids(await actions(READER_BOB, { ...WIDE, person: ALICE.oid, limit: 10 }))).toEqual(["a2", "a1"]);
    expect(ids(await actions(READER_BOB, { ...WIDE, person: BOB.oid, limit: 10 }))).toEqual(["b1", "b2"]);
  });

  it("should keep the date range when the viewer is a reader and when they lack the role", async () => {
    const range = { from: new Date(BASE - DAY_MS), to: new Date(BASE + DAY_MS), limit: 10 };

    expect(ids(await actions(READER_BOB, range))).toEqual(["b1", "a2", "a1"]);
    expect(ids(await actions(MEMBER_BOB, range))).toEqual(["b1"]);
  });

  it("should search within what the viewer may read when a query is given", async () => {
    expect(ids(await actions(READER_BOB, { ...WIDE, q: "pcs-api", limit: 10 }))).toEqual(["b1", "a1"]);
    expect(ids(await actions(MEMBER_ALICE, { ...WIDE, q: "pcs-api", limit: 10 }))).toEqual(["a1"]);
    expect(ids(await actions(MEMBER_ALICE, { ...WIDE, q: "apps/pcs", limit: 10 }))).toEqual(["a1"]);
  });

  it("should page by the cursor and say whether there is more when the page is full", async () => {
    const first = await actions(READER_ALICE, { ...WIDE, limit: 3 });
    const last = first.rows.at(-1)!;
    const second = await actions(READER_ALICE, { ...WIDE, limit: 3, before: { occurredAt: last.occurredAt, id: last.id } });

    expect([ids(first), first.more]).toEqual([["b1", "a2", "a1"], true]);
    expect([ids(second), second.more]).toEqual([["b2"], false]);
  });

  it("should name the person a reader picked, and nobody when the viewer lacks the role or the oid is unknown or empty", async () => {
    expect(await actionLogPerson(READER_BOB, ALICE.oid)).toEqual({ oid: ALICE.oid, name: ALICE.name });
    expect(await actionLogPerson(READER_BOB, "no-such-oid")).toBeUndefined();
    expect(await actionLogPerson(READER_BOB, "")).toBeUndefined();
    expect(await actionLogPerson(MEMBER_BOB, ALICE.oid)).toBeUndefined();
  });
});

describe("GET /api/ui/actions/{id}/input", () => {
  beforeEach(async () => {
    await insertUser(ALICE);
    await insertUser(BOB);
  });

  async function readInput(as: string, id: string): Promise<Response> {
    const request = new NextRequest(`http://localhost:3000/api/ui/actions/${id}/input`, { headers: { cookie: `ah_dev_persona=${as}` } });
    return await actionInputRoute(request, { params: Promise.resolve({ id }) });
  }

  async function aliceAction(): Promise<string> {
    await accepted(ALICE, [action("a", { input: { command: "ls", deep: { n: 1 } } })]);
    return (await prisma.agentAction.findFirstOrThrow()).id.toString();
  }

  it("should give a person the input when the action is their own", async () => {
    const response = await readInput("alice", await aliceAction());

    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toEqual({ input: { command: "ls", deep: { n: 1 } } });
  });

  it("should give a reader the input when the action is anyone's", async () => {
    expect((await readInput("action-log-reader", await aliceAction())).status).toBe(200);
  });

  it("should answer 404 when the action is another person's and the viewer is no reader", async () => {
    expect((await readInput("bob", await aliceAction())).status).toBe(404);
  });

  it.each(["999999999", "not-a-number", "1234567890123456789"])("should answer 404 when the id %s is no action", async (id) => {
    expect((await readInput("alice", id)).status).toBe(404);
  });
});

describe("sweepActions", () => {
  beforeEach(async () => {
    await insertUser(ALICE);
  });

  it("should delete actions stored over 90 days ago and keep newer ones when swept, whatever occurred_at says", async () => {
    await accepted(ALICE, [
      action("old", { occurred_at: at(0) }),
      action("new", { occurred_at: at(-200 * DAY_MS) }),
      action("future", { occurred_at: at(400 * DAY_MS) })
    ]);
    await prisma.$executeRaw`UPDATE agent_action SET created_at = now() - interval '91 days' WHERE tool_use_id IN ('old', 'future')`;
    await prisma.$executeRaw`UPDATE agent_action SET created_at = now() - interval '89 days' WHERE tool_use_id = 'new'`;

    expect(await sweepActions(prisma)).toBe(2);

    expect((await prisma.agentAction.findMany()).map((row) => row.toolUseId)).toEqual(["new"]);
  });

  it("should delete at most one batch per sweep when more are expired", async () => {
    await accepted(ALICE, [action("a"), action("b"), action("c")]);
    await prisma.$executeRaw`UPDATE agent_action SET created_at = now() - interval '91 days'`;

    expect(await sweepActions(prisma, { batch: 2 })).toBe(2);
    expect(await sweepActions(prisma, { batch: 2 })).toBe(1);
  });
});
