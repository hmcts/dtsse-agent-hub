/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewerScenario, ScenarioRunView } from "@/feedback/reviewer-run-store";
import { ReviewRequestFailed } from "./reviewClient";
import { useScenarioRun } from "./useScenarioRun";

const SCENARIO: ReviewerScenario = {
  id: "s1",
  title: "Start a claim",
  jiraKey: null,
  story: "As a landlord",
  background: "",
  acceptanceCriteria: [],
  hasSetUp: true,
  hasDemo: false,
  demo: null
};

function run(status: ScenarioRunView["status"], more: Partial<ScenarioRunView> = {}): ScenarioRunView {
  return { id: "r1", scenarioId: "s1", status, steps: [], stepCount: 3, error: null, ...more };
}

afterEach(cleanup);

function setUp(runs: Array<ScenarioRunView | Error>, start: ScenarioRunView | Error = run("queued")) {
  const queue = [...runs];
  const api = {
    startScenarioRun: vi.fn(async () => {
      if (start instanceof Error) {
        throw start;
      }
      return start;
    }),
    scenarioRun: vi.fn(async () => {
      const next = queue.shift();
      if (next === undefined) {
        throw new Error("no more answers");
      }
      if (next instanceof Error) {
        throw next;
      }
      return next;
    })
  };
  const onReady = vi.fn();
  const wait = vi.fn(async () => undefined);
  const hook = renderHook(() => useScenarioRun(api, onReady, wait));
  return { api, onReady, wait, hook };
}

async function begin(hook: ReturnType<typeof setUp>["hook"]): Promise<void> {
  await act(async () => {
    hook.result.current.start(SCENARIO);
  });
}

describe("useScenarioRun", () => {
  it("should follow a run through its steps and hand the ready run on", async () => {
    const { onReady, hook, api } = setUp([
      run("running", { steps: ["Sign in"] }),
      run("running", { steps: ["Sign in", "Open a case"] }),
      run("ready", { steps: ["Sign in", "Open a case", "Done"] })
    ]);

    await begin(hook);

    expect(onReady).toHaveBeenCalledExactlyOnceWith(SCENARIO, "r1");
    expect(hook.result.current.state).toEqual({ phase: "idle" });
    expect(api.scenarioRun).toHaveBeenCalledTimes(3);
  });

  it("should show the steps begun while the run is still going", async () => {
    let release: (value: ScenarioRunView) => void = () => undefined;
    const api = {
      startScenarioRun: vi.fn(async () => run("running", { steps: ["Sign in"] })),
      scenarioRun: vi.fn(() => new Promise<ScenarioRunView>((resolve) => (release = resolve)))
    };
    const hook = renderHook(() => useScenarioRun(api, vi.fn(), async () => undefined));

    await begin(hook);

    expect(hook.result.current.state).toEqual({ phase: "running", scenario: SCENARIO, steps: ["Sign in"], stepCount: 3 });
    release(run("failed", { error: "stopped" }));
  });

  it("should say why a run failed", async () => {
    const { hook, onReady } = setUp([], run("failed", { error: "click Continue: timed out" }));

    await begin(hook);

    expect(hook.result.current.state).toEqual({ phase: "failed", scenario: SCENARIO, error: "Click Continue: timed out" });
    expect(onReady).not.toHaveBeenCalled();
  });

  it("should give a reason of its own when a failed run names none, or one already taken", async () => {
    const failed = setUp([], run("failed"));
    await begin(failed.hook);
    expect(failed.hook.result.current.state).toMatchObject({ phase: "failed", error: "The scenario could not be set up. Try again." });

    const consumed = setUp([], run("consumed"));
    await begin(consumed.hook);
    expect(consumed.hook.result.current.state).toMatchObject({ phase: "failed" });
  });

  it("should show the hub's refusal when the run cannot be started", async () => {
    const { hook } = setUp([], new ReviewRequestFailed(409, "You already have a scenario being set up; wait for it to finish"));

    await begin(hook);

    expect(hook.result.current.state).toEqual({
      phase: "failed",
      scenario: SCENARIO,
      error: "You already have a scenario being set up; wait for it to finish"
    });
  });

  it("should word a failure that is not the hub's own generally", async () => {
    const { hook } = setUp([], new TypeError("boom"));

    await begin(hook);

    expect(hook.result.current.state).toMatchObject({ phase: "failed", error: "Something went wrong. Try again." });
  });

  it("should carry on past a poll that fails once", async () => {
    const { hook, onReady } = setUp([new ReviewRequestFailed(0, "offline"), run("ready")]);

    await begin(hook);

    expect(onReady).toHaveBeenCalledOnce();
  });

  it("should give up after three polls in a row fail", async () => {
    const { hook, onReady } = setUp([new ReviewRequestFailed(502, "bad"), new ReviewRequestFailed(502, "bad"), new ReviewRequestFailed(502, "bad")]);

    await begin(hook);

    expect(hook.result.current.state).toMatchObject({ phase: "failed", error: "bad" });
    expect(onReady).not.toHaveBeenCalled();
  });

  it("should give up at once on a run the hub no longer has", async () => {
    const { hook, api } = setUp([new ReviewRequestFailed(404, "that run is not there")]);

    await begin(hook);

    expect(hook.result.current.state).toMatchObject({ phase: "failed" });
    expect(api.scenarioRun).toHaveBeenCalledOnce();
  });

  it("should stop following a run once it is reset", async () => {
    const { hook, onReady, wait } = setUp([run("ready")]);
    wait.mockImplementation(async () => {
      hook.result.current.reset();
    });

    await begin(hook);

    expect(onReady).not.toHaveBeenCalled();
    expect(hook.result.current.state).toEqual({ phase: "idle" });
  });

  it("should stop following a run that a later start replaced", async () => {
    const first: ScenarioRunView = run("queued", { id: "old" });
    const api = {
      startScenarioRun: vi
        .fn()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(run("ready", { id: "new" })),
      scenarioRun: vi.fn(async () => run("ready", { id: "old" }))
    };
    const onReady = vi.fn();
    let wake: () => void = () => undefined;
    const hook = renderHook(() => useScenarioRun(api, onReady, () => new Promise<void>((resolve) => (wake = resolve))));

    await begin(hook);
    await begin(hook);
    await act(async () => wake());

    expect(onReady).toHaveBeenCalledExactlyOnceWith(SCENARIO, "new");
  });

  it("should not report on a run once the page is gone", async () => {
    let wake: () => void = () => undefined;
    const api = { startScenarioRun: vi.fn(async () => run("queued")), scenarioRun: vi.fn(async () => run("ready")) };
    const onReady = vi.fn();
    const hook = renderHook(() => useScenarioRun(api, onReady, () => new Promise<void>((resolve) => (wake = resolve))));

    await begin(hook);
    hook.unmount();
    await act(async () => wake());

    expect(onReady).not.toHaveBeenCalled();
  });

  it("should wait between polls on the real clock by default", async () => {
    vi.useFakeTimers();
    const api = { startScenarioRun: vi.fn(async () => run("queued")), scenarioRun: vi.fn(async () => run("ready")) };
    const onReady = vi.fn();
    const hook = renderHook(() => useScenarioRun(api, onReady));

    await act(async () => {
      hook.result.current.start(SCENARIO);
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(onReady).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
