import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubClient, HubRefused } from "./hub.ts";
import { specFor } from "./service.test-helper.ts";

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A hub that answers each call with the next of `answers`, a response or a network failure. */
function hubAnswering(...answers: (Response | Error | string)[]) {
  const sent: Sent[] = [];
  const pauses: number[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    sent.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: init?.headers as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined
    });
    const answer = answers.shift();
    if (answer === undefined) {
      throw new Error("no answer left");
    }
    if (answer instanceof Error || typeof answer === "string") {
      throw answer;
    }
    return answer;
  };
  const client = createHubClient({
    hubUrl: "https://hub.test/",
    runId: "run 1",
    token: "ahr_token",
    fetch,
    attempts: 3,
    pause: async (ms) => {
      pauses.push(ms);
    }
  });
  return { client, sent, pauses };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("createHubClient", () => {
  it("should fetch the run's spec with the run's token, checking its shape", async () => {
    // Arrange
    const spec = specFor();
    const { client, sent } = hubAnswering(json(spec));

    // Act
    const fetched = await client.spec();

    // Assert
    expect(fetched).toEqual(spec);
    expect(sent).toEqual([
      { url: "https://hub.test/api/visual-regression-runs/run%201/spec", method: "GET", headers: { authorization: "Bearer ahr_token" }, body: undefined }
    ]);
  });

  it("should refuse a spec that is not one", async () => {
    // Arrange
    const { client } = hubAnswering(json({ kind: "baseline" }));

    // Act
    const work = client.spec();

    // Assert
    await expect(work).rejects.toThrow();
  });

  it("should send progress in the hub's field names and answer whether the run is to stop", async () => {
    // Arrange
    const { client, sent } = hubAnswering(json({ cancel_requested: true }), json({}));

    // Act
    const first = await client.progress({ phase: "pages", done: 2, total: 5, logTail: "log" });
    const second = await client.progress({ phase: "pages", done: 3, total: 5, logTail: "log" });

    // Assert
    expect(first).toEqual({ cancelRequested: true });
    expect(second).toEqual({ cancelRequested: false });
    expect(sent[0]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { phase: "pages", done: 2, total: 5, log_tail: "log" }
    });
  });

  it("should end the run, sending nulls for what it does not have", async () => {
    // Arrange
    const { client, sent } = hubAnswering(new Response(null, { status: 204 }));

    // Act
    await client.end({ status: "cancelled" });

    // Assert
    expect(sent[0]).toMatchObject({ url: expect.stringMatching(/\/end$/), body: { status: "cancelled", error: null, report_path: null } });
  });

  it("should cut an error longer than the hub keeps, so the hub takes the run's status and log rather than refusing them", async () => {
    // Arrange
    const { client, sent } = hubAnswering(new Response(null, { status: 204 }));

    // Act
    await client.end({ status: "timed-out", error: "x".repeat(5_000), logTail: "the end of the log" });

    // Assert
    expect(sent[0]).toMatchObject({ body: { status: "timed-out", error: "x".repeat(2_000), log_tail: "the end of the log" } });
  });

  it("should ask for upload addresses and page through the baseline with its cursor", async () => {
    // Arrange
    const { client, sent } = hubAnswering(
      json({ urls: { "report/index.html": "https://blob.test/a" } }),
      json({ files: [{ path: "pages/a.png", url: "https://blob.test/b" }], next: "pages/a.png" }),
      json({ files: [], next: null })
    );

    // Act
    const urls = await client.uploadUrls(["report/index.html"]);
    const first = await client.baselineFiles(null);
    const second = await client.baselineFiles("pages/a.png");

    // Assert
    expect(urls).toEqual({ "report/index.html": "https://blob.test/a" });
    expect(sent[0]?.body).toEqual({ paths: ["report/index.html"] });
    expect(first.next).toBe("pages/a.png");
    expect(second).toEqual({ files: [], next: null });
    expect(sent.map((call) => call.url.slice(call.url.lastIndexOf("/") + 1))).toEqual(["uploads", "baseline", "baseline?cursor=pages%2Fa.png"]);
  });

  it("should send seed tokens to the seeds route, in batches the hub takes", async () => {
    // Arrange
    const tokens = Array.from({ length: 51 }, (_, index) => ({ service: "cath" as const, token: `uic${String(index).padStart(8, "0")}` }));
    const { client, sent } = hubAnswering(new Response(null, { status: 204 }), new Response(null, { status: 204 }), new Response(null, { status: 204 }));

    // Act
    await client.seeds({ recorded: [{ service: "pip", token: "uib0a1b2c" }] });
    await client.seeds({ removed: tokens });

    // Assert
    expect(sent.map((request) => [request.method, request.url])).toEqual([
      ["POST", "https://hub.test/api/visual-regression-runs/run%201/seeds"],
      ["POST", "https://hub.test/api/visual-regression-runs/run%201/seeds"],
      ["POST", "https://hub.test/api/visual-regression-runs/run%201/seeds"]
    ]);
    expect(sent[0]?.body).toEqual({ recorded: [{ service: "pip", token: "uib0a1b2c" }], removed: [] });
    expect(sent[1]?.body).toEqual({ recorded: [], removed: tokens.slice(0, 50) });
    expect(sent[2]?.body).toEqual({ recorded: [], removed: tokens.slice(50) });
  });

  it("should refuse seed tokens without trying again when the hub refuses them", async () => {
    // Arrange
    const { client, sent } = hubAnswering(json({ error: "the run has ended" }, 409));

    // Act
    const work = client.seeds({ recorded: [{ service: "pip", token: "uib0a1b2c" }] });

    // Assert
    await expect(work).rejects.toBeInstanceOf(HubRefused);
    expect(sent).toHaveLength(1);
  });

  it("should try again when the hub cannot be reached or answers 5xx, pausing longer each time", async () => {
    // Arrange
    const { client, pauses } = hubAnswering(new Error("ECONNREFUSED"), new Response(null, { status: 503 }), json({ cancel_requested: false }));

    // Act
    const answer = await client.progress({ phase: "pages", done: 0, total: 0, logTail: "" });

    // Assert
    expect(answer).toEqual({ cancelRequested: false });
    expect(pauses).toEqual([2_000, 4_000]);
  });

  it("should give up with the last failure once its attempts are spent", async () => {
    // Arrange
    const unreachable = hubAnswering(new Error("ECONNREFUSED"), new Error("ECONNREFUSED"), new Error("ECONNREFUSED"));
    const failing = hubAnswering(new Response(null, { status: 500 }), new Response(null, { status: 502 }), new Response(null, { status: 503 }));
    const notAnError = hubAnswering("refused", "refused", "refused");

    // Act
    const first = unreachable.client.spec();
    const second = failing.client.spec();

    // Assert
    await expect(first).rejects.toThrow("ECONNREFUSED");
    await expect(second).rejects.toThrow(new HubRefused(503, "the hub answered 503"));
    await expect(notAnError.client.spec()).rejects.toThrow("the hub could not be reached for spec");
  });

  it("should not try again when the hub refuses, saying why", async () => {
    // Arrange
    const refused = hubAnswering(json({ error: "the run has ended" }, 409));
    const unexplained = hubAnswering(new Response("not json", { status: 401 }));

    // Act
    const first = refused.client.end({ status: "passed" });
    const second = unexplained.client.spec();

    // Assert
    await expect(first).rejects.toMatchObject({ status: 409, message: "the hub refused end: the run has ended" });
    await expect(second).rejects.toMatchObject({ status: 401, message: "the hub refused spec: 401" });
    expect(refused.sent).toHaveLength(1);
  });

  it("should not follow the hub to its sign-in page, saying where it was sent", async () => {
    // Arrange
    const sends: RequestInit[] = [];
    const client = createHubClient({
      hubUrl: "https://hub.test",
      runId: "r1",
      token: "ahr_token",
      fetch: async (_input, init) => {
        sends.push(init ?? {});
        return new Response(null, { status: 307, headers: { location: "https://hub.test/auth/login?redirect=%2Fapi%2Fx" } });
      }
    });

    // Act
    const work = client.spec();

    // Assert
    await expect(work).rejects.toMatchObject({ status: 307, message: "the hub redirected spec to https://hub.test/auth/login, rather than answering it" });
    expect(sends).toHaveLength(1);
    expect(sends[0]?.redirect).toBe("manual");
  });

  it("should use the process's own fetch, and pause between attempts, when given neither", async () => {
    // Arrange
    vi.useFakeTimers();
    const answers = [new Response(null, { status: 503 }), json({ cancel_requested: false })];
    vi.stubGlobal("fetch", async () => answers.shift());
    const client = createHubClient({ hubUrl: "https://hub.test", runId: "r1", token: "ahr_token" });

    // Act
    const work = client.progress({ phase: "pages", done: 0, total: 0, logTail: "" });
    await vi.advanceTimersByTimeAsync(2_000);

    // Assert
    await expect(work).resolves.toEqual({ cancelRequested: false });
  });
});
