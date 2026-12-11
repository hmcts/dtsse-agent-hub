import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../agent-api/http.ts";
import { JIRA_DETAIL_WAIT_MS } from "../assistant/lookups.ts";

let enabled = true;
const askLookup = vi.fn();
const waitForLookup = vi.fn();
const ready = vi.fn();
const hub = { name: "hub" };

vi.mock("../assistant/lookup-store.ts", () => ({
  askLookup: (...args: unknown[]) => askLookup(...args),
  waitForLookup: (...args: unknown[]) => waitForLookup(...args)
}));
vi.mock("../realtime/process.ts", () => ({ realtime: () => ({ hub, listener: { ready } }) }));
vi.mock("../virtual-agents/settings.ts", () => ({ virtualAgentsEnabled: () => enabled }));

const { jiraLookupFor } = await import("./jira-lookup-store.ts");

const db = {} as never;

beforeEach(() => {
  enabled = true;
  for (const fn of [askLookup, waitForLookup, ready]) {
    fn.mockReset();
  }
});

describe("jiraLookupFor", () => {
  it("should refuse with a 404 when virtual agents are off, asking nothing", async () => {
    enabled = false;

    await expect(jiraLookupFor(db, "alice")("jira_epic", "HDPI-1")).rejects.toMatchObject({ status: 404 });
    await expect(jiraLookupFor(db, "alice")("jira_epic", "HDPI-1")).rejects.toBeInstanceOf(HttpError);
    expect(askLookup).not.toHaveBeenCalled();
  });

  it("should listen first, ask as the viewer without signing in, and wait for the answer", async () => {
    const order: string[] = [];
    ready.mockImplementation(async () => order.push("ready"));
    askLookup.mockImplementation(async () => {
      order.push("ask");
      return { lookupId: "lk1", virtualAgentId: "va1" };
    });
    waitForLookup.mockResolvedValue({ status: "done", results: [] });

    expect(await jiraLookupFor(db, "alice")("jira_issue", "HDPI-2")).toEqual({ status: "done", results: [] });
    expect(order).toEqual(["ready", "ask"]);
    expect(askLookup).toHaveBeenCalledWith(db, { viewerOid: "alice", kind: "jira_issue", query: "HDPI-2", space: null, after: null, signIn: false });
    expect(waitForLookup).toHaveBeenCalledWith(db, hub, "lk1", { timeoutMs: JIRA_DETAIL_WAIT_MS });
  });

  it("should ask for the page the token names when an epic is looked up with one", async () => {
    askLookup.mockResolvedValue({ lookupId: "lk2", virtualAgentId: "va1" });
    waitForLookup.mockResolvedValue({ status: "done", results: [] });

    await jiraLookupFor(db, "alice")("jira_epic", "HDPI-1", "3:Q3Vyc29y");

    expect(askLookup).toHaveBeenCalledWith(db, { viewerOid: "alice", kind: "jira_epic", query: "HDPI-1", space: null, after: "3:Q3Vyc29y", signIn: false });
  });

  it("should answer at once when the lookup is answered as it is asked", async () => {
    askLookup.mockResolvedValue({ answer: { status: "waking" } });

    expect(await jiraLookupFor(db, "alice")("jira_epic", "HDPI-1")).toEqual({ status: "waking" });
    expect(waitForLookup).not.toHaveBeenCalled();
  });
});
