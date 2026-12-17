import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorResponse, HttpError } from "@/agent-api/http";
import { MAX_DEMO_IMAGE_BYTES } from "@/feedback/limits";

const mocks = vi.hoisted(() => ({
  podScenarioOwner: vi.fn(),
  demoImageTarget: vi.fn(),
  feedbackBlobs: vi.fn(),
  putBlob: vi.fn(),
  feedbackEnabled: vi.fn()
}));

// The launch-token check is virtualRoute's own, tested with it; here it hands the handler the pod it would have found.
vi.mock("@/agent-api/route", () => ({
  virtualRoute:
    (handler: (request: unknown) => Promise<Response>) =>
    async (request: Request, context: { params: Promise<Record<string, string>> }): Promise<Response> => {
      try {
        return await handler({ virtualAgent: { id: "va1", ownerOid: "alice" }, request, params: await context.params });
      } catch (error) {
        if (error instanceof HttpError) {
          return errorResponse(error.status, error.message);
        }
        throw error;
      }
    }
}));
vi.mock("@/feedback/scenario-generation-store", () => ({ podScenarioOwner: mocks.podScenarioOwner }));
vi.mock("@/feedback/scenario-store", () => ({ demoImageTarget: mocks.demoImageTarget }));
vi.mock("@/feedback/blob", () => ({ feedbackBlobs: mocks.feedbackBlobs }));
vi.mock("@/feedback/settings", () => ({ feedbackEnabled: mocks.feedbackEnabled }));
vi.mock("@/store/prisma", () => ({ prisma: {} }));

import { PUT } from "./route";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const PARAMS = { virtualAgentId: "va1", projectId: "p1", scenarioId: "s1", name: "s01-start.png" };
const PATH = "p1/scenario-demo/s1/s01-start.png";

function put(body: Uint8Array<ArrayBuffer>, name = PARAMS.name, conversation: string | null = "c1"): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "image/png" };
  if (conversation !== null) {
    headers["x-agent-hub-conversation"] = conversation;
  }
  const request = new Request(`https://hub.example/api/virtual/va1/feedback/scenarios/p1/demo-images/s1/${name}`, { method: "PUT", headers, body });
  return PUT(request, { params: Promise.resolve({ ...PARAMS, name }) });
}

describe("the pod's demo picture upload", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.feedbackEnabled.mockReturnValue(true);
    mocks.podScenarioOwner.mockResolvedValue("alice");
    mocks.demoImageTarget.mockResolvedValue(PATH);
    mocks.feedbackBlobs.mockReturnValue({ putBlob: mocks.putBlob });
    mocks.putBlob.mockResolvedValue(undefined);
  });

  it("should write the picture as the owner of a conversation started to write the project's scenarios, with the type its name says", async () => {
    const response = await put(PNG);

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ name: "s01-start.png", bytes: PNG.length });
    expect(mocks.podScenarioOwner).toHaveBeenCalledWith({}, { id: "va1", ownerOid: "alice" }, "p1", "c1");
    expect(mocks.demoImageTarget).toHaveBeenCalledWith({}, "alice", "p1", "s1", "s01-start.png");
    expect(mocks.putBlob).toHaveBeenCalledWith(PATH, PNG, "image/png");
  });

  it("should answer 403 and write nothing when the conversation was not started to write the project's scenarios", async () => {
    mocks.podScenarioOwner.mockRejectedValue(new HttpError(403, "this conversation was not started to write that project's scenarios"));

    expect((await put(PNG, PARAMS.name, null)).status).toBe(403);
    expect(mocks.demoImageTarget).not.toHaveBeenCalled();
    expect(mocks.putBlob).not.toHaveBeenCalled();
  });

  it("should answer the store's refusal, and write nothing, when the scenario is not the project's or the project is archived", async () => {
    mocks.demoImageTarget
      .mockRejectedValueOnce(new HttpError(404, "that scenario is not there"))
      .mockRejectedValueOnce(new HttpError(409, "that project is archived"));

    expect((await put(PNG)).status).toBe(404);
    expect((await put(PNG)).status).toBe(409);
    expect(mocks.putBlob).not.toHaveBeenCalled();
  });

  it("should answer 404 when feedback is off", async () => {
    mocks.feedbackEnabled.mockReturnValue(false);

    expect((await put(PNG)).status).toBe(404);
    expect(mocks.podScenarioOwner).not.toHaveBeenCalled();
  });

  it("should refuse bytes that are not the picture the name says", async () => {
    const response = await put(JPEG);

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("s01-start.png is not the image/png its name says it is");
    expect(mocks.putBlob).not.toHaveBeenCalled();
  });

  it("should refuse an empty picture", async () => {
    expect((await put(new Uint8Array(0))).status).toBe(400);
  });

  it("should refuse a picture over the limit with a 413 that says the limit", async () => {
    const big = new Uint8Array(new ArrayBuffer(MAX_DEMO_IMAGE_BYTES + 1));
    big.set(PNG);

    const response = await put(big);

    expect(response.status).toBe(413);
    expect((await response.json()).error).toBe("a demo picture is at most 2 MB");
    expect(mocks.putBlob).not.toHaveBeenCalled();
  });

  it("should answer 503 when the deployment has no feedback storage", async () => {
    mocks.feedbackBlobs.mockReturnValue(undefined);

    expect((await put(PNG)).status).toBe(503);
  });
});
