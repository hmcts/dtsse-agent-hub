import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fakeHub } from "./hub.test-helper.ts";
import { differs, ENGINE, type Engine, runVerification } from "./run.ts";
import { type FakeService, specFor, startFakeService } from "./service.test-helper.ts";

/**
 * A run from its spec to its report. The first suite records a baseline and then checks the same service against it
 * with the real engine and report; the rest stop the engine at a phase to see how the run ends.
 */

const PRIVATE = { env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" } };

let service: FakeService;

beforeAll(async () => {
  service = await startFakeService();
});

afterAll(async () => {
  await service.close();
});

beforeEach(() => {
  service.requests.length = 0;
  service.seeded.clear();
});

async function workDir(): Promise<string> {
  return await mkdtemp(path.join(tmpdir(), "vr-run-"));
}

describe("runVerification with the real engine", () => {
  it("should record a baseline, then pass a check of the same service against it, cleaning up after each", async () => {
    // Arrange
    const baselineHub = fakeHub(specFor(service.url, { kind: "baseline" }));

    // Act
    const recorded = await runVerification({
      hub: baselineHub.hub,
      workDir: await workDir(),
      addresses: PRIVATE,
      fetch: baselineHub.fetch,
      write: () => undefined
    });
    const seededAfterBaseline = service.seeded.size;
    const checkHub = fakeHub(specFor(service.url, { kind: "check", baseline: { run_id: "b1", report_path: "report/index.html" } }), baselineHub.stored);
    const checked = await runVerification({ hub: checkHub.hub, workDir: await workDir(), addresses: PRIVATE, fetch: checkHub.fetch, write: () => undefined });

    // Assert
    expect(recorded).toMatchObject({ status: "passed", error: null, reportPath: "report/index.html" });
    expect(seededAfterBaseline).toBe(0);
    expect(service.seeded.size).toBe(0);
    expect([...baselineHub.stored.keys()]).toEqual(expect.arrayContaining(["report/index.html", "capture/pages/index.jsonl", "capture/files/index.jsonl"]));
    expect(checked.error).toBeNull();
    expect(checked).toMatchObject({
      status: "passed",
      summary: { pages: { pairs: 3, match: 3 }, journeys: { runs: 1, match: 1 }, files: { files: 1, match: 1 } }
    });
    expect(checkHub.stored.has("report/index.html")).toBe(true);
    expect([...checkHub.stored.keys()].some((name) => name.startsWith("capture/"))).toBe(false);
    expect(checkHub.progress.map((report) => report.phase)).toEqual(
      expect.arrayContaining(["set-up", "sign-in", "pages", "journeys", "files", "baseline", "compare", "report", "upload"])
    );
  }, 180_000);
});

/** The real engine, with `fail` thrown by whichever part the test names. */
function engineFailing(part: keyof Engine, fail: () => Promise<never>): Engine {
  return { ...ENGINE, [part]: fail };
}

/** The real browser and comparisons, capturing nothing and writing a one-page report. */
const NEVER_CAPTURE: Engine = {
  ...ENGINE,
  captureBatches: async () => [],
  runJourneySuite: async () => [],
  writeReport: async (input) => {
    await mkdir(input.out, { recursive: true });
    await writeFile(path.join(input.out, "index.html"), "<!doctype html>");
    return { pages: 1 };
  }
};

describe("runVerification ending early", () => {
  it("should fail with what went wrong, and still clean up what set-up seeded", async () => {
    // Arrange
    const { hub, fetch } = fakeHub(specFor(service.url));
    const engine = engineFailing("captureBatches", async () => {
      throw new Error("Chromium crashed");
    });

    // Act
    const outcome = await runVerification({ hub, workDir: await workDir(), engine, addresses: PRIVATE, fetch, write: () => undefined });

    // Assert
    expect(outcome).toMatchObject({ status: "failed", error: "Chromium crashed" });
    expect(service.requests).toContainEqual(expect.stringMatching(/^DELETE \/api\/publication\/pub-\d+$/));
    expect(service.seeded.size).toBe(0);
    expect(outcome.logTail).toContain("clean-up (1)");
  });

  it("should stop as cancelled at the next phase once the hub says so, and still clean up", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));
    fake.cancel();

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome).toMatchObject({ status: "cancelled", error: "the run was cancelled" });
    expect(service.seeded.size).toBe(0);
  });

  it("should stop as interrupted, not cancelled, when the process is told to stop by anything but the hub", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));
    const stop = new AbortController();
    stop.abort();

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      signal: stop.signal,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome).toMatchObject({ status: "interrupted", error: "the runner's pod was stopped before the run finished, such as for a node drain" });
    expect(service.requests).toEqual([]);
  });

  it("should stop as cancelled when the pod is stopped and the hub has asked for it since the last heartbeat", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));
    const stop = new AbortController();
    const signIn: Engine = {
      ...NEVER_CAPTURE,
      captureBatches: async () => {
        fake.cancel();
        stop.abort();
        return [];
      }
    };

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: signIn,
      signal: stop.signal,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome).toMatchObject({ status: "cancelled", error: "the run was cancelled" });
  });

  it("should stop as timed out when the Job's deadline is what stopped the pod", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));
    const stop = new AbortController();
    stop.abort();

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      signal: stop.signal,
      jobDeadline: Date.now(),
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome.status).toBe("timed-out");
  });

  it("should give up a long phase as soon as the pod is told to stop, and still clean up what set-up seeded", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));
    const stop = new AbortController();
    const hanging: Engine = {
      ...NEVER_CAPTURE,
      // As the engine does once its own browser is closed on the abort: what it was doing fails.
      captureBatches: (_batches, _concurrency, signal) => {
        setTimeout(() => stop.abort(), 50);
        return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("Target page, context or browser has been closed"))));
      }
    };

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: hanging,
      signal: stop.signal,
      stopWaitMs: 100,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome.status).toBe("interrupted");
    expect(service.seeded.size).toBe(0);
  });

  it("should stop as cancelled, not timed out, when it is cancelled within its last clean-up margin", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));
    fake.cancel();
    // The start and the first check before any word from the hub are on time; every later moment is past the limit.
    let calls = 0;
    const T = Date.now();
    const now = () => (++calls <= 2 ? T : T + 4 * 60 * 60_000);

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      now,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome.status).toBe("cancelled");
  });

  it("should stop itself by the Job's deadline when that comes before its own limit", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      jobDeadline: Date.now() + 60_000,
      cleanUpMarginMs: 120_000,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome.status).toBe("timed-out");
  });

  it("should stop as timed out once it is within its clean-up margin of its limit", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url, { limit_seconds: 60 }));
    let clock = 0;
    const now = () => {
      clock += 20_000;
      return clock;
    };

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      now,
      cleanUpMarginMs: 0,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome).toMatchObject({ status: "timed-out", error: "the run reached its limit of 1 minutes" });
    expect(service.seeded.size).toBe(0);
  });

  it("should fail when a set-up step fails, naming the step", async () => {
    // Arrange
    const spec = specFor(service.url);
    spec.set_up.reference = [{ label: "Seed nowhere", http: { method: "POST", url: "{{target}}/api/missing" } }];
    const fake = fakeHub(spec);

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome.status).toBe("failed");
    expect(outcome.error).toMatch(/^Seed nowhere: /);
  });

  it("should keep going when the hub does not take its progress, and say so in its log", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));
    fake.hub.progress = async () => {
      throw new Error("the hub answered 503");
    };

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome).toMatchObject({ status: "passed", reportPath: "report/index.html" });
    expect(fake.stored.has("report/index.html")).toBe(true);
    expect(outcome.logTail).toContain("the hub did not take the run's progress: the hub answered 503");
  });

  it("should never put a secret in its log", async () => {
    // Arrange
    const spec = specFor(service.url);
    spec.set_up.reference = [{ label: "Seed", http: { method: "POST", url: "{{target}}/api/missing?key={{secret:password}}" } }];
    const fake = fakeHub(spec);
    const written: string[] = [];

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: (text) => written.push(text)
    });

    // Assert
    expect(outcome.logTail).not.toContain("hunter2");
    expect(written.join("")).not.toContain("hunter2");
  });
});

