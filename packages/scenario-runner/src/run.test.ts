import { describe, expect, it, vi } from "vitest";
import { COOKIE, type FakeContextOptions, fakeContext } from "./__fixtures__/fakes.ts";
import type { RunEvent, RunRequest } from "./protocol.ts";
import { runRecipe } from "./run.ts";

const recipe = (steps: RunRequest["recipe"]["steps"], extra: Partial<RunRequest["recipe"]> = {}): RunRequest["recipe"] => ({
  steps,
  start: "/start",
  ...extra
});
const request = (r: RunRequest["recipe"], extra: Partial<RunRequest> = {}): RunRequest => ({
  recipe: r,
  target: "https://a.test",
  signIn: {},
  secrets: {},
  ...extra
});

const PRIVATE_OK = { env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" } };

async function run(req: RunRequest, options: FakeContextOptions = {}, signal?: AbortSignal) {
  const fake = fakeContext(options);
  const events: RunEvent[] = [];
  await runRecipe(
    () => Promise.resolve(fake.context),
    req,
    (event) => events.push(event),
    signal,
    PRIVATE_OK
  );
  return { ...fake, events };
}

describe("runRecipe", () => {
  it("should report each step, then finish with the start path and the plain cookies of each origin", async () => {
    const { events, state } = await run(
      request(recipe([{ label: "Open", browser: [{ goto: "/begin" }], capture: { ref: { url: "/(\\w+)$" } } }], { start: "/case/{{ref}}?x=1#top" }), {
        signIn: { "idam.test": "https://idam.test" }
      }),
      { cookies: { "https://a.test": [COOKIE], "https://idam.test": [COOKIE] }, url: "https://a.test/begin" }
    );
    const { extra: _dropped, ...plain } = COOKIE;
    expect(events[0]).toEqual({ type: "step", index: 0, label: "Open" });
    expect(events.at(-1)).toEqual({ type: "done", startPath: "/case/begin?x=1#top", cookies: [plain], signInCookies: { "https://idam.test": [plain] } });
    expect(state.closed).toBe(true);
  });

  it("should capture from an http step into later steps", async () => {
    const { events, seen } = await run(
      request(
        recipe(
          [
            { label: "Make", http: { method: "POST", url: "/api/cases" }, capture: { ref: { json: "ref" } } },
            { label: "Open", browser: [{ goto: "/case/{{ref}}" }] }
          ],
          { start: "/case/{{ref}}" }
        )
      ),
      { responses: [{ status: 201, body: '{"ref":"777"}' }] }
    );
    expect(seen).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "done", startPath: "/case/777" });
  });

  it("should fail at the step whose action fails, naming the action but not its value", async () => {
    const { events, state } = await run(
      request(recipe([{ label: "Sign in", browser: [{ fill: "#pw", value: "{{secret:pw}}" }] }]), { secrets: { pw: "hunter2" } }),
      { failing: ["fill"] }
    );
    expect(events).toEqual([
      { type: "step", index: 0, label: "Sign in" },
      { type: "failed", index: 0, error: "fill #pw: fill timed out" }
    ]);
    expect(state.closed).toBe(true);
  });

  it("should fail a step whose capture misses", async () => {
    const { events } = await run(request(recipe([{ label: "Open", browser: [{ goto: "/" }], capture: { ref: { url: "nomatch(\\d)" } } }])));
    expect(events.at(-1)).toMatchObject({ type: "failed", index: 0 });
    expect((events.at(-1) as { error: string }).error).toContain("capture ref:");
  });

  it("should fail a step whose http call is refused", async () => {
    const { events } = await run(request(recipe([{ label: "Call", http: { method: "GET", url: "https://evil.test/" } }])));
    expect(events.at(-1)).toMatchObject({ type: "failed", index: 0 });
  });

  it("should scrub secrets from anything it reports", async () => {
    const { events } = await run(request(recipe([{ label: "Call", http: { method: "GET", url: "/x?k={{secret:pw}}" } }]), { secrets: { pw: "hunter2" } }), {
      responses: [{ status: 500 }]
    });
    expect(JSON.stringify(events)).not.toContain("hunter2");
  });

  it("should refuse a target or sign-in address that is not http or https, opening no browser", async () => {
    let opened = false;
    const events: RunEvent[] = [];
    const newContext = () => {
      opened = true;
      return Promise.reject(new Error("no"));
    };
    await runRecipe(newContext, request(recipe([{ label: "x", browser: [{ goto: "/" }] }]), { target: "file:///etc" }), (e) => events.push(e));
    await runRecipe(newContext, request(recipe([{ label: "x", browser: [{ goto: "/" }] }]), { signIn: { a: "javascript:1" } }), (e) => events.push(e));
    expect(opened).toBe(false);
    expect(events.map((e) => e.type)).toEqual(["failed", "failed"]);
  });

  it("should fail when no browser context can be made", async () => {
    const events: RunEvent[] = [];
    await runRecipe(
      () => Promise.reject(new Error("browser died")),
      request(recipe([{ label: "x", browser: [{ goto: "/" }] }])),
      (e) => events.push(e)
    );
    expect(events).toEqual([{ type: "failed", index: null, error: "browser died" }]);
  });

  it("should stop a run that outlasts its time, and close the context", async () => {
    const { events, state } = await run(request(recipe([{ label: "Hang", browser: [{ goto: "/" }] }]), { timeoutMs: 1_000 }), { hangOnNewPage: true });
    expect(events.at(-1)).toEqual({ type: "failed", index: null, error: "the run took longer than 1s" });
    expect(state.closed).toBe(true);
  });

  it("should stop a run whose caller has gone", async () => {
    const gone = new AbortController();
    setTimeout(() => gone.abort(), 20);
    const { events, state } = await run(request(recipe([{ label: "Hang", browser: [{ goto: "/" }] }])), { hangOnNewPage: true }, gone.signal);
    expect(events.at(-1)).toEqual({ type: "failed", index: null, error: "the caller went away" });
    expect(state.closed).toBe(true);
  });

  it("should stop at once when the caller has already gone, opening no browser", async () => {
    const gone = new AbortController();
    gone.abort();
    const newContext = vi.fn();
    const events: RunEvent[] = [];
    await runRecipe(newContext, request(recipe([{ label: "x", browser: [{ goto: "/" }] }])), (e) => events.push(e), gone.signal, PRIVATE_OK);
    expect(newContext).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: "failed", index: null, error: "the caller went away" }]);
  });

  it("should bound the wait for a context by the run's time, and close a context that arrives late", async () => {
    const fake = fakeContext();
    let arrive: (() => void) | undefined;
    const events: RunEvent[] = [];
    await runRecipe(
      () =>
        new Promise((resolve) => {
          arrive = () => resolve(fake.context);
        }),
      request(recipe([{ label: "x", browser: [{ goto: "/" }] }]), { timeoutMs: 1_000 }),
      (e) => events.push(e),
      undefined,
      PRIVATE_OK
    );
    expect(events).toEqual([{ type: "failed", index: null, error: "the run took longer than 1s" }]);
    expect(fake.state.closed).toBe(false);
    arrive?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.state.closed).toBe(true);
  });

  it("should continue a request inside the allowlist and abort the rest", async () => {
    const { state } = await run(request(recipe([{ label: "Open", browser: [{ goto: "/" }] }])));
    const outcomes: string[] = [];
    const route = (url: string) => ({
      request: () => ({ url: () => url }),
      continue: () => outcomes.push("continue"),
      abort: (reason: string) => outcomes.push(`abort:${reason}`)
    });
    await state.routed?.(route("https://a.test/x"));
    await state.routed?.(route("https://evil.test/x"));
    await state.routed?.(route("ftp://a.test/x"));
    expect(outcomes).toEqual(["continue", "abort:blockedbyclient", "abort:blockedbyclient"]);
  });

  it("should abort an allowed request whose address is refused", async () => {
    const fake = fakeContext();
    await runRecipe(
      () => Promise.resolve(fake.context),
      request(recipe([{ label: "Open", browser: [{ goto: "/" }] }])),
      () => undefined,
      undefined,
      {
        resolve: () => Promise.resolve(["10.0.0.5"])
      }
    );
    const outcomes: string[] = [];
    await fake.state.routed?.({
      request: () => ({ url: () => "https://a.test/x" }),
      continue: () => outcomes.push("continue"),
      abort: () => outcomes.push("abort")
    });
    expect(outcomes).toEqual(["abort"]);
  });

  it("should check every request the page makes at the protocol, so a redirect hop is held to the allowlist too", async () => {
    const { state } = await run(request(recipe([{ label: "Open", browser: [{ goto: "/" }] }])));
    expect(state.sent[0]).toEqual(["Fetch.enable", { patterns: [{ urlPattern: "*" }] }]);
    await state.paused?.({ requestId: "1", request: { url: "https://a.test/next" } });
    await state.paused?.({ requestId: "2", request: { url: "https://evil.test/landed" } });
    expect(state.sent.slice(1)).toEqual([
      ["Fetch.continueRequest", { requestId: "1" }],
      ["Fetch.failRequest", { requestId: "2", errorReason: "BlockedByClient" }]
    ]);
  });

  it("should close a page that another page opened, and keep the ones it opened itself", async () => {
    const { state } = await run(request(recipe([{ label: "Open", browser: [{ goto: "/" }] }])));
    const closed: string[] = [];
    const page = (name: string, opener: unknown) => ({ opener: () => Promise.resolve(opener), close: () => closed.push(name) });
    state.popup?.(page("popup", {}));
    state.popup?.(page("own", null));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closed).toEqual(["popup"]);
  });
});
