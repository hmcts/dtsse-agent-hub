import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BatchEntry, CaptureBatch, CaptureResult } from "@hmcts-cft/ui-baseline/src/index.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DATA_DIR, type PublicationFixture } from "./fixtures/fixtures.ts";
import { type FakeHub, fakeHub } from "./hub.test-helper.ts";
import { differs, ENGINE, type Engine, runVerification } from "./run.ts";
import {
  API,
  entraTokens,
  type FakeContainer,
  type FakeSite,
  fakeApis,
  fakeContainer,
  json,
  on,
  page,
  SECRETS,
  type SentRequest,
  specFor,
  startFakeIdentityProvider,
  startFakeSite
} from "./service.test-helper.ts";
import type { RunSpec } from "./spec.ts";

/**
 * A run from its spec to its report, against pip and CaTH faked on this machine: their frontends on local ports,
 * signing in through an identity provider on another, and their APIs, Entra ID and Blob Storage as an injected fetch
 * and containers in memory. The first suite records a baseline and checks CaTH against it with the real engine; the
 * rest capture with a fake engine, to see how the run ends.
 */

const PRIVATE = { env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" } };
const PDF = await readFile(new URL("../../ui-baseline/src/compare/test-files/plain.pdf", import.meta.url));
const LIST_FILES = { "/list-download-files": { type: "application/pdf", body: PDF }, "/sjp-press-list/download": { type: "application/pdf", body: PDF } };

let idp: FakeSite;
let pip: FakeSite;
let cath: FakeSite;
let dataDir: string;

/** Every page each service has, the same on both, so a check of one against the other finds nothing different. */
function samePage(pathname: string): string | undefined {
  return pathname.includes("does-not-exist") ? undefined : page(`Page ${pathname}`);
}

/** The runner's data, cut down to a few lists, pages and one download, so a run with the real engine is quick. */
async function trimmedData(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "vr-data-"));
  await cp(DATA_DIR, dir, { recursive: true });
  const rewrite = async (file: string, change: (data: Record<string, unknown>) => Record<string, unknown>) => {
    const target = path.join(dir, file);
    await writeFile(target, JSON.stringify(change(JSON.parse(await readFile(target, "utf-8")))));
  };
  await rewrite("fixtures/publications.json", (data) => {
    const all = data.publications as PublicationFixture[];
    const excel = all.find((p) => p.format === "excel" && p.paths.cath && p.cathListType) as PublicationFixture;
    const kept = ["civil-and-family-daily-cause-list", "sjp-press-list", "mental-health-tribunal-hearing-list", excel.id];
    return { ...data, publications: all.filter((p) => kept.includes(p.id)) };
  });
  const pages = new Set(["/", "/accessibility-statement"]);
  await rewrite("routes/pip-routes.json", (data) => ({ ...data, routes: (data.routes as { path: string }[]).filter((r) => pages.has(r.path)) }));
  await rewrite("routes/route-map.json", (data) => ({ ...data, routes: (data.routes as { pip: string }[]).filter((r) => pages.has(r.pip)) }));
  await rewrite("routes/downloads.json", (data) => ({ ...data, downloads: (data.downloads as { id: string }[]).filter((d) => d.id === "sjp-press-list-pdf") }));
  // pip staging signs in only CFT IDAM accounts; the signed-in viewer is made one here, so signed-in pages are captured
  await rewrite("fixtures/users.json", (data) => ({
    ...data,
    users: (data.users as { id: string; provenance: string }[]).map((user) => (user.id === "verified-media" ? { ...user, provenance: "CFT_IDAM" } : user))
  }));
  await rewrite("fixtures/records.json", (data) => ({
    ...data,
    subscriptions: [],
    mediaApplications: [],
    legacyThirdPartyUsers: [],
    thirdPartySubscribers: [],
    auditEntries: []
  }));
  return dir;
}

beforeAll(async () => {
  idp = await startFakeIdentityProvider();
  pip = await startFakeSite({ idp: idp.url, fallback: samePage, files: LIST_FILES, cookie: "pip-session" });
  cath = await startFakeSite({ idp: idp.url, fallback: samePage, files: LIST_FILES, cookie: "cath-session" });
  dataDir = await trimmedData();
});

afterAll(async () => {
  await Promise.all([idp.close(), pip.close(), cath.close()]);
});