describe("runVerification reporting as it goes", () => {
  it("should tell the hub how it is going between phases, and stop when a heartbeat hears of a cancel", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url));
    const slow: Engine = {
      ...NEVER_CAPTURE,
      captureBatches: async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        fake.cancel();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return [];
      }
    };

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: slow,
      heartbeatMs: 10,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome.status).toBe("cancelled");
    expect(fake.progress.filter((report) => report.phase === "pages").length).toBeGreaterThan(2);
  });

  it("should log a file the service does not give, and a clean-up that fails, and still end as it would have", async () => {
    // Arrange
    const spec = specFor(service.url, {
      files: [{ id: "excel", kind: "excel", reference: "/files/list.xlsx", target: "/files/list.xlsx" }],
      clean_up: { reference: [{ label: "Remove nowhere", http: { method: "DELETE", url: "{{target}}/api/missing" } }], target: [] }
    });
    const fake = fakeHub(spec);

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: NEVER_CAPTURE,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome.status).toBe("passed");
    expect(outcome.logTail).toContain("not given by the service: excel (404)");
    expect(outcome.logTail).toMatch(/clean-up failed: Remove nowhere: /);
  });

  it("should compare only the pages, journeys and files the check captured, not the whole of the baseline", async () => {
    // Arrange
    const spec = specFor(service.url, { kind: "check" });
    const fake = fakeHub(spec);
    const asked: unknown[] = [];
    const recording: Engine = {
      ...NEVER_CAPTURE,
      compareRuns: async (options) => {
        asked.push(options.only);
        return { totals: { pairs: 0, match: 0, differs: 0, notCaptured: 0, accessibility: 0 } } as never;
      },
      compareJourneys: async (options) => {
        asked.push(options.only);
        return null as never;
      },
      compareFileRuns: async (options) => {
        asked.push(options.only);
        return null as never;
      }
    };

    // Act
    await runVerification({ hub: fake.hub, workDir: await workDir(), engine: recording, addresses: PRIVATE, fetch: fake.fetch, write: () => undefined });

    // Assert
    expect(asked).toEqual([spec.pages.map((page) => page.id), spec.journeys.map((journey) => journey.id), spec.files.map((file) => file.id)]);
  });

  it("should end a check that finds the target differs from its baseline as differs, with no error", async () => {
    // Arrange
    const fake = fakeHub(specFor(service.url, { kind: "check", files: [] }));
    const finding: Engine = {
      ...NEVER_CAPTURE,
      compareRuns: async () => ({ totals: { pairs: 1, match: 0, differs: 1, notCaptured: 0, accessibility: 0 } }) as never,
      compareJourneys: async () => null as never,
      compareFileRuns: async () => null as never
    };

    // Act
    const outcome = await runVerification({
      hub: fake.hub,
      workDir: await workDir(),
      engine: finding,
      addresses: PRIVATE,
      fetch: fake.fetch,
      write: () => undefined
    });

    // Assert
    expect(outcome).toMatchObject({
      status: "differs",
      error: null,
      summary: { pages: { differs: 1 }, journeys: null, files: null },
      reportPath: "report/index.html"
    });
  });
});

describe("differs", () => {
  const pages = { pairs: 2, match: 2, differs: 0, notCaptured: 0 };
  const journeys = { runs: 1, match: 1, differs: 0, notRun: 0 };
  const files = { files: 1, match: 1, differs: 0, missing: 0, extra: 0 };
  const summary = <T>(totals: T) => ({ totals }) as never;

  it("should find no difference when everything matches", () => {
    expect(differs({ pages: summary(pages), journeys: summary(journeys), files: summary(files) })).toBe(false);
  });

  it("should find a difference in a page, a journey or a file, or in one not captured on either side", () => {
    expect(differs({ pages: summary({ ...pages, notCaptured: 1 }), journeys: null, files: null })).toBe(true);
    expect(differs({ pages: null, journeys: summary({ ...journeys, notRun: 1 }), files: null })).toBe(true);
    expect(differs({ pages: null, journeys: null, files: summary({ ...files, missing: 1 }) })).toBe(true);
  });
});
