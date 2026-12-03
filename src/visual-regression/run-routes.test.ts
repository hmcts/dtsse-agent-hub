import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../agent-api/http.ts";

const mocks = vi.hoisted(() => ({
  virtualAgentsEnabled: vi.fn(),
  runnerRun: vi.fn(),
  runSpec: vi.fn(),
  reportRunProgress: vi.fn(),
  endRun: vi.fn(),
  requiredSessionSecret: vi.fn()
}));

vi.mock("@/virtual-agents/settings", () => ({ virtualAgentsEnabled: mocks.virtualAgentsEnabled }));
vi.mock("@/store/prisma", () => ({ prisma: {} }));
vi.mock("@/feedback/scenario-run-store", () => ({ requiredSessionSecret: mocks.requiredSessionSecret }));
vi.mock("@/visual-regression/run-store", () => ({
  runnerRun: mocks.runnerRun,
  runSpec: mocks.runSpec,
  reportRunProgress: mocks.reportRunProgress,
  endRun: mocks.endRun
}));

const spec = await import("../app/api/visual-regression-runs/[runId]/spec/route.ts");
const progress = await import("../app/api/visual-regression-runs/[runId]/progress/route.ts");
const end = await import("../app/api/visual-regression-runs/[runId]/end/route.ts");

const RUN = "8b9c1d1e-0000-4000-8000-000000000001";
const TOKEN = "ahr_token";
const context = { params: Promise.resolve({ runId: RUN }) };

function request(method: string, body?: unknown, token: string | null = TOKEN): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (token !== null) {
    headers.set("authorization", `Bearer ${token}`);
  }
  return new Request(`http://hub/api/visual-regression-runs/${RUN}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.virtualAgentsEnabled.mockReturnValue(true);
  mocks.requiredSessionSecret.mockReturnValue("session secret");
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
    expect(mocks.runSpec).toHaveBeenCalledWith({}, RUN, "session secret");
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
    const response = await end.POST(request("POST", { status: "failed", error: "pip test did not answer", report_path: "runs/r/report" }), context);

    // Assert
    expect(response.status).toBe(204);
    expect(mocks.endRun).toHaveBeenCalledWith({}, RUN, {
      status: "failed",
      summary: undefined,
      error: "pip test did not answer",
      reportPath: "runs/r/report",
      logTail: undefined
    });
  });

  it("should not let the runner say its run timed out, which is the orchestrator's to say", async () => {
    // Act
    const response = await end.POST(request("POST", { status: "timed-out" }), context);

    // Assert
    expect(response.status).toBe(400);
    expect(mocks.endRun).not.toHaveBeenCalled();
  });
});
