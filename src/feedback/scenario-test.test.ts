import { describe, expect, it, vi } from "vitest";
import type { RunOutcome } from "./scenario-runner-client.ts";
import { runRecipe, signInOrigins, testScenario } from "./scenario-test.ts";

const RECIPE = {
  vars: { who: "{{secret:PASSWORD}}", idam: "{{signIn:idam.platform.hmcts.net}}" },
  steps: [
    { label: "One", browser: [{ goto: "/" }] },
    { label: "Two", browser: [{ goto: "/two" }] },
    { label: "Three", http: { method: "GET" as const, url: "/api", headers: { "x-key": "{{secret:TOKEN}}" } } }
  ],
  start: "/start"
};
const SCENARIO = { recipe: RECIPE, target: "https://claims.herokuapp.com", signInOrigins: [], secrets: { PASSWORD: "p", TOKEN: "t", UNUSED: "u" } };
const ENV = { FEEDBACK_SIGN_IN_ORIGINS: "https://idam.platform.hmcts.net, http://bad.test, https://idam.platform.hmcts.net/path" };

const reachable = () => Promise.resolve([{ address: "20.0.0.1", family: 4 }]);

function clock() {
  let t = 1_000;
  return () => (t += 500);
}

describe("signInOrigins", () => {
  it("should name each sign-in service by its host, leaving out an address the hub would not use", () => {
    expect(signInOrigins(ENV)).toEqual({ "idam.platform.hmcts.net": "https://idam.platform.hmcts.net" });
    expect(signInOrigins({})).toEqual({});
  });

  it("should name a service on a port by its host and port, so two ports are two services", () => {
    expect(signInOrigins({ NODE_ENV: "development", FEEDBACK_ALLOW_PRIVATE_TARGETS: "true" }, ["http://localhost:5062", "http://localhost:5063"])).toEqual({
      "localhost:5062": "http://localhost:5062",
      "localhost:5063": "http://localhost:5063"
    });
  });

  it("should add the project's own services to the hub-wide ones, each once", () => {
    expect(signInOrigins(ENV, ["https://idam-sim.example.com", "https://idam.platform.hmcts.net"])).toEqual({
      "idam.platform.hmcts.net": "https://idam.platform.hmcts.net",
      "idam-sim.example.com": "https://idam-sim.example.com"
    });
  });
});

