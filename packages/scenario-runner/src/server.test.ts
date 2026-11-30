import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { fakeContext } from "./__fixtures__/fakes.ts";
import { createRunnerServer, tokenMatches } from "./server.ts";

const RECIPE = { steps: [{ label: "Open", browser: [{ goto: "/begin" }] }], start: "/start" };
const BODY = { recipe: RECIPE, target: "https://a.test" };

const servers: ReturnType<typeof createRunnerServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function start(overrides: { concurrency?: number; ready?: boolean; newContext?: () => Promise<never> } = {}) {
  const server = createRunnerServer({
    token: "s3cret",
    concurrency: overrides.concurrency ?? 4,
    newContext: overrides.newContext ?? (() => Promise.resolve(fakeContext().context as never)),
    ready: () => overrides.ready ?? true
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (base: string, body: unknown, token: string | null = "s3cret") =>
  fetch(`${base}/runs`, {
    method: "POST",
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });

describe("tokenMatches", () => {
  it("should accept the bearer token and nothing else", () => {
    expect(tokenMatches("s3cret", "Bearer s3cret")).toBe(true);
    expect(tokenMatches("s3cret", "Bearer s3cre")).toBe(false);
    expect(tokenMatches("s3cret", "s3cret")).toBe(false);
    expect(tokenMatches("s3cret", undefined)).toBe(false);
  });
});

describe("the runner server", () => {
  it("should answer the probe by whether the browser is up", async () => {
    expect((await fetch(`${await start()}/health`)).status).toBe(200);
    const down = await fetch(`${await start({ ready: false })}/health`);
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ ok: false });
  });

  it("should stream a run as NDJSON, one event a line", async () => {
    const response = await post(await start(), BODY);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const lines = (await response.text()).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).type)).toEqual(["step", "done"]);
    expect(JSON.parse(lines[1] as string)).toMatchObject({ startPath: "/start", cookies: [], signInCookies: {} });
  });

  it("should stream a failure as an event, not an error status", async () => {
    const response = await post(await start({ newContext: () => Promise.reject(new Error("no browser")) }), BODY);
    expect(response.status).toBe(200);
    expect(JSON.parse((await response.text()).trim())).toEqual({ type: "failed", index: null, error: "no browser" });
  });

  it("should refuse a missing or wrong token without reading the run", async () => {
    const base = await start();
    expect((await post(base, BODY, null)).status).toBe(401);
    expect((await post(base, BODY, "wrong")).status).toBe(401);
  });

  it("should refuse a body that is not a run", async () => {
    const base = await start();
    const bad = await post(base, { recipe: {}, target: "x" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { issues: string[] }).issues.length).toBeGreaterThan(0);
    expect((await post(base, "not json")).status).toBe(400);
  });

  it("should refuse a body that is too large", async () => {
    expect((await post(await start(), JSON.stringify({ pad: "x".repeat(300 * 1024) }))).status).toBe(413);
  });

  it("should answer 429 once the limit is in use, and free the place when a run ends", async () => {
    let release: (() => void) | undefined;
    const held = new Promise<never>((resolve) => {
      release = () => resolve(fakeContext().context as never);
    });
    const base = await start({ concurrency: 1, newContext: () => held });
    const first = post(base, BODY);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await post(base, BODY)).status).toBe(429);
    release?.();
    expect((await first).status).toBe(200);
    await (await first).text();
    expect((await post(base, BODY)).status).toBe(200);
  });

  it("should answer 404 to anything else", async () => {
    const base = await start();
    expect((await fetch(`${base}/other`)).status).toBe(404);
    expect((await fetch(`${base}/runs`)).status).toBe(404);
  });
});
