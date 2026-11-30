import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BrowserHost, createBrowserHost } from "./browser-host.ts";
import type { RunEvent } from "./protocol.ts";
import { createRunnerServer } from "./server.ts";

/** The whole runner against real Chromium and a local prototype. Skipped where `yarn e2e:browser` has not installed the browser. */
const installed = existsSync(chromium.executablePath());

function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<Server> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

const originOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

describe.skipIf(!installed)("the runner in Chromium", () => {
  let prototype: Server;
  let elsewhere: Server;
  let runner: Server;
  let host: BrowserHost;
  let runnerUrl: string;
  const elsewhereHits: string[] = [];
  let target: string;

  beforeAll(async () => {
    process.env.SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS = "true";
    elsewhere = await listen((request, response) => {
      elsewhereHits.push(request.url ?? "");
      response.writeHead(200, { "access-control-allow-origin": "*" }).end("x");
    });
    prototype = await listen((request, response) => {
      const url = new URL(request.url ?? "/", "http://x");
      const signedIn = /session=abc/.test(request.headers.cookie ?? "");
      if (url.pathname === "/login" && request.method === "GET") {
        response
          .writeHead(200, { "content-type": "text/html" })
          .end('<form method="post" action="/login"><input name="user" id="user"><button>Sign in</button></form>');
      } else if (url.pathname === "/login") {
        response.writeHead(302, { "set-cookie": "session=abc; Path=/; HttpOnly", location: "/dashboard" }).end();
      } else if (url.pathname === "/dashboard" && signedIn) {
        response
          .writeHead(200, { "content-type": "text/html" })
          .end(
            `<h1>Your cases</h1><a href="/cases/1234567890123456/start">Start a claim</a><img src="${originOf(elsewhere)}/pixel"><script>fetch("${originOf(elsewhere)}/beacon").catch(() => {})</script>`
          );
      } else if (url.pathname === "/bounce") {
        response.writeHead(302, { location: `${originOf(elsewhere)}/landed` }).end();
      } else if (url.pathname === "/api/cases" && request.method === "POST") {
        response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ reference: "9999" }));
      } else if (url.pathname.startsWith("/cases/")) {
        response.writeHead(200, { "content-type": "text/html" }).end(`<h1>Case ${url.pathname.split("/")[2]}</h1>`);
      } else {
        response.writeHead(302, { location: "/login" }).end();
      }
    });
    target = originOf(prototype);
    host = createBrowserHost(() => chromium.launch({ args: ["--disable-dev-shm-usage"] }));
    runner = createRunnerServer({ token: "tok", concurrency: 2, newContext: () => host.newContext(), ready: () => host.connected });
    await new Promise<void>((resolve) => runner.listen(0, "127.0.0.1", resolve));
    runnerUrl = originOf(runner);
  });

  afterAll(async () => {
    delete process.env.SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS;
    runner?.close();
    await host?.close();
    prototype?.close();
    elsewhere?.close();
  });

  async function run(body: unknown): Promise<RunEvent[]> {
    const response = await fetch(`${runnerUrl}/runs`, { method: "POST", headers: { authorization: "Bearer tok" }, body: JSON.stringify(body) });
    return (await response.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RunEvent);
  }

  it("should sign in, follow a link to a case, and hand back the session cookie and the case's path", async () => {
    const events = await run({
      target,
      recipe: {
        steps: [
          { label: "Create", http: { method: "POST", url: "/api/cases", json: { who: "{{uuid}}" } }, capture: { created: { json: "reference" } } },
          {
            label: "Sign in",
            browser: [{ goto: "/login" }, { fill: "#user", value: "someone" }, { click: "Sign in" }, { expect: "h1", text: "Your cases" }]
          },
          { label: "Open the case", browser: [{ click: "Start a claim" }, { expect: "h1", text: "Case" }], capture: { ref: { url: "/cases/(\\d+)/" } } }
        ],
        start: "/cases/{{ref}}/next?created={{created}}"
      }
    });
    expect(events.map((event) => event.type)).toEqual(["step", "step", "step", "done"]);
    const done = events.at(-1) as Extract<RunEvent, { type: "done" }>;
    expect(done.startPath).toBe("/cases/1234567890123456/next?created=9999");
    expect(done.cookies).toEqual([expect.objectContaining({ name: "session", value: "abc", httpOnly: true, path: "/" })]);
    expect(done.signInCookies).toEqual({});
  });

  it("should abort a request to an origin it was not given", async () => {
    await run({ target, recipe: { steps: [{ label: "Sign in", browser: [{ goto: "/login" }, { click: "Sign in" }, { expect: "h1" }] }], start: "/" } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(elsewhereHits).toEqual([]);
  });

  it("should refuse to navigate to another origin", async () => {
    const events = await run({ target, recipe: { steps: [{ label: "Leave", browser: [{ goto: `${originOf(elsewhere)}/page` }] }], start: "/" } });
    expect(events.at(-1)).toMatchObject({ type: "failed", index: 0 });
    expect(elsewhereHits).toEqual([]);
  });

  it("should refuse a redirect to another origin, which is never reached", async () => {
    const events = await run({ target, recipe: { steps: [{ label: "Bounce", browser: [{ goto: "/bounce" }] }], start: "/" }, timeoutMs: 20_000 });
    expect(events.at(-1)).toMatchObject({ type: "failed", index: 0 });
    expect(elsewhereHits).toEqual([]);
  });

  it("should refuse private addresses unless they are allowed", async () => {
    delete process.env.SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS;
    try {
      const events = await run({ target, recipe: { steps: [{ label: "Look", browser: [{ goto: "/login" }] }], start: "/" }, timeoutMs: 20_000 });
      expect(events.at(-1)).toMatchObject({ type: "failed", index: 0 });
    } finally {
      process.env.SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS = "true";
    }
  });

  it("should fail with the step and the reason when something is missing from the page", async () => {
    const events = await run({
      target,
      recipe: { steps: [{ label: "Look", browser: [{ goto: "/login" }, { expect: "h2" }] }], start: "/" },
      timeoutMs: 20_000
    });
    expect(events.at(-1)).toMatchObject({ type: "failed", index: 0, error: expect.stringContaining("expected h2 to be visible") });
  }, 30_000);
});
