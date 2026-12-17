import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "@/agent-api/http";

const mocks = vi.hoisted(() => ({
  viewerFrom: vi.fn(),
  feedbackEnabled: vi.fn(),
  reviewerDemoImagePath: vi.fn(),
  feedbackBlobs: vi.fn(),
  statOf: vi.fn(),
  readUrl: vi.fn()
}));

vi.mock("@/viewer/identity", () => ({ viewerFrom: mocks.viewerFrom }));
vi.mock("@/port-viewer/settings", () => ({ viewerSettings: () => ({ hubOrigin: "https://hub.example" }) }));
vi.mock("@/feedback/settings", () => ({ feedbackEnabled: mocks.feedbackEnabled }));
vi.mock("@/feedback/scenario-store", () => ({ reviewerDemoImagePath: mocks.reviewerDemoImagePath }));
vi.mock("@/feedback/blob", () => ({ feedbackBlobs: mocks.feedbackBlobs }));
vi.mock("@/store/prisma", () => ({ prisma: {} }));

import { GET } from "./route";

const PARAMS = { token: "t".repeat(43), scenarioId: "5b0e8f0c-2d1f-4c8e-9a2b-6f4c1d2e3a4b", name: "s01-start.png" };
const PATH = `p1/scenario-demo/${PARAMS.scenarioId}/s01-start.png`;

function call(site: string | null = "same-origin"): Promise<Response> {
  const headers = site === null ? undefined : { "sec-fetch-site": site };
  const request = new NextRequest(`https://hub.example/api/ui/feedback/review/${PARAMS.token}/scenarios/${PARAMS.scenarioId}/demo-images/s01-start.png`, {
    headers
  });
  return GET(request, { params: Promise.resolve(PARAMS) });
}

describe("the review page's demo picture route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.viewerFrom.mockResolvedValue({ oid: "carol" });
    mocks.feedbackEnabled.mockReturnValue(true);
    mocks.reviewerDemoImagePath.mockResolvedValue(PATH);
    mocks.feedbackBlobs.mockReturnValue({ statOf: mocks.statOf, readUrl: mocks.readUrl });
    mocks.statOf.mockResolvedValue({ size: 10, etag: "e" });
    mocks.readUrl.mockResolvedValue("https://blobs.example/feedback/p1/s01-start.png?sig=x");
  });

  it("should send someone who may read the scenario on to a short-lived address for the picture, kept privately for a while", async () => {
    const response = await call();

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://blobs.example/feedback/p1/s01-start.png?sig=x");
    expect(response.headers.get("cache-control")).toBe("private, max-age=300");
    expect(mocks.reviewerDemoImagePath).toHaveBeenCalledWith({}, "carol", PARAMS.token, PARAMS.scenarioId, "s01-start.png");
    expect(mocks.statOf).toHaveBeenCalledWith(PATH);
    expect(mocks.readUrl).toHaveBeenCalledWith(PATH, 15 * 60_000);
  });

  it("should answer 401 when nobody is signed in, and read nothing", async () => {
    mocks.viewerFrom.mockResolvedValue(undefined);

    expect((await call()).status).toBe(401);
    expect(mocks.reviewerDemoImagePath).not.toHaveBeenCalled();
  });

  it("should answer 403 when the request is not the hub's own page's", async () => {
    expect((await call("cross-site")).status).toBe(403);
    expect(mocks.reviewerDemoImagePath).not.toHaveBeenCalled();
  });

  it("should answer 404 when feedback is off", async () => {
    mocks.feedbackEnabled.mockReturnValue(false);

    expect((await call()).status).toBe(404);
  });

  it("should answer the store's 404 when the viewer may not read the scenario or the demo does not show the picture", async () => {
    mocks.reviewerDemoImagePath.mockRejectedValue(new HttpError(404, "that feedback link is not there, or has been turned off"));

    const response = await call();

    expect(response.status).toBe(404);
    expect(mocks.readUrl).not.toHaveBeenCalled();
  });

  it("should answer 404 when the picture was never uploaded, or there is no storage", async () => {
    mocks.statOf.mockResolvedValueOnce(undefined);
    expect((await call()).status).toBe(404);

    mocks.feedbackBlobs.mockReturnValueOnce(undefined);
    expect((await call()).status).toBe(404);
    expect(mocks.readUrl).not.toHaveBeenCalled();
  });
});