/**
 * pip's and CaTH's APIs and their storage as the flows use them: what was published lands, with a PDF made of it, in
 * the service's publications container, courts are kept so a run can find and remove them, and every delete is kept.
 */
interface World {
  fetch: typeof fetch;
  sent: SentRequest[];
  deletes: () => string[];
  containers: Map<string, FakeContainer>;
  openBlobContainer: Engine["openBlobContainer"];
  cathLocations: Map<number, string>;
  pipLocations: { name: string }[];
}

function world(options: { failPipPublish?: boolean } = {}): World {
  const containers = new Map<string, FakeContainer>();
  const openBlobContainer: Engine["openBlobContainer"] = ({ connectionString = "", container }) => {
    const key = `${connectionString}|${container}`;
    const found = containers.get(key) ?? fakeContainer(container);
    containers.set(key, found);
    return found;
  };
  const generated = (connectionString: string, artefactId: string) =>
    openBlobContainer({ connectionString, container: "publications" }).upload(`${artefactId}.pdf`, PDF, "");
  const cathLocations = new Map<number, string>();
  const pipLocations: { name: string }[] = [];
  let next = 1;
  const bodyOf = (request: SentRequest) => JSON.parse(typeof request.body === "string" ? request.body : "{}") as Record<string, unknown>;
  const apis = fakeApis(
    entraTokens,
    (request) => (request.url.pathname === "/info" ? json({ build: { commit: "0123456789abcdef" } }) : undefined),
    (request) => (request.method === "DELETE" && request.url.pathname.startsWith("/testing-support/") ? json({}) : undefined),
    on("POST", API.pipAccount, "/account/system-admin", () => json({ userId: "pip-admin" })),
    on("GET", API.pipAccount, "/account/all", () => json({ content: [{ userId: "pip-user", email: SECRETS.idam_user, userProvenance: "CFT_IDAM" }] })),
    on("POST", API.pipData, "/locations/upload", () => json({})),
    on("GET", API.pipData, "/locations", () => json(pipLocations)),
    on("GET", API.pipData, /^\/publication\/search\/config\//, () => new Response(null, { status: 404 })),
    on("POST", API.pipData, "/publication/search/config", () => json({}, 201)),
    on("POST", API.pipData, /^\/publication(\/non-strategic)?$/, async (request) => {
      if (options.failPipPublish) {
        return new Response("refused", { status: 400 });
      }
      const artefactId = `pip-${next++}`;
      if (!request.headers.has("x-source-artefact-id")) {
        await generated(SECRETS.pip_storage_connection_string, artefactId);
      }
      return json({ artefactId });
    }),
    on("GET", API.cath, "/test-support/list-types", () =>
      json([
        { id: 1, name: "CIVIL_AND_FAMILY_DAILY_CAUSE_LIST" },
        { id: 2, name: "SJP_PRESS_LIST" },
        { id: 3, name: "MENTAL_HEALTH_TRIBUNAL_HEARING_LIST" }
      ])
    ),
    on("GET", API.cath, "/test-support/locations", () => json([...cathLocations].map(([locationId, name]) => ({ locationId, name })))),
    on("POST", API.cath, "/test-support/locations", (request) => {
      const locationId = 900_000 + next++;
      cathLocations.set(locationId, String(bodyOf(request).name));
      return json({ locationId });
    }),
    on("DELETE", API.cath, "/test-support/locations", (request) => {
      for (const id of bodyOf(request).locationIds as number[]) {
        cathLocations.delete(id);
      }
      return new Response(null, { status: 204 });
    }),
    on("GET", API.cath, "/test-support/artefacts", () => json([])),
    on("POST", API.cath, "/test-support/artefacts", () => json({ artefactId: `cath-flat-${next++}` })),
    on("POST", API.cath, "/test-support/flat-files", () => json({})),
    on("DELETE", API.cath, /^\/test-support\//, () => new Response(null, { status: 204 })),
    on("GET", API.cath, /^\/test-support\/(legacy-)?third-party-users$/, () => json([])),
    on("GET", API.cath, "/test-support/users", () => json({ userId: "cath-user", email: SECRETS.idam_user, role: "VERIFIED", userProvenance: "CFT_IDAM" })),
    on("POST", API.cath, "/publication", async () => {
      const artefactId = `cath-${next++}`;
      await generated(SECRETS.cath_storage_connection_string, artefactId);
      return json({ artefactId });
    })
  );
  return {
    fetch: apis.fetch,
    sent: apis.sent,
    deletes: () => apis.calls().filter((call) => call.startsWith("DELETE ")),
    containers,
    openBlobContainer,
    cathLocations,
    pipLocations
  };
}

function specOf(overrides: Partial<RunSpec> = {}): RunSpec {
  return specFor({ reference_url: pip.url, target_url: cath.url, sign_in_origins: [idp.url], ...overrides });
}

async function workDir(): Promise<string> {
  return await mkdtemp(path.join(tmpdir(), "vr-run-"));
}

/**
 * The engine capturing without a browser: each target is written to the index as captured with the status it expects,
 * at the address it was asked for, and the report is one page. Comparisons are the real ones over what it wrote.
 */
async function fakeCapture(batches: CaptureBatch[]): Promise<CaptureResult[][]> {
  return Promise.all(
    batches.map(async (batch) => {
      const targets = JSON.parse(await readFile(batch.targetsFile, "utf-8")) as BatchEntry[];
      await mkdir(batch.settings.outDir, { recursive: true });
      const results: CaptureResult[] = [];
      const lines: string[] = [];
      for (const target of targets) {
        for (const locale of target.locales ?? ["en"]) {
          const state = target.viewport === "mobile" ? "mobile" : "default";
          const status = (target.source?.expectedStatus as number | undefined) ?? 200;
          const provenance = { id: target.id, locale, state, status, url: target.url, source: target.source ?? null };
          const outDir = path.join(batch.settings.outDir, target.id, locale, state);
          await mkdir(outDir, { recursive: true });
          await writeFile(path.join(outDir, "provenance.json"), JSON.stringify(provenance));
          lines.push(JSON.stringify(provenance));
          results.push({ ok: true, id: target.id, locale, state, outDir, status });
        }
      }
      await writeFile(path.join(batch.settings.outDir, "index.jsonl"), lines.map((line) => `${line}\n`).join(""));
      batch.onCaptured?.(results.length, results.length);
      batch.onFinished?.(results);
      return results;
    })
  );
}

function fakeEngine(fakes: World, overrides: Partial<Engine> = {}): Engine {
  return {
    ...ENGINE,
    captureBatches: fakeCapture,
    openBlobContainer: fakes.openBlobContainer,
    writeReport: async (input) => {
      await mkdir(input.out, { recursive: true });
      await writeFile(path.join(input.out, "index.html"), "<!doctype html>");
      return { pages: 1 };
    },
    ...overrides
  };
}

interface RunWith {
  hub: FakeHub;
  fakes: World;
  engine?: Engine;
  signal?: AbortSignal;
  write?: (text: string) => void;
  [option: string]: unknown;
}

function run({ hub, fakes, engine, ...rest }: RunWith) {
  return runVerification({
    hub: hub.hub,
    workDir: "",
    engine: engine ?? fakeEngine(fakes),
    addresses: PRIVATE,
    fetch: hub.fetch,
    apiFetch: fakes.fetch,
    dataDir,
    signInTimeoutMs: 5_000,
    filesWaitSeconds: 0,
    write: () => undefined,
    ...rest
  } as Parameters<typeof runVerification>[0]).then((outcome) => outcome);
}

/** A baseline recorded with the fake engine, as a check's hub hands it over. */
async function recordedBaseline(): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const hub = fakeHub(specOf());
  const fakes = world();
  const outcome = await run({ hub, fakes, workDir: await workDir() });
  expect(outcome.status).toBe("passed");
  return hub.stored;
}

const CHECK = { kind: "check" as const, baseline: { run_id: "b1", report_path: "report/index.html" } };

describe("runVerification with the real engine", () => {
  it("should record a baseline of pip, then pass a check of CaTH against it, removing what each seeded", async () => {
    // Arrange
    const baselineHub = fakeHub(specOf());
    const baselineWorld = world();
    const engine = (fakes: World): Engine => ({ ...ENGINE, openBlobContainer: fakes.openBlobContainer });

    // Act
    const recorded = await run({ hub: baselineHub, fakes: baselineWorld, engine: engine(baselineWorld), workDir: await workDir() });
    const checkHub = fakeHub(specOf(CHECK), baselineHub.stored);
    const checkWorld = world();
    const checked = await run({ hub: checkHub, fakes: checkWorld, engine: engine(checkWorld), workDir: await workDir() });

    // Assert
    expect(recorded).toMatchObject({ status: "passed", error: null, reportPath: "report/index.html" });
    expect([...baselineHub.stored.keys()]).toEqual(
      expect.arrayContaining([
        "report/index.html",
        "capture/lists/index.jsonl",
        "capture/pages/index.jsonl",
        "capture/files/index.jsonl",
        "capture/downloads/index.jsonl",
        "capture/seed.json",
        "capture/run.json"
      ])
    );
    const pipToken = baselineHub.seeds[0]?.recorded?.[0]?.token as string;
    expect(pipToken).toMatch(/^uib[0-9a-f]{6}$/);
    expect(baselineHub.seeds.at(-1)).toEqual({ removed: [{ service: "pip", token: pipToken }] });
    expect(baselineWorld.deletes()).toContain(`DELETE ${API.pipData}/testing-support/publication/${pipToken}`);

    expect(checked.error).toBeNull();
    expect(checked).toMatchObject({
      status: "passed",
      summary: { pages: { differs: 0, notCaptured: 0 }, journeys: null, files: { differs: 0, missing: 0, extra: 0 } }
    });
    expect((checked.summary as { pages: { match: number } }).pages.match).toBeGreaterThan(10);
    expect((checked.summary as { files: { match: number } }).files.match).toBeGreaterThanOrEqual(2);
    expect([...checkHub.stored.keys()].some((name) => name.startsWith("capture/"))).toBe(false);
    expect(checkHub.stored.has("report/index.html")).toBe(true);
    const cathToken = checkHub.seeds[0]?.recorded?.[0]?.token as string;
    expect(cathToken).toMatch(/^uic[0-9a-z]{8,}$/);
    expect(checkHub.seeds.at(-1)).toEqual({ removed: [{ service: "cath", token: cathToken }] });
    expect(checkWorld.cathLocations.size).toBe(0);
    expect(checkHub.progress.map((report) => report.phase)).toEqual(
      expect.arrayContaining(["baseline", "seeds", "seed", "sign-in", "capture", "compare", "files", "downloads", "report", "upload"])
    );
    expect(idp.requests.length).toBeGreaterThan(0);
  }, 300_000);
});

describe("runVerification seeding", () => {
  it("should seed nothing when the hub does not record the run's token", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    hub.refuseSeeds();
    const fakes = world();

    // Act
    const outcome = await run({ hub, fakes, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.error).toMatch(/^the hub did not record the run's pip token, so nothing was seeded/);
    expect(fakes.sent.filter((request) => request.url.origin !== "https://login.microsoftonline.com")).toEqual([]);
  });

  it("should remove the leftovers it is handed and the runs pip lists, but never a run still going", async () => {
    // Arrange
    const hub = fakeHub(
      specOf({
        seeds: {
          leftover: [
            { service: "pip", token: "uib111111" },
            { service: "cath", token: "uicleft00001" }
          ],
          active: [{ service: "pip", token: "uib222222" }]
        }
      })
    );
    const fakes = world();
    fakes.pipLocations.push({ name: "uib222222 Court" }, { name: "uib333333 Court" }, { name: "Real court" });
    fakes.cathLocations.set(1, "uicleft00001 Court");

    // Act
    const outcome = await run({ hub, fakes, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("passed");
    const removed = fakes.deletes().filter((call) => call.includes("/testing-support/account/"));
    expect(removed).toEqual(expect.arrayContaining([expect.stringContaining("uib111111"), expect.stringContaining("uib333333")]));
    expect(removed.some((call) => call.includes("uib222222"))).toBe(false);
    expect(fakes.cathLocations.size).toBe(0);
    expect(hub.seeds).toEqual(
      expect.arrayContaining([
        {
          removed: [
            { service: "pip", token: "uib111111" },
            { service: "pip", token: "uib333333" }
          ]
        },
        { removed: [{ service: "cath", token: "uicleft00001" }] }
      ])
    );
  });

  it("should record what pip refused to publish, and still record the rest", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    const fakes = world({ failPipPublish: true });

    // Act
    const outcome = await run({ hub, fakes, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("passed");
    expect(outcome.logTail).toContain("REJECTED civil-and-family-daily-cause-list: 400");
    const seed = JSON.parse(Buffer.from(hub.stored.get("capture/seed.json") as Uint8Array).toString("utf-8")) as { rejected: Record<string, string> };
    expect(Object.keys(seed.rejected)).toHaveLength(4);
  });

  it("should end a baseline with captures that failed as failed, uploading its report but not its captures", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    const fakes = world();
    const engine = fakeEngine(fakes, {
      captureBatches: async (batches) =>
        (await fakeCapture(batches)).map((results) => results.map((result, index) => (index === 0 ? { ...result, ok: false } : result)))
    });

    // Act
    const outcome = await run({ hub, fakes, engine, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "failed", error: "the baseline is incomplete: 2 captures failed" });
    expect(hub.stored.has("report/index.html")).toBe(true);
    expect([...hub.stored.keys()].some((name) => name.startsWith("capture/"))).toBe(false);
  });
});

describe("runVerification checking", () => {
  it("should check only the list type its scope names, seeding only what that needs", async () => {
    // Arrange
    const baseline = await recordedBaseline();
    const hub = fakeHub(specOf({ ...CHECK, scope: "list-type", scope_value: "CIVIL_AND_FAMILY_DAILY_CAUSE_LIST" }), baseline);
    const fakes = world();
    const compared: unknown[] = [];
    const engine = fakeEngine(fakes, {
      compareRuns: async (options) => {
        compared.push(options.only);
        return ENGINE.compareRuns(options);
      }
    });

    // Act
    const outcome = await run({ hub, fakes, engine, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("passed");
    expect(compared).toEqual([["civil-and-family-daily-cause-list", "civil-and-family-daily-cause-list@verified-media"]]);
    expect(fakes.sent.filter((request) => request.method === "POST" && request.url.pathname === "/publication")).toHaveLength(1);
  });

  it("should fail a check whose scope names nothing the baseline has, without seeding", async () => {
    // Arrange
    const baseline = await recordedBaseline();
    const hub = fakeHub(specOf({ ...CHECK, scope: "route", scope_value: "/no-such-page" }), baseline);
    const fakes = world();

    // Act
    const outcome = await run({ hub, fakes, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "failed", error: "nothing to check: route /no-such-page names no list type or page the baseline has" });
    expect(hub.seeds).toEqual([]);
  });

  it("should fail a check whose baseline has no list captures", async () => {
    // Arrange
    const hub = fakeHub(specOf(CHECK));
    const fakes = world();

    // Act
    const outcome = await run({ hub, fakes, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "failed", error: "the baseline has no list captures: record the baseline again" });
  });

  it("should end a check that finds CaTH differs from the baseline as differs, with no error", async () => {
    // Arrange
    const baseline = await recordedBaseline();
    const hub = fakeHub(specOf(CHECK), baseline);
    const fakes = world();
    const engine = fakeEngine(fakes, {
      compareRuns: async (options) => ({ ...(await ENGINE.compareRuns(options)), totals: { pairs: 1, match: 0, differs: 1, notCaptured: 0 } })
    });

    // Act
    const outcome = await run({ hub, fakes, engine, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({
      status: "differs",
      error: null,
      summary: { pages: { pairs: 2, differs: 2 }, journeys: null },
      reportPath: "report/index.html"
    });
    expect([...hub.stored.keys()].filter((file) => file.startsWith("fix/"))).toEqual([]);
  });

  it("should upload what its page offers draft pull requests for when a check finds differences", async () => {
    // Arrange
    const baseline = await recordedBaseline();
    const hub = fakeHub(specOf(CHECK), baseline);
    const fakes = world();
    const engine = fakeEngine(fakes, {
      compareRuns: async (options) => {
        const compared = await ENGINE.compareRuns(options);
        if (!options.source.endsWith("lists")) {
          return compared;
        }
        const finding = { category: "text", change: "extra", detail: "Only CaTH" };
        const result = { id: "civil-and-family-daily-cause-list", locale: "en", state: "default", verdict: "differs" as const, findings: [finding] };
        return {
          ...compared,
          results: [...compared.results, result],
          totals: { ...compared.totals, pairs: compared.totals.pairs + 1, differs: compared.totals.differs + 1 }
        };
      }
    });

    // Act
    const outcome = await run({ hub, fakes, engine, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("differs");
    const fixFiles = [...hub.stored.keys()].filter((file) => file.startsWith("fix/"));
    expect(fixFiles).toContain("fix/targets.json");
    expect(fixFiles.some((file) => file.endsWith(".tar.gz"))).toBe(true);
    expect(outcome.logTail).toMatch(/fix files uploaded/);
  });

  it("should leave out a page CaTH did not serve, and say so in its log", async () => {
    // Arrange
    const baseline = await recordedBaseline();
    const hub = fakeHub(specOf(CHECK), baseline);
    const fakes = world();
    const engine = fakeEngine(fakes, {
      captureBatches: async (batches) => {
        // CaTH answering the pages with an error, as the index records it before the run looks at what was captured
        const results = await fakeCapture(batches.map(({ onFinished: _, ...batch }) => batch));
        const pages = batches.find((batch) => batch.settings.outDir.endsWith("pages")) as CaptureBatch;
        const index = path.join(pages.settings.outDir, "index.jsonl");
        const lines = (await readFile(index, "utf-8")).split("\n").filter(Boolean);
        await writeFile(index, lines.map((line) => `${line.replace('"status":200', '"status":500')}\n`).join(""));
        for (const [at, batch] of batches.entries()) {
          batch.onFinished?.(results[at] ?? []);
        }
        return results;
      }
    });

    // Act
    const outcome = await run({ hub, fakes, engine, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("passed");
    expect(outcome.logTail).toMatch(/not compared: page--accessibility-statement en: CaTH answered 500/);
    expect(outcome.logTail).toMatch(/not compared: page--accessibility-statement cy \(mobile\): CaTH answered 500/);
  });
});

describe("runVerification ending early", () => {
  it("should fail with what went wrong, and still remove what it seeded", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    const fakes = world();
    const engine = fakeEngine(fakes, {
      captureBatches: async () => {
        throw new Error("Chromium crashed");
      }
    });

    // Act
    const outcome = await run({ hub, fakes, engine, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "failed", error: "Chromium crashed" });
    expect(outcome.logTail).toContain("clean-up (1)");
    expect(hub.seeds.at(-1)?.removed?.[0]?.service).toBe("pip");
  });

  it("should log a clean-up that fails, and still end as it would have", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    const fakes = world();
    const failing: typeof fetch = async (input, init) =>
      new Request(input, init).method === "DELETE" ? new Response("no", { status: 500 }) : fakes.fetch(input, init);

    // Act
    const outcome = await run({ hub, fakes, workDir: await workDir(), apiFetch: failing });

    // Assert
    expect(outcome.status).toBe("passed");
    expect(outcome.logTail).toMatch(
      /clean-up of pip run uib[0-9a-f]{6} failed: deleting run uib[0-9a-f]{6}'s subscriptions failed: 500 no; the next run removes it/
    );
  });

  it("should stop as cancelled at the next phase once the hub says so, and seed nothing", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    hub.cancel();
    const fakes = world();

    // Act
    const outcome = await run({ hub, fakes, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "cancelled", error: "the run was cancelled" });
    expect(fakes.sent).toEqual([]);
  });

  it("should stop as interrupted, not cancelled, when the process is told to stop by anything but the hub", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    const stop = new AbortController();
    stop.abort();

    // Act
    const outcome = await run({ hub, fakes: world(), signal: stop.signal, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "interrupted", error: "the runner's pod was stopped before the run finished, such as for a node drain" });
  });

  it("should stop as cancelled when the pod is stopped and the hub has asked for it since the last heartbeat", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    const fakes = world();
    const stop = new AbortController();
    const engine = fakeEngine(fakes, {
      captureBatches: async () => {
        hub.cancel();
        stop.abort();
        return [];
      }
    });

    // Act
    const outcome = await run({ hub, fakes, engine, signal: stop.signal, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "cancelled", error: "the run was cancelled" });
    expect(hub.seeds.at(-1)?.removed?.[0]?.service).toBe("pip");
  });

  it("should stop as timed out when the Job's deadline is what stopped the pod", async () => {
    // Arrange
    const stop = new AbortController();
    stop.abort();

    // Act
    const outcome = await run({ hub: fakeHub(specOf()), fakes: world(), signal: stop.signal, jobDeadline: Date.now(), workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("timed-out");
  });

  it("should give up a long phase as soon as the pod is told to stop, and still remove what it seeded", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    const fakes = world();
    const stop = new AbortController();
    const engine = fakeEngine(fakes, {
      // As the engine does once its own browser is closed on the abort: what it was doing fails.
      captureBatches: (_batches, _concurrency, signal) => {
        setTimeout(() => stop.abort(), 50);
        return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("Target page, context or browser has been closed"))));
      }
    });

    // Act
    const outcome = await run({ hub, fakes, engine, signal: stop.signal, stopWaitMs: 100, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("interrupted");
    expect(hub.seeds.at(-1)?.removed?.[0]?.service).toBe("pip");
  });

  it("should stop as cancelled, not timed out, when it is cancelled within its last clean-up margin", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    hub.cancel();
    // The start and the first check before any word from the hub are on time; every later moment is past the limit.
    let calls = 0;
    const T = Date.now();
    const now = () => (++calls <= 2 ? T : T + 4 * 60 * 60_000);

    // Act
    const outcome = await run({ hub, fakes: world(), now, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("cancelled");
  });

  it("should stop itself by the Job's deadline when that comes before its own limit", async () => {
    // Act
    const outcome = await run({ hub: fakeHub(specOf()), fakes: world(), jobDeadline: Date.now() + 60_000, cleanUpMarginMs: 120_000, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("timed-out");
  });

  it("should stop as timed out once it is within its clean-up margin of its limit", async () => {
    // Arrange
    let clock = Date.now();
    const now = () => {
      clock += 20_000;
      return clock;
    };

    // Act
    const outcome = await run({ hub: fakeHub(specOf({ limit_seconds: 60 })), fakes: world(), now, cleanUpMarginMs: 0, workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "timed-out", error: "the run reached its limit of 1 minutes" });
  });

  it("should keep going when the hub does not take its progress, and say so in its log", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    hub.hub.progress = async () => {
      throw new Error("the hub answered 503");
    };

    // Act
    const outcome = await run({ hub, fakes: world(), workDir: await workDir() });

    // Assert
    expect(outcome).toMatchObject({ status: "passed", reportPath: "report/index.html" });
    expect(outcome.logTail).toContain("the hub did not take the run's progress: the hub answered 503");
  });

  it("should never put a secret in its log", async () => {
    // Arrange
    const written: string[] = [];
    const fakes = world();
    const leaking: typeof fetch = async (input, init) =>
      new URL(new Request(input, init).url).pathname === "/account/system-admin"
        ? new Response(`bad ${SECRETS.pip_tenant}`, { status: 400 })
        : fakes.fetch(input, init);

    // Act
    const outcome = await run({ hub: fakeHub(specOf()), fakes, apiFetch: leaking, write: (text: string) => written.push(text), workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("failed");
    expect(outcome.logTail).not.toContain(SECRETS.pip_tenant);
    expect(written.join("")).not.toContain(SECRETS.pip_tenant);
  });

  it("should refuse to call anything but the spec's endpoints and Entra ID", async () => {
    // Arrange
    const hub = fakeHub(specOf({ endpoints: { cath_api: API.cath, pip_data_management: API.pipData, pip_account_management: "https://elsewhere.test" } }));
    const fakes = world();
    const anywhere: typeof fetch = async (input, init) =>
      new URL(new Request(input, init).url).origin === "https://elsewhere.test" ? json({}) : fakes.fetch(input, init);

    // Act
    const outcome = await run({ hub, fakes, apiFetch: anywhere, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("failed");
  });
});

describe("runVerification reporting as it goes", () => {
  it("should tell the hub how it is going between phases, and stop when a heartbeat hears of a cancel", async () => {
    // Arrange
    const hub = fakeHub(specOf());
    const fakes = world();
    const engine = fakeEngine(fakes, {
      captureBatches: async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        hub.cancel();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return [];
      }
    });

    // Act
    const outcome = await run({ hub, fakes, engine, heartbeatMs: 10, workDir: await workDir() });

    // Assert
    expect(outcome.status).toBe("cancelled");
    expect(hub.progress.filter((report) => report.phase === "capture").length).toBeGreaterThan(2);
  });
});

describe("differs", () => {
  const pages = { pairs: 2, match: 2, differs: 0, notCaptured: 0 };
  const files = { files: 1, match: 1, differs: 0, missing: 0, extra: 0 };
  const summary = <T>(totals: T) => ({ totals }) as never;

  it("should find no difference when everything matches", () => {
    expect(differs({ pages: summary(pages), files: summary(files) })).toBe(false);
    expect(differs({ pages: null, files: null })).toBe(false);
  });

  it("should find a difference in a page or a file, or in one not captured or made on one side", () => {
    expect(differs({ pages: summary({ ...pages, notCaptured: 1 }), files: null })).toBe(true);
    expect(differs({ pages: null, files: summary({ ...files, missing: 1 }) })).toBe(true);
    expect(differs({ pages: null, files: summary({ ...files, extra: 1 }) })).toBe(true);
  });
});
