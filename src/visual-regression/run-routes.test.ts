import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../agent-api/http.ts";

const mocks = vi.hoisted(() => ({
  virtualAgentsEnabled: vi.fn(),
  runnerRun: vi.fn(),
  runSpec: vi.fn(),
  reportRunProgress: vi.fn(),
  endRun: vi.fn(),
  runBaseline: vi.fn(),
  reportRunSeeds: vi.fn(),
  blobs: { uploadUrl: vi.fn(), readUrl: vi.fn(), listNames: vi.fn() }
}));

vi.mock("@/virtual-agents/settings", () => ({ virtualAgentsEnabled: mocks.virtualAgentsEnabled }));
vi.mock("@/store/prisma", () => ({ prisma: {} }));
vi.mock("@/visual-regression/run-store", () => ({
  runnerRun: mocks.runnerRun,
  runSpec: mocks.runSpec,
  reportRunProgress: mocks.reportRunProgress,
  endRun: mocks.endRun,
  runBaseline: mocks.runBaseline
}));
vi.mock("@/visual-regression/seed-store", () => ({ reportRunSeeds: mocks.reportRunSeeds }));
vi.mock("@/visual-regression/blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./blob.ts")>()),
  requiredVisualRegressionBlobs: () => mocks.blobs
}));

const spec = await import("../app/api/visual-regression-runs/[runId]/spec/route.ts");
const progress = await import("../app/api/visual-regression-runs/[runId]/progress/route.ts");
const end = await import("../app/api/visual-regression-runs/[runId]/end/route.ts");
const uploads = await import("../app/api/visual-regression-runs/[runId]/uploads/route.ts");
const baseline = await import("../app/api/visual-regression-runs/[runId]/baseline/route.ts");
const seeds = await import("../app/api/visual-regression-runs/[runId]/seeds/route.ts");

const RUN = "8b9c1d1e-0000-4000-8000-000000000001";
const TOKEN = "ahr_token";
const context = { params: Promise.resolve({ runId: RUN }) };

