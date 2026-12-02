import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkPagePath,
  gzipJson,
  putBlob,
  RETRY_DELAYS_MS,
  ReviewRequestFailed,
  reviewApi,
  scenarioHandoffUrl,
  UploadFailed,
  withRetries
} from "./reviewClient.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reviewApi", () => {
  it("should word a refusal in the route's own words", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "that is a lot at once" }, { status: 429 }))
    );
    const failure = await reviewApi("tok")
      .people()
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ReviewRequestFailed);
    expect(failure).toMatchObject({ status: 429, message: "That is a lot at once" });
  });

  it("should say the hub could not be reached when fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      })
    );
    await expect(reviewApi("tok").threads("/")).rejects.toMatchObject({ status: 0 });
  });

  it("should fall back to a general message for an answer with no error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("oops", { status: 500 }))
    );
    await expect(reviewApi("tok").startRecording()).rejects.toMatchObject({ status: 500, message: "Something went wrong. Try again." });
  });

  it("should send a thread made during a recording with its offset", async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ thread: { id: "t" }, snapshot_url: null }, { status: 201 }));
    vi.stubGlobal("fetch", fetched);
    const anchor = { selector: "#a", text: "", tag: "a", rect: { x: 0, y: 0, width: 1, height: 1 }, viewport: { width: 1, height: 1 } };
    const created = await reviewApi("tok").createThread({ pagePath: "/", anchor, body: "Hi", snapshot: false, recording: { id: "r", offsetMs: 42 } });
    expect(created.snapshotUrl).toBeNull();
    expect(JSON.parse(fetched.mock.calls[0]?.[1]?.body as string)).toMatchObject({ recording_id: "r", offset_ms: 42 });
  });
});

describe("reviewApi's scenarios", () => {
  function stub(body: unknown, status = 200) {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(body, { status }));
    vi.stubGlobal("fetch", fetched);
    return fetched;
  }

  it("should read the link's scenario groups", async () => {
    const fetched = stub({ groups: [{ id: "g" }] });

    expect(await reviewApi("tok").scenarios()).toEqual([{ id: "g" }]);
    expect(fetched.mock.calls[0]?.[0]).toBe("/api/ui/feedback/review/tok/scenarios");
  });

  it("should start a scenario's run with a POST and read it with a GET", async () => {
    const started = stub({ run: { id: "r1", status: "queued" } }, 202);
    expect(await reviewApi("tok").startScenarioRun("s/1")).toEqual({ id: "r1", status: "queued" });
    expect(started.mock.calls[0]?.[0]).toBe("/api/ui/feedback/review/tok/scenarios/s%2F1/runs");
    expect(started.mock.calls[0]?.[1]?.method).toBe("POST");

    const read = stub({ run: { id: "r1", status: "running" } });
    expect(await reviewApi("tok").scenarioRun("s1", "r1")).toEqual({ id: "r1", status: "running" });
    expect(read.mock.calls[0]?.[0]).toBe("/api/ui/feedback/review/tok/scenarios/s1/runs/r1");
  });

  it("should tag a thread and a recording with the scenario", async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ thread: { id: "t" }, recording: { id: "r" }, snapshot_url: null }, { status: 201 })
    );
    vi.stubGlobal("fetch", fetched);
    const anchor = { selector: "#a", text: "", tag: "a", rect: { x: 0, y: 0, width: 1, height: 1 }, viewport: { width: 1, height: 1 } };

    await reviewApi("tok").createThread({ pagePath: "/", anchor, body: "Hi", snapshot: false, scenarioId: "s1" });
    await reviewApi("tok").startRecording("s1");
    await reviewApi("tok").startRecording();

    expect(JSON.parse(fetched.mock.calls[0]?.[1]?.body as string)).toMatchObject({ scenario_id: "s1" });
    expect(JSON.parse(fetched.mock.calls[1]?.[1]?.body as string)).toEqual({ scenario_id: "s1" });
    expect(JSON.parse(fetched.mock.calls[2]?.[1]?.body as string)).toEqual({});
  });
});

describe("checkPagePath", () => {
  const TOKEN = "tok_abc";

  it("should give a normal path back under a leading slash, with its query and hash", () => {
    expect(checkPagePath(TOKEN, " make-a-claim?step=2#top ")).toEqual({ ok: true, path: "/make-a-claim?step=2#top" });
    expect(checkPagePath(TOKEN, "/a/./b/../c")).toEqual({ ok: true, path: "/a/c" });
  });

  it.each(["../OTHER/page", "/../../_auth?x", "%2e%2e/x", "/%2E%2e/x", "/a/%2e/b", "//evil.example/x", "https://evil.example/x", "/a\\b", "/a\nb", "  "])(
    "should refuse %j when it is not a path within the link's prefix",
    (input) => {
      expect(checkPagePath(TOKEN, input).ok).toBe(false);
    }
  );
});

describe("scenarioHandoffUrl", () => {
  it("should name the run's hand-off under the link's prefix on the viewer's origin", () => {
    expect(scenarioHandoffUrl("https://viewer.example", "tok", "run")).toBe("https://viewer.example/f/tok/_scenario/run");
  });
});

describe("gzipJson", () => {
  it("should gzip the JSON of a value", async () => {
    const bytes = await gzipJson([{ a: 1 }]);
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
    const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    expect(JSON.parse(text)).toEqual([{ a: 1 }]);
  });
});

describe("putBlob", () => {
  it("should put a block blob and refuse an answer that is not ok", async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetched);
    await expect(putBlob("https://blob.example/x", new Uint8Array([1]), "application/json")).rejects.toBeInstanceOf(UploadFailed);
    expect(fetched.mock.calls[0]?.[1]).toMatchObject({ method: "PUT", headers: { "x-ms-blob-type": "BlockBlob", "content-type": "application/json" } });
  });
});

describe("withRetries", () => {
  const wait = vi.fn(async () => undefined);

  it("should try again after each delay, then give up", async () => {
    const work = vi.fn(async () => {
      throw new UploadFailed(500);
    });
    await expect(withRetries(work, wait)).rejects.toBeInstanceOf(UploadFailed);
    expect(work).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
  });

  it("should answer as soon as one try works", async () => {
    let tries = 0;
    expect(
      await withRetries(async () => {
        tries += 1;
        if (tries === 1) {
          throw new ReviewRequestFailed(503, "busy");
        }
        return "done";
      }, wait)
    ).toBe("done");
  });

  it("should not try again when the hub refused the request", async () => {
    const work = vi.fn(async () => {
      throw new ReviewRequestFailed(409, "that recording has stopped");
    });
    await expect(withRetries(work, wait)).rejects.toThrow("that recording has stopped");
    expect(work).toHaveBeenCalledTimes(1);
  });
});
