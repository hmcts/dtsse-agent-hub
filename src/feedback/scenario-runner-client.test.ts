import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../agent-api/http.ts";
import { type RunInput, runScenario, scenarioRunnerSettings } from "./scenario-runner-client.ts";

const INPUT: RunInput = {
  recipe: { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/start" },
  target: "https://a.test",
  signIn: {},
  secrets: { PASSWORD: "hunter2" }
};
const ENV = { SCENARIO_RUNNER_URL: "http://runner", SCENARIO_RUNNER_TOKEN: " tok " };
const COOKIE = { name: "s", value: "v", domain: "a.test", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" };

function ndjson(events: unknown[], split?: number): Response {
  const body = events.map((event) => `${JSON.stringify(event)}\n`).join("");
  const encoder = new TextEncoder();
  const bytes = encoder.encode(body);
  const cut = split ?? bytes.length;
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut));
        if (cut < bytes.length) {
          controller.enqueue(bytes.slice(cut));
        }
        controller.close();
      }
    })
  );
}

const rejection = async (promise: Promise<unknown>) => (await promise.catch((error: unknown) => error)) as HttpError;

describe("scenarioRunnerSettings", () => {
  it("should read the address and the trimmed token", () => {
    expect(scenarioRunnerSettings(ENV)).toEqual({ url: "http://runner", token: "tok" });
  });

  it.each([{}, { SCENARIO_RUNNER_URL: "http://runner" }, { SCENARIO_RUNNER_TOKEN: "t" }, { SCENARIO_RUNNER_URL: "not a url", SCENARIO_RUNNER_TOKEN: "t" }])(
    "should be undefined for %j",
    (env) => {
      expect(scenarioRunnerSettings(env)).toBeUndefined();
    }
  );
});

describe("runScenario", () => {
  it("should post the run with the bearer token and report each step, then the outcome", async () => {
    const send = vi.fn().mockResolvedValue(
      ndjson([
        { type: "step", index: 0, label: "Open" },
        { type: "done", startPath: "/start", cookies: [COOKIE], signInCookies: { "https://idam.test": [COOKIE] } }
      ])
    );
    const progress = vi.fn();

    const outcome = await runScenario(INPUT, progress, { fetch: send, env: ENV });

    expect(outcome).toEqual({ status: "done", startPath: "/start", cookies: [COOKIE], signInCookies: { "https://idam.test": [COOKIE] } });
    expect(progress).toHaveBeenCalledWith({ index: 0, label: "Open" });
    const [url, init] = send.mock.calls[0] as [URL, RequestInit];
    expect(url.href).toBe("http://runner/runs");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body as string)).toEqual(INPUT);
  });

  it("should read an event split across chunks, and a last line with no newline", async () => {
    const events = [
      { type: "step", index: 0, label: "Open" },
      { type: "failed", index: 0, error: "boom" }
    ];
    const outcome = await runScenario(INPUT, () => undefined, { fetch: vi.fn().mockResolvedValue(ndjson(events, 20)), env: ENV });
    expect(outcome).toEqual({ status: "failed", index: 0, error: "boom" });

    const unterminated = new Response(JSON.stringify({ type: "failed", index: null, error: "late" }));
    expect(await runScenario(INPUT, () => undefined, { fetch: vi.fn().mockResolvedValue(unterminated), env: ENV })).toEqual({
      status: "failed",
      index: null,
      error: "late"
    });
  });

  it("should say the runner is not configured when it has no address or token", async () => {
    const error = await rejection(runScenario(INPUT, () => undefined, { env: {} }));

    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(503);
    expect(error.message).toContain("not configured");
  });

  it.each([
    [429, 503, "busy"],
    [401, 502, "refused the hub's token"],
    [500, 502, "answered 500"]
  ])("should refuse a %i answer", async (status, answered, words) => {
    const error = await rejection(runScenario(INPUT, () => undefined, { fetch: vi.fn().mockResolvedValue(new Response("{}", { status })), env: ENV }));

    expect(error.status).toBe(answered);
    expect(error.message).toContain(words);
  });

  it("should say the runner could not be reached", async () => {
    const error = await rejection(runScenario(INPUT, () => undefined, { fetch: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")), env: ENV }));

    expect(error.status).toBe(502);
    expect(error.message).toContain("could not be reached");
  });

  it("should refuse an answer that stops before the run ends, or is not events", async () => {
    const stopped = await rejection(
      runScenario(INPUT, () => undefined, { fetch: vi.fn().mockResolvedValue(ndjson([{ type: "step", index: 0, label: "x" }])), env: ENV })
    );
    expect(stopped.message).toContain("stopped before the run ended");

    const garbled = await rejection(runScenario(INPUT, () => undefined, { fetch: vi.fn().mockResolvedValue(new Response("not json\n")), env: ENV }));
    expect(garbled.message).toContain("could not be read");

    const wrongShape = await rejection(runScenario(INPUT, () => undefined, { fetch: vi.fn().mockResolvedValue(ndjson([{ type: "done" }])), env: ENV }));
    expect(wrongShape.message).toContain("could not be read");
  });

  it("should refuse an answer with no body", async () => {
    const error = await rejection(runScenario(INPUT, () => undefined, { fetch: vi.fn().mockResolvedValue(new Response(null, { status: 200 })), env: ENV }));

    expect(error.status).toBe(502);
  });
});