function request(method: string, body?: unknown, token: string | null = TOKEN, query = ""): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (token !== null) {
    headers.set("authorization", `Bearer ${token}`);
  }
  return new Request(`http://hub/api/visual-regression-runs/${RUN}${query}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.virtualAgentsEnabled.mockReturnValue(true);
  mocks.runnerRun.mockResolvedValue({ id: RUN, verificationId: "v1" });
});

describe("the visual regression run routes", () => {
  it("should answer 404 with virtual agents off, before looking at the token", async () => {
    // Arrange
    mocks.virtualAgentsEnabled.mockReturnValue(false);

    // Act
    const response = await spec.GET(request("GET"), context);

    // Assert
    expect(response.status).toBe(404);
    expect(mocks.runnerRun).not.toHaveBeenCalled();
  });

  it("should refuse a request whose token is not the run's own", async () => {
    // Arrange
    mocks.runnerRun.mockRejectedValue(new HttpError(401, "send this run's own token while it is running"));

    // Act
    const response = await spec.GET(request("GET", undefined, "ahr_other"), context);

    // Assert
    expect(response.status).toBe(401);
    expect(mocks.runnerRun).toHaveBeenCalledWith({}, RUN, "ahr_other");
    expect(mocks.runSpec).not.toHaveBeenCalled();
  });

  it("should pass no token on when the request has none", async () => {
    // Arrange
    mocks.runnerRun.mockRejectedValue(new HttpError(401, "send this run's own token while it is running"));

    // Act
    await spec.GET(request("GET", undefined, null), context);

    // Assert
    expect(mocks.runnerRun).toHaveBeenCalledWith({}, RUN, null);
  });

  it("should give the runner its spec", async () => {
    // Arrange
    mocks.runSpec.mockResolvedValue({ run_id: RUN, kind: "baseline" });

    // Act
    const response = await spec.GET(request("GET"), context);

    // Assert
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ run_id: RUN, kind: "baseline" });
    expect(mocks.runSpec).toHaveBeenCalledWith({}, RUN);
  });

  it("should record progress and say whether the run has been asked to stop", async () => {
    // Arrange
    mocks.reportRunProgress.mockResolvedValue({ cancelRequested: true });

    // Act
    const response = await progress.POST(request("POST", { phase: "capture", done: 2, total: 9, log_tail: "home captured" }), context);

    // Assert
    expect(await response.json()).toEqual({ cancel_requested: true });
    expect(mocks.reportRunProgress).toHaveBeenCalledWith({}, RUN, { progress: { phase: "capture", done: 2, total: 9 }, logTail: "home captured" });
  });

  it("should end the run as the runner says", async () => {
    // Act
    const response = await end.POST(request("POST", { status: "failed", error: "pip test did not answer", report_path: "report/index.html" }), context);

    // Assert
    expect(response.status).toBe(204);
    expect(mocks.endRun).toHaveBeenCalledWith({}, RUN, {
      status: "failed",
      summary: undefined,
      error: "pip test did not answer",
      reportPath: `verifications/v1/runs/${RUN}/report/index.html`,
      logTail: undefined
    });
  });

  it("should not let the runner end its run as queued or running, which are not endings", async () => {
    // Act
    const response = await end.POST(request("POST", { status: "running" }), context);

    // Assert
    expect(response.status).toBe(400);
    expect(mocks.endRun).not.toHaveBeenCalled();
  });
});

describe("the run's storage routes", () => {
  it("should refuse a report path outside the run's folder when the run ends", async () => {
    // Act
    const response = await end.POST(request("POST", { status: "passed", report_path: "../other/report/index.html" }), context);

    // Assert
    expect(response.status).toBe(400);
    expect(mocks.endRun).not.toHaveBeenCalled();
  });

  it("should sign an upload address for each file under the run's own folder", async () => {
    // Arrange
    mocks.blobs.uploadUrl.mockImplementation(async (blob: string) => `https://blob.test/${blob}?sig=w`);

    // Act
    const response = await uploads.POST(request("POST", { paths: ["report/index.html", "capture/pages/index.jsonl"] }), context);

    // Assert
    expect(await response.json()).toEqual({
      urls: {
        "report/index.html": `https://blob.test/verifications/v1/runs/${RUN}/report/index.html?sig=w`,
        "capture/pages/index.jsonl": `https://blob.test/verifications/v1/runs/${RUN}/capture/pages/index.jsonl?sig=w`
      }
    });
  });

  it("should refuse to sign a path outside the run's folder", async () => {
    // Act
    const response = await uploads.POST(request("POST", { paths: ["report/index.html", "../../other/report/index.html"] }), context);

    // Assert
    expect(response.status).toBe(400);
    expect(mocks.blobs.uploadUrl).not.toHaveBeenCalled();
  });

  it("should list the baseline's captures a page at a time, with read addresses", async () => {
    // Arrange
    mocks.runBaseline.mockResolvedValue({ verificationId: "v1", baselineRunId: "b1" });
    const prefix = "verifications/v1/runs/b1/capture/";
    mocks.blobs.listNames.mockResolvedValue(Array.from({ length: 501 }, (_, index) => `${prefix}pages/${String(index).padStart(4, "0")}.png`));
    mocks.blobs.readUrl.mockImplementation(async (blob: string) => `https://blob.test/${blob}?sig=r`);

    // Act
    const first = (await (await baseline.GET(request("GET"), context)).json()) as { files: { path: string; url: string }[]; next: string | null };
    const second = (await (await baseline.GET(request("GET", undefined, TOKEN, `?cursor=${encodeURIComponent(first.next ?? "")}`), context)).json()) as {
      files: { path: string }[];
      next: string | null;
    };

    // Assert
    expect(first.files).toHaveLength(500);
    expect(first.files[0]).toEqual({ path: "pages/0000.png", url: `https://blob.test/${prefix}pages/0000.png?sig=r` });
    expect(first.next).toBe("pages/0499.png");
    expect(second).toEqual({ files: [expect.objectContaining({ path: "pages/0500.png" })], next: null });
  });

  it("should refuse a baseline listing to a run that compares with none", async () => {
    // Arrange
    mocks.runBaseline.mockResolvedValue(null);

    // Act
    const response = await baseline.GET(request("GET"), context);

    // Assert
    expect(response.status).toBe(409);
  });
});

describe("the run's seeds route", () => {
  it("should record the tokens the runner seeds under and has removed, and answer no content", async () => {
    // Act
    const response = await seeds.POST(
      request("POST", { recorded: [{ service: "pip", token: "uib1a2b3c" }], removed: [{ service: "cath", token: "uicm4x7k2p" }] }),
      context
    );

    // Assert
    expect(response.status).toBe(204);
    expect(mocks.reportRunSeeds).toHaveBeenCalledWith({}, RUN, {
      recorded: [{ service: "pip", token: "uib1a2b3c" }],
      removed: [{ service: "cath", token: "uicm4x7k2p" }]
    });
  });

  it("should refuse a token in the wrong shape for its service, recording nothing", async () => {
    // Act
    const response = await seeds.POST(request("POST", { recorded: [{ service: "pip", token: "uicm4x7k2p" }] }), context);

    // Assert
    expect(response.status).toBe(400);
    expect(mocks.reportRunSeeds).not.toHaveBeenCalled();
  });

  it("should refuse a token that is not the run's own, recording nothing", async () => {
    // Arrange
    mocks.runnerRun.mockRejectedValue(new HttpError(401, "send this run's own token while it is running"));

    // Act
    const response = await seeds.POST(request("POST", { recorded: [] }, "ahr_other"), context);

    // Assert
    expect(response.status).toBe(401);
    expect(mocks.reportRunSeeds).not.toHaveBeenCalled();
  });
});