describe("testScenario", () => {
  it("should pass a run that is done, sending the runner only the secrets the recipe uses", async () => {
    const run = vi.fn().mockResolvedValue({ status: "done", startPath: "/case/1", cookies: [], signInCookies: {} } satisfies RunOutcome);

    const result = await testScenario(SCENARIO, { env: ENV, publicAddresses: reachable, run, now: clock() });

    expect(result).toEqual({ status: "passed", stepsCompleted: 3, stepCount: 3, durationMs: 500, error: null, startPath: "/case/1" });
    expect(run.mock.calls[0]?.[0]).toEqual({
      recipe: RECIPE,
      target: "https://claims.herokuapp.com",
      signIn: { "idam.platform.hmcts.net": "https://idam.platform.hmcts.net" },
      secrets: { PASSWORD: "p", TOKEN: "t" }
    });
  });

  it("should send the runner a sign-in service only the project allows, when the recipe names it", async () => {
    const run = vi.fn().mockResolvedValue({ status: "done", startPath: "/", cookies: [], signInCookies: {} } satisfies RunOutcome);
    const recipe = { ...RECIPE, vars: { idam: "{{signIn:idam-sim.example.com}}" } };

    await testScenario({ ...SCENARIO, recipe, signInOrigins: ["https://idam-sim.example.com"] }, { env: ENV, publicAddresses: reachable, run, now: clock() });

    expect(run.mock.calls[0]?.[0]).toMatchObject({ signIn: { "idam-sim.example.com": "https://idam-sim.example.com" } });
  });

  it("should not send a project's sign-in service the recipe does not name", async () => {
    const run = vi.fn().mockResolvedValue({ status: "done", startPath: "/", cookies: [], signInCookies: {} } satisfies RunOutcome);

    await testScenario({ ...SCENARIO, signInOrigins: ["https://idam-sim.example.com"] }, { env: ENV, publicAddresses: reachable, run, now: clock() });

    expect(run.mock.calls[0]?.[0]).toMatchObject({ signIn: { "idam.platform.hmcts.net": "https://idam.platform.hmcts.net" } });
  });

  it("should fail with the step the runner reports", async () => {
    const run = vi.fn().mockResolvedValue({ status: "failed", index: 1, error: "click Continue: timed out" } satisfies RunOutcome);

    const result = await testScenario(SCENARIO, { env: ENV, publicAddresses: reachable, run, now: clock() });

    expect(result).toMatchObject({ status: "failed", stepsCompleted: 1, error: "click Continue: timed out", startPath: null });
  });

  it("should count the steps begun when the failure names none", async () => {
    const run = vi.fn(async (_input, onProgress: (step: { index: number; label: string }) => void) => {
      onProgress({ index: 0, label: "One" });
      onProgress({ index: 1, label: "Two" });
      return { status: "failed", index: null, error: "the run took longer than 90s" } satisfies RunOutcome;
    });

    expect(await testScenario(SCENARIO, { env: ENV, publicAddresses: reachable, run, now: clock() })).toMatchObject({ status: "failed", stepsCompleted: 1 });
  });

  it("should count none when nothing began", async () => {
    const run = vi.fn().mockResolvedValue({ status: "failed", index: null, error: "browser died" } satisfies RunOutcome);

    expect(await testScenario(SCENARIO, { env: ENV, publicAddresses: reachable, run, now: clock() })).toMatchObject({ stepsCompleted: 0 });
  });

  it("should not call the runner for a target the hub may not reach", async () => {
    const run = vi.fn();

    const refused = await testScenario({ ...SCENARIO, target: "https://localhost/" }, { env: ENV, publicAddresses: reachable, run, now: clock() });
    const plain = await testScenario({ ...SCENARIO, target: "http://claims.herokuapp.com" }, { env: ENV, publicAddresses: reachable, run, now: clock() });
    const unresolved = await testScenario(
      { ...SCENARIO, target: "https://gone.example.com" },
      { env: ENV, publicAddresses: () => Promise.resolve([]), run, now: clock() }
    );

    expect(refused).toMatchObject({ status: "failed", stepsCompleted: 0, error: "https://localhost/ must be on the public internet" });
    expect(plain.error).toBe("http://claims.herokuapp.com must be https");
    expect(unresolved.error).toBe("https://gone.example.com has no address the hub may connect to");
    expect(run).not.toHaveBeenCalled();
  });

  it("should not call the runner when a sign-in service has no address the hub may use", async () => {
    const run = vi.fn();
    const onlyTarget = (hostname: string) => Promise.resolve(hostname === "claims.herokuapp.com" ? [{ address: "20.0.0.1", family: 4 }] : []);

    const result = await testScenario(SCENARIO, { env: ENV, publicAddresses: onlyTarget, run, now: clock() });

    expect(result.error).toBe("https://idam.platform.hmcts.net has no address the hub may connect to");
    expect(run).not.toHaveBeenCalled();
  });

  it("should neither check nor send a sign-in service the recipe does not name", async () => {
    const run = vi.fn().mockResolvedValue({ status: "done", startPath: "/", cookies: [], signInCookies: {} } satisfies RunOutcome);
    const onlyTarget = (hostname: string) => Promise.resolve(hostname === "claims.herokuapp.com" ? [{ address: "20.0.0.1", family: 4 }] : []);
    const recipe = { steps: [{ label: "One", browser: [{ goto: "/" }] }], start: "/" };

    const result = await testScenario({ ...SCENARIO, recipe }, { env: ENV, publicAddresses: onlyTarget, run, now: clock() });

    expect(result.status).toBe("passed");
    expect(run.mock.calls[0]?.[0]).toMatchObject({ signIn: {} });
  });

  it("should let a runner that cannot be used propagate, since nothing was tried", async () => {
    const run = vi.fn().mockRejectedValue(new Error("not configured"));

    await expect(testScenario(SCENARIO, { env: ENV, publicAddresses: reachable, run, now: clock() })).rejects.toThrow("not configured");
  });

  it("should default to the process environment, the resolver and the runner client", async () => {
    const result = await testScenario({ ...SCENARIO, target: "https://localhost/" });

    expect(result.status).toBe("failed");
  });
});

describe("runRecipe", () => {
  it("should report each step to the caller and answer how the runner ended", async () => {
    const outcome = { status: "done", startPath: "/case/1", cookies: [], signInCookies: {} } satisfies RunOutcome;
    const run = vi.fn(async (_input, onProgress: (step: { index: number; label: string }) => void) => {
      onProgress({ index: 0, label: "One" });
      return outcome;
    });
    const seen: string[] = [];

    const result = await runRecipe(SCENARIO, ({ label }) => seen.push(label), { env: ENV, publicAddresses: reachable, run });

    expect(result).toBe(outcome);
    expect(seen).toEqual(["One"]);
  });

  it("should answer a refusal as a run that failed before any step, without calling the runner", async () => {
    const run = vi.fn();

    const result = await runRecipe({ ...SCENARIO, target: "http://claims.herokuapp.com" }, () => undefined, { env: ENV, publicAddresses: reachable, run });

    expect(result).toEqual({ status: "failed", index: null, error: "http://claims.herokuapp.com must be https" });
    expect(run).not.toHaveBeenCalled();
  });
});
