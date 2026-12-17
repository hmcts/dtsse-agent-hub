/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HELLO_TIMEOUT_MS, POLL_MS, ReviewShell } from "@/components/feedback/ReviewShell";
import { AUDIO_SLICE_MS } from "@/components/feedback/recording";
import { MAX_RECORDING_MS } from "@/feedback/limits";
import { type ShellMessage, type WidgetMessageBody, widgetMessage } from "@/feedback/protocol";
import type { FeedbackThreadView } from "@/feedback/thread-store";

const TOKEN = "a".repeat(43);
const VIEWER = "https://agent-hub-viewer.example";
const FRAME_SRC = `${VIEWER}/_auth?ticket=t`;
const BASE = `/api/ui/feedback/review/${TOKEN}`;
const ANCHOR = { selector: "#go", text: "Continue", tag: "button", rect: { x: 1, y: 2, width: 3, height: 4 }, viewport: { width: 800, height: 600 } };
const SNAPSHOT = [
  { type: 4, timestamp: 1000, data: {} },
  { type: 2, timestamp: 1000, data: {} }
];

function thread(id: string, status: FeedbackThreadView["status"] = "open", body = "Hard to find"): FeedbackThreadView {
  return {
    id,
    projectId: "p",
    linkId: "l",
    pagePath: "/start",
    pageTitle: null,
    theme: null,
    jiraKeys: [],
    refinedIn: null,
    anchor: ANCHOR,
    status,
    author: { oid: "o1", name: "Ann Reviewer" },
    resolvedBy: null,
    resolvedAt: null,
    snapshotBlob: null,
    recordingId: null,
    offsetMs: null,
    scenario: null,
    prototypeVersion: null,
    createdAt: "2026-11-13T10:00:00.000Z",
    updatedAt: "2026-11-13T10:00:00.000Z",
    comments: [{ id: `${id}-c`, author: { oid: "o1", name: "Ann Reviewer" }, body, createdAt: "2026-11-13T10:00:00.000Z", mentions: [] }]
  };
}

interface Call {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

let calls: Call[];
let threads: FeedbackThreadView[];
let blobStatus: number;
let groups: unknown[];
let runAnswers: Array<{ status: string; steps?: string[]; error?: string | null }>;

const SCENARIO = {
  id: "s1",
  title: "Start a claim",
  jiraKey: "HDPI-1",
  story: "As a landlord I want to start a claim.",
  background: "",
  acceptanceCriteria: [{ title: "AC1", gherkin: "Given a start page" }],
  hasSetUp: true
};
const GROUPS = [{ id: "g1", title: "Make a claim", jiraKey: null, scenarios: [SCENARIO] }];

function runView(answer: { status: string; steps?: string[]; error?: string | null }) {
  return { id: "r1", scenarioId: "s1", status: answer.status, steps: answer.steps ?? [], stepCount: 3, error: answer.error ?? null };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function answer(url: string, method: string, body: unknown): Response {
  if (url.startsWith("https://blob.example/")) {
    return new Response(null, { status: blobStatus });
  }
  const path = url.replace(BASE, "");
  if (path.startsWith("/threads?") && method === "GET") {
    return json({ threads });
  }
  if (path === "/threads" && method === "POST") {
    const created = thread("new", "open", (body as { body: string }).body);
    threads = [...threads, created];
    return json({ thread: created, snapshot_url: "https://blob.example/snapshot?sas" }, 201);
  }
  if (path === "/scenarios") {
    return json({ groups });
  }
  if (path === "/scenarios/s1/runs" && method === "POST") {
    return json({ run: runView({ status: "queued" }) }, 202);
  }
  if (path === "/scenarios/s1/runs/r1") {
    return json({ run: runView(runAnswers.shift() ?? { status: "failed", error: "no answer" }) });
  }
  if (path === "/people") {
    return json({ people: [{ oid: "o2", name: "Bob Builder" }] });
  }
  if (path === "/recordings") {
    return json({ recording: { id: "rec-1", startedAt: "2026-11-13T10:00:00.000Z" } }, 201);
  }
  if (path.endsWith("/uploads")) {
    const { kind, seq } = body as { kind: string; seq: number };
    return json({ url: `https://blob.example/${kind}/${seq}?sas`, segment_id: `${kind}-${seq}` }, 201);
  }
  if (path.endsWith("/complete")) {
    return json({ recording: { id: "rec-1" } });
  }
  return json({ error: "not found" }, 404);
}

class FakeMediaRecorder {
  static last: FakeMediaRecorder | undefined;
  mimeType = "audio/webm;codecs=opus";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstart: (() => void) | null = null;
  onstop: (() => void) | null = null;
  started: number | undefined;
  static isTypeSupported = () => true;

  constructor() {
    FakeMediaRecorder.last = this;
  }

  start(timeslice: number) {
    this.started = timeslice;
    queueMicrotask(() => this.onstart?.());
  }

  stop() {
    this.ondataavailable?.({ data: new Blob(["last"]) });
    queueMicrotask(() => this.onstop?.());
  }
}

let getUserMedia: ReturnType<typeof vi.fn>;
let posted: ShellMessage[];

function frame(): HTMLIFrameElement {
  return document.querySelector("iframe") as HTMLIFrameElement;
}

async function fromWidget(body: WidgetMessageBody, init: { origin?: string; source?: MessageEventSource | null } = {}): Promise<void> {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: widgetMessage(body),
        origin: init.origin ?? VIEWER,
        source: init.source === undefined ? (frame().contentWindow as Window) : init.source
      })
    );
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const realSetTimeout = globalThis.setTimeout;

/**
 * Waits on the real clock, leaving the fake one where it is, until `done`. Snapshots and replay segments are gzipped
 * through `CompressionStream`, which runs on the real clock: advancing the fake one does not wait for it.
 */
async function untilReal(done: () => boolean): Promise<void> {
  for (let waited = 0; !done(); waited += 5) {
    if (waited >= 5000) {
      throw new Error("timed out waiting on the real clock");
    }
    await act(async () => {
      await new Promise((resolve) => realSetTimeout(resolve, 5));
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

function snapshotPuts(): Call[] {
  return calls.filter((call) => call.url === "https://blob.example/snapshot?sas");
}

function shell() {
  render(
    <ReviewShell
      token={TOKEN}
      frameSrc={FRAME_SRC}
      projectName="Claims prototype"
      linkLabel="Version 1"
      otherLinks={[]}
      viewerName="Ann Reviewer"
      maskInputs={true}
      retentionDays={30}
    />
  );
  posted = [];
  vi.spyOn(frame().contentWindow as Window, "postMessage").mockImplementation(((message: ShellMessage) => void posted.push(message)) as never);
}

function threadReads(): Call[] {
  return calls.filter((call) => call.method === "GET" && call.url.includes("/threads?"));
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  threads = [thread("t1")];
  blobStatus = 201;
  groups = [];
  runAnswers = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      calls.push({ url, method, body, headers: (init.headers ?? {}) as Record<string, string> });
      return answer(url, method, body);
    })
  );
  getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }));
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function startRecording({ hangOnComplete = false }: { hangOnComplete?: boolean } = {}): Promise<string[]> {
  const completes: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (url.endsWith("/complete")) {
        completes.push(url);
        if (hangOnComplete) {
          return await new Promise<Response>(() => undefined);
        }
      }
      return answer(url, method, typeof init.body === "string" ? JSON.parse(init.body) : init.body);
    })
  );
  shell();
  await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await settle();
  await settle();
  return completes;
}

describe("ReviewShell", () => {
  it("should frame the prototype sandboxed and without top navigation", () => {
    shell();
    expect(frame().getAttribute("sandbox")).toBe(
      "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
    );
    expect(frame().getAttribute("title")).toBe("Version 1");
    expect(frame().getAttribute("src")).toBe(FRAME_SRC);
    expect(frame().hasAttribute("allow")).toBe(false);
    expect(screen.getByTitle("Signed in as Ann Reviewer")).toBeTruthy();
    expect(screen.queryByText("Reviewer")).toBeNull();
  });

  describe("leaving the page", () => {
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it("should not ask before leaving when nothing is at risk", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
      expect(leave()).toBe(false);
    });

    it("should ask before leaving when a comment has text and stop asking when it is emptied", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
      fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
      await fromWidget({ type: "picked", path: "/start", anchor: ANCHOR, snapshot: SNAPSHOT });
      expect(leave()).toBe(false);
      fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "Where is the fee?" } });
      expect(leave()).toBe(true);
      fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "  " } });
      expect(leave()).toBe(false);
    });

    it("should ask before leaving while recording and stop the recording when the page is hidden", async () => {
      const completes = await startRecording();
      expect(leave()).toBe(true);

      window.dispatchEvent(new Event("pagehide"));
      await settle(1000);
      await settle(10_000);
      expect(posted.filter((message) => message.type === "record-stop")).toHaveLength(1);
      expect(completes).toHaveLength(1);
      expect(leave()).toBe(false);
    });
  });

  it("should keep the frame where it is when the page renders again with a fresh ticket", () => {
    const props = {
      token: TOKEN,
      projectName: "Claims prototype",
      linkLabel: "Version 1",
      otherLinks: [],
      viewerName: "Ann Reviewer",
      maskInputs: true,
      retentionDays: 30
    };
    const { rerender } = render(<ReviewShell {...props} frameSrc={FRAME_SRC} />);
    rerender(<ReviewShell {...props} frameSrc={`${VIEWER}/_auth?ticket=fresh`} />);
    expect(frame().getAttribute("src")).toBe(FRAME_SRC);
  });

  describe("the page path above the prototype", () => {
    const pathInput = () => screen.getByRole("textbox", { name: "Prototype page" }) as HTMLInputElement;

    it("should navigate the frame to the typed path under the link's prefix on Enter", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });

      fireEvent.change(pathInput(), { target: { value: " make-a-claim?step=2#top " } });
      fireEvent.keyDown(pathInput(), { key: "Enter" });

      expect(frame().getAttribute("src")).toBe(`${VIEWER}/f/${TOKEN}/make-a-claim?step=2#top`);
    });

    it("should load the page again when the typed path is the one the frame was last sent to", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
      fireEvent.change(pathInput(), { target: { value: "/other" } });
      fireEvent.keyDown(pathInput(), { key: "Enter" });
      const first = frame();

      fireEvent.change(pathInput(), { target: { value: "/other" } });
      fireEvent.keyDown(pathInput(), { key: "Enter" });

      expect(frame()).not.toBe(first);
      expect(frame().getAttribute("src")).toBe(`${VIEWER}/f/${TOKEN}/other`);
    });

    it("should keep the typed path, not the old page's, in the input until the new page says hello", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });

      fireEvent.change(pathInput(), { target: { value: "/other" } });
      fireEvent.keyDown(pathInput(), { key: "Enter" });
      expect(pathInput().value).toBe("/other");

      await fromWidget({ type: "hello", path: "/other/landed", title: "", version: "" });
      expect(pathInput().value).toBe("/other/landed");
    });

    it("should refuse a path that climbs out of the link's prefix and leave the frame alone", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });

      for (const bad of ["../OTHER/page", "/../../_auth?x", "%2e%2e/x"]) {
        fireEvent.change(pathInput(), { target: { value: bad } });
        fireEvent.keyDown(pathInput(), { key: "Enter" });

        expect(screen.getByRole("alert")).toBeTruthy();
        expect(frame().getAttribute("src")).toBe(FRAME_SRC);
      }
    });

    it("should show an error and leave the frame alone when the path is rejected", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });

      for (const bad of ["//evil.example/x", "https://evil.example/x", "/a\\b", "javascript:alert(1)", "   "]) {
        fireEvent.change(pathInput(), { target: { value: bad } });
        fireEvent.keyDown(pathInput(), { key: "Enter" });

        expect(screen.getByRole("alert")).toBeTruthy();
        expect(frame().getAttribute("src")).toBe(FRAME_SRC);
      }
    });

    it("should put the current path back on Escape", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });

      fireEvent.change(pathInput(), { target: { value: "/other" } });
      fireEvent.keyDown(pathInput(), { key: "Escape" });

      expect(pathInput().value).toBe("/start");
      expect(frame().getAttribute("src")).toBe(FRAME_SRC);
    });

    it("should follow the widget's path unless the reviewer is typing in the input", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
      await fromWidget({ type: "navigated", path: "/next" });
      expect(pathInput().value).toBe("/next");

      pathInput().focus();
      fireEvent.change(pathInput(), { target: { value: "/typing" } });
      await fromWidget({ type: "navigated", path: "/later" });
      expect(pathInput().value).toBe("/typing");

      fireEvent.blur(pathInput());
      expect(pathInput().value).toBe("/later");
    });

    it("should still offer the input, with the last path, when the page has no widget", async () => {
      shell();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
      await act(async () => {
        fireEvent.load(frame());
        await vi.advanceTimersByTimeAsync(HELLO_TIMEOUT_MS);
      });

      expect(screen.getAllByText("Page not available for feedback")).toHaveLength(2);
      expect(pathInput().value).toBe("/start");
    });
  });

  it("should show the page's threads and send their markers once the widget says hello", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "Start", version: "" });
    expect(threadReads()[0]?.url).toBe(`${BASE}/threads?page_path=%2Fstart`);
    expect(screen.getByRole("heading", { name: "Comment 1: Ann Reviewer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 open comment" })).toBeTruthy();
    expect(posted.at(-1)).toMatchObject({ type: "markers", threads: [{ id: "t1", number: 1, status: "open" }] });
  });

  it("should ignore a message from the wrong origin or another window", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" }, { origin: "https://proto.example" });
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" }, { source: window });
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" }, { source: null });
    expect(threadReads()).toHaveLength(0);
    expect((screen.getByRole("button", { name: "Add comment" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("should pick an element and create a thread with its snapshot", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    expect(posted.at(-1)).toMatchObject({ type: "pick-start" });
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    await fromWidget({ type: "picked", path: "/start", title: "Start – Claims", anchor: ANCHOR, snapshot: SNAPSHOT });
    expect(screen.getByText("the “Continue” button")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "Where does this go?" } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await untilReal(() => snapshotPuts().length > 0);
    await settle();
    const created = calls.find((call) => call.method === "POST" && call.url === `${BASE}/threads`);
    expect(created?.body).toEqual({ page_path: "/start", page_title: "Start – Claims", anchor: ANCHOR, body: "Where does this go?", snapshot: true });
    const put = snapshotPuts()[0];
    expect(put?.method).toBe("PUT");
    expect(put?.headers["x-ms-blob-type"]).toBe("BlockBlob");
    expect(screen.getByRole("status", { name: "" }).textContent).toContain("Comment saved");
    expect(screen.getByRole("heading", { name: "Comment 2: Ann Reviewer" })).toBeTruthy();
  });

  it("should cancel picking from the bar and when the widget cancels", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    fireEvent.keyDown(window, { altKey: true, code: "KeyC" });
    expect(posted.at(-1)).toMatchObject({ type: "pick-start" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(posted.at(-1)).toMatchObject({ type: "pick-cancel" });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    await fromWidget({ type: "pick-cancel" });
    expect(screen.getByRole("button", { name: "Add comment" })).toBeTruthy();
  });

  it("should ask for consent before using the microphone", async () => {
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    const dialog = screen.getByRole("dialog", { name: "Record your review?" });
    expect(dialog.textContent).toContain("Only this project's team can listen to it.");
    expect(dialog.textContent).toContain("kept for 30 days");
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("should record, upload each chunk and complete the recording", async () => {
    vi.setSystemTime(new Date("2026-11-13T10:00:00.000Z"));
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await settle();
    await settle();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(FakeMediaRecorder.last?.started).toBe(AUDIO_SLICE_MS);
    expect(posted.at(-1)).toMatchObject({ type: "record-start", maskInputs: true });
    const t0 = Date.now();

    await fromWidget({ type: "replay-events", path: "/start", events: [{ type: 3, timestamp: t0 + 500, data: {} }] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUDIO_SLICE_MS);
      FakeMediaRecorder.last?.ondataavailable?.({ data: new Blob(["audio-0"]) });
    });
    await settle();

    await fromWidget({ type: "hello", path: "/next", title: "", version: "" });
    expect(posted.filter((message) => message.type === "record-start")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: /Stop recording/ }));
    await settle(500);
    await untilReal(() => calls.some((call) => call.url.endsWith("/complete")));
    await settle();
    expect(posted.some((message) => message.type === "record-stop")).toBe(true);

    const uploads = calls.filter((call) => call.url.endsWith("/uploads")).map((call) => call.body);
    expect(uploads).toEqual([
      expect.objectContaining({ kind: "replay", seq: 0, offset_ms: 500, page_path: "/start" }),
      { kind: "audio", seq: 0, offset_ms: 0, bytes: 7 },
      { kind: "audio", seq: 1, offset_ms: AUDIO_SLICE_MS, bytes: 4 }
    ]);
    expect(calls.filter((call) => call.method === "PUT").map((call) => call.url)).toEqual([
      "https://blob.example/replay/0?sas",
      "https://blob.example/audio/0?sas",
      "https://blob.example/audio/1?sas"
    ]);
    expect(calls.find((call) => call.url.endsWith("/complete"))?.body).toMatchObject({ duration_ms: expect.any(Number) });
    expect(screen.getByRole("button", { name: "Record" })).toBeTruthy();
  });

  it("should stop once at the time limit when finishing the recording takes longer than a tick", async () => {
    vi.setSystemTime(new Date("2026-11-13T10:00:00.000Z"));
    const completes = await startRecording({ hangOnComplete: true });

    vi.setSystemTime(Date.now() + MAX_RECORDING_MS);
    await settle(1000);
    await settle(10_000);

    expect(posted.filter((message) => message.type === "record-stop")).toHaveLength(1);
    expect(completes).toHaveLength(1);
  });

  it("should carry on and say so when a chunk cannot be uploaded", async () => {
    blobStatus = 500;
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await settle();
    await settle();
    await act(async () => {
      FakeMediaRecorder.last?.ondataavailable?.({ data: new Blob(["audio-0"]) });
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(calls.filter((call) => call.url === "https://blob.example/audio/0?sas")).toHaveLength(4);
    expect(screen.getByRole("alert").textContent).toContain("could not be saved");
  });

  it("should say so when the microphone is refused", async () => {
    getUserMedia.mockRejectedValueOnce(new Error("denied"));
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("microphone could not be used");
    expect(calls.some((call) => call.url.endsWith("/recordings"))).toBe(false);
  });

  it("should poll the page's threads only while the page is visible", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    expect(threadReads()).toHaveLength(1);
    await settle(POLL_MS);
    expect(threadReads()).toHaveLength(2);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await settle(POLL_MS * 2);
    expect(threadReads()).toHaveLength(2);
  });

  it("should read the new page's threads when the frame navigates", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    await fromWidget({ type: "navigated", path: "/next" });
    expect(threadReads().at(-1)?.url).toBe(`${BASE}/threads?page_path=%2Fnext`);
  });

  it("should say feedback is unavailable when no widget says hello after the frame loads", async () => {
    shell();
    fireEvent.load(frame());
    await settle(5000);
    expect(screen.getByText(/Feedback is unavailable on this page/)).toBeTruthy();
  });

  it("should ask the frame's widget whether it is there each time the frame loads", async () => {
    shell();
    posted = [];
    fireEvent.load(frame());
    expect(posted).toEqual([expect.objectContaining({ type: "ping" })]);
  });

  it("should keep comments available when the frame loads after the widget's hello and the widget answers the ping", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    await fromWidget({ type: "hello", path: "/next", title: "", version: "" });
    fireEvent.load(frame());
    await fromWidget({ type: "present", path: "/next" });
    await settle(5000);
    expect(screen.queryByText(/Feedback is unavailable on this page/)).toBeNull();
    expect((screen.getByRole("button", { name: "Add comment" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("should not read the page's threads again when the widget answers the ping for a page it already announced", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    const reads = threadReads().length;
    fireEvent.load(frame());
    await fromWidget({ type: "present", path: "/start" });
    expect(threadReads()).toHaveLength(reads);
  });

  it("should take the page from the widget's answer to the ping when its hello was missed", async () => {
    shell();
    await fromWidget({ type: "present", path: "/start" });
    expect(threadReads().at(-1)?.url).toBe(`${BASE}/threads?page_path=%2Fstart`);
    expect((screen.getByRole("button", { name: "Add comment" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("should focus a thread's card from its marker, and its marker from the card", async () => {
    threads = [thread("t1"), thread("t2")];
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    await fromWidget({ type: "marker-clicked", id: "t2" });
    expect(screen.getByRole("article", { name: "Comment 2: Ann Reviewer" }).className).toContain("ring-2");
    fireEvent.click(screen.getByRole("button", { name: "Comment 1: Ann Reviewer" }));
    expect(posted.at(-1)).toEqual(expect.objectContaining({ type: "focus-thread", id: "t1" }));
  });

  it("should hide resolved threads unless asked, and resolve and reply through the routes", async () => {
    threads = [thread("t1"), thread("t2", "resolved")];
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    expect(screen.queryByRole("heading", { name: "Comment 2: Ann Reviewer" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show resolved" }));
    expect(screen.getByRole("heading", { name: "Comment 2: Ann Reviewer" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
    await settle();
    expect(calls.find((call) => call.method === "PATCH")).toMatchObject({ url: `${BASE}/threads/t1`, body: { status: "resolved" } });
    fireEvent.change(screen.getAllByRole("combobox", { name: "Reply to Ann Reviewer" })[0] as HTMLElement, { target: { value: "Agreed" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Reply" })[0] as HTMLElement);
    await settle();
    expect(calls.find((call) => call.url.endsWith("/comments"))?.body).toEqual({ body: "Agreed" });
  });

  it("should mark a thread whose element the widget cannot find", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    await fromWidget({ type: "detached", ids: ["t1"] });
    expect(screen.getByText(/not on the page as it is now/)).toBeTruthy();
  });
});

describe("ReviewShell's refusals and dialogs", () => {
  it("should keep focus in the consent dialog and close it on Escape", () => {
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    const notNow = screen.getByRole("button", { name: "Not now" });
    const start = screen.getByRole("button", { name: "Start recording" });
    expect(document.activeElement).toBe(notNow);
    fireEvent.keyDown(notNow, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(start);
    fireEvent.keyDown(start, { key: "Tab" });
    expect(document.activeElement).toBe(notNow);
    fireEvent.keyDown(notNow, { key: "a" });
    fireEvent.keyDown(notNow, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Record" }));
  });

  it("should ask for consent once, and go straight to the microphone the next time", async () => {
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Stop recording/ }));
    await settle(500);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await settle();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it("should say why a recording could not start, and let go of the microphone", async () => {
    const stop = vi.fn();
    getUserMedia.mockResolvedValueOnce({ getTracks: () => [{ stop }] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.endsWith("/recordings") ? json({ error: "that is a lot at once" }, 429) : answer(url, "GET", undefined)))
    );
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await settle();
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("The recording could not start: That is a lot at once");
    expect(stop).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("should say why a comment could not be saved, and keep it to try again", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    await fromWidget({ type: "picked", path: "/start", anchor: { ...ANCHOR, text: "x".repeat(80) }, snapshot: [] });
    expect(screen.getByText(/the “x+…” button/)).toBeTruthy();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ error: "body: too long" }, 400))
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "Hmm" } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Body: too long");
    expect(screen.getByRole("form", { name: "New comment" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("form", { name: "New comment" })).toBeNull();
  });

  it("should carry the save shortcut in the box and not in a line or on the button when a comment is being written", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    await fromWidget({ type: "picked", path: "/start", anchor: ANCHOR, snapshot: [] });
    const box = screen.getByRole("combobox", { name: "Your comment" });
    expect(box.getAttribute("placeholder")).toBe("What do you think? Type @ to name someone. (Ctrl+Enter to save)");
    expect(screen.queryByText(/to save/)).toBeNull();
    const save = screen.getByRole("button", { name: "Save comment" });
    expect(save.getAttribute("title")).toBeNull();
    expect(save.getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("should save a comment without a snapshot when the page sent none, and say so when the snapshot upload fails", async () => {
    blobStatus = 403;
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    await fromWidget({ type: "picked", path: "/start", anchor: ANCHOR, snapshot: SNAPSHOT });
    fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "Hmm" } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await untilReal(() => snapshotPuts().length > 0);
    await settle(20_000);
    await settle();
    expect(snapshotPuts()).toHaveLength(4);
    expect(screen.getByRole("alert").textContent).toContain("picture of the page could not be");
  });

  it("should send a comment made during a recording with its place in it", async () => {
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await settle();
    await settle();
    await settle(3000);
    expect(screen.getByRole("button", { name: /Stop recording 00:03/ })).toBeTruthy();
    await fromWidget({ type: "picked", path: "/start", anchor: ANCHOR, snapshot: [] });
    fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "Here" } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await settle();
    const created = calls.find((call) => call.method === "POST" && call.url === `${BASE}/threads`);
    expect(created?.body).toMatchObject({ recording_id: "rec-1", offset_ms: expect.any(Number), snapshot: false });
  });

  it("should say when the page's threads cannot be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.includes("/threads?") ? json({ error: "that feedback link is not there" }, 404) : answer(url, "GET", undefined)))
    );
    shell();
    await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
    expect(screen.getByRole("alert").textContent).toContain("That feedback link is not there");
  });

  it("should not start picking before the widget has said hello", () => {
    shell();
    fireEvent.keyDown(window, { altKey: true, code: "KeyC" });
    expect(posted).toHaveLength(0);
  });

  describe("scenarios", () => {
    async function startScenario(): Promise<void> {
      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await settle();
    }

    it("should show no scenarios, and no button for them, when the link has none", async () => {
      shell();
      await settle();

      expect(screen.queryByRole("navigation", { name: "Scenarios" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Scenarios" })).toBeNull();
    });

    it("should show an epic with no stories as empty, and nothing to start", async () => {
      groups = [{ id: "g2", title: "Empty", jiraKey: null, scenarios: [] }];
      shell();
      await settle();

      expect(screen.getByRole("navigation", { name: "Scenarios" })).toBeTruthy();
      expect(screen.getByText("No stories yet")).toBeTruthy();
    });

    it("should open a story with no set-up and not offer to start it", async () => {
      groups = [{ id: "g1", title: "Make a claim", jiraKey: null, scenarios: [{ ...SCENARIO, hasSetUp: false }] }];
      shell();
      await settle();

      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));

      expect(screen.getAllByText("This story has no set-up yet").length).toBeGreaterThan(0);
      expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("should list the link's scenarios and collapse the list from the bar", async () => {
      groups = GROUPS;
      shell();
      await settle();

      expect(screen.getByRole("navigation", { name: "Scenarios" })).toBeTruthy();
      const toggle = screen.getByRole("button", { name: "Scenarios" });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(toggle);
      expect(screen.queryByRole("navigation", { name: "Scenarios" })).toBeNull();
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
    });

    it("should open a scenario over the frame and close it again", async () => {
      groups = GROUPS;
      shell();
      await settle();

      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      expect(screen.getByRole("region", { name: /Start a claim/ })).toBeTruthy();
      expect(screen.getByText("As a landlord I want to start a claim.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("region")).toBeNull();
    });

    it("should set the scenario up, list its steps, then load the hand-off in the frame and name the scenario in the bar", async () => {
      groups = GROUPS;
      runAnswers = [
        { status: "running", steps: ["Sign in"] },
        { status: "ready", steps: ["Sign in", "Open"] }
      ];
      shell();
      await settle();

      await startScenario();
      await settle(1000);
      expect(screen.getByText("Sign in")).toBeTruthy();
      await settle(1000);

      expect(frame().getAttribute("src")).toBe(`${VIEWER}/f/${TOKEN}/_scenario/r1`);
      expect(screen.queryByRole("region")).toBeNull();
      expect(screen.getByText("Start a claim", { selector: "span.font-semibold" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Restart scenario" })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Start a claim/ }).getAttribute("aria-current")).toBe("true");
      expect(screen.getByText("Scenario ready: Start a claim")).toBeTruthy();
    });

    it("should say why a scenario could not be set up, keep the frame where it was, and let the reviewer try again", async () => {
      groups = GROUPS;
      runAnswers = [{ status: "failed", error: "click Continue: timed out" }];
      shell();
      await settle();

      await startScenario();
      await settle(1000);

      expect(screen.getByRole("alert").textContent).toBe("Click Continue: timed out");
      expect(frame().getAttribute("src")).toBe(FRAME_SRC);
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("should tag a comment and a recording with the scenario being worked through", async () => {
      groups = GROUPS;
      runAnswers = [{ status: "ready" }];
      shell();
      await settle();
      await startScenario();
      await settle(1000);
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });

      fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
      await fromWidget({ type: "picked", path: "/start", anchor: ANCHOR, snapshot: SNAPSHOT });
      fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "Where is the fee?" } });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save comment" })));
      fireEvent.click(screen.getByRole("button", { name: "Record" }));
      fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
      await settle();
      await settle();

      expect(calls.find((call) => call.url.endsWith("/threads") && call.method === "POST")?.body).toMatchObject({ scenario_id: "s1" });
      expect(calls.find((call) => call.url.endsWith("/recordings") && call.method === "POST")?.body).toEqual({ scenario_id: "s1" });
    });

    it("should leave a comment untagged until a scenario is set up", async () => {
      groups = GROUPS;
      shell();
      await settle();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });

      fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
      await fromWidget({ type: "picked", path: "/start", anchor: ANCHOR, snapshot: SNAPSHOT });
      fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "Where is the fee?" } });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save comment" })));

      expect(calls.find((call) => call.url.endsWith("/threads") && call.method === "POST")?.body).not.toHaveProperty("scenario_id");
    });

    it("should run the scenario again from Restart scenario", async () => {
      groups = GROUPS;
      runAnswers = [{ status: "ready" }, { status: "running", steps: ["Sign in"] }];
      shell();
      await settle();
      await startScenario();
      await settle(1000);

      fireEvent.click(screen.getByRole("button", { name: "Restart scenario" }));
      await settle(1000);

      expect(calls.filter((call) => call.url.endsWith("/scenarios/s1/runs") && call.method === "POST")).toHaveLength(2);
      expect(screen.getByRole("region", { name: /Start a claim/ })).toBeTruthy();
      expect(screen.getByText("Sign in")).toBeTruthy();
    });

    it("should disable Restart scenario and Start, and name the scenario, while one is being set up", async () => {
      groups = [{ ...GROUPS[0], scenarios: [SCENARIO, { ...SCENARIO, id: "s2", title: "Add a defendant" }] }];
      runAnswers = [{ status: "ready" }, { status: "running", steps: ["Sign in"] }];
      shell();
      await settle();
      await startScenario();
      await settle(1000);
      fireEvent.click(screen.getByRole("button", { name: "Restart scenario" }));
      await settle(1000);

      expect((screen.getByRole("button", { name: "Restart scenario" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText("Setting up: Start a claim…")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      fireEvent.click(screen.getByRole("button", { name: /Add a defendant/ }));
      expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/Setting up “Start a claim”/)).toBeTruthy();
    });

    it("should leave the frame alone and offer to open a scenario that became ready after its panel was closed", async () => {
      groups = GROUPS;
      runAnswers = [{ status: "ready" }];
      shell();
      await settle();
      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await settle(1000);

      expect(frame().getAttribute("src")).toBe(FRAME_SRC);
      expect(screen.queryByText("Scenario: Start a claim")).toBeNull();
      expect(screen.getByText("Scenario ready — Start a claim")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Open" }));

      expect(frame().getAttribute("src")).toBe(`${VIEWER}/f/${TOKEN}/_scenario/r1`);
      expect(screen.queryByText("Scenario ready — Start a claim")).toBeNull();
      expect(screen.getByText("Start a claim", { selector: "span.font-semibold" })).toBeTruthy();
    });

    it("should keep a comment started before the switch untagged, and tag only the ones made after it", async () => {
      groups = GROUPS;
      runAnswers = [{ status: "ready" }];
      shell();
      await settle();
      await fromWidget({ type: "hello", path: "/start", title: "", version: "" });
      fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
      await fromWidget({ type: "picked", path: "/start", anchor: ANCHOR, snapshot: SNAPSHOT });
      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await settle(1000);
      fireEvent.click(screen.getByRole("button", { name: "Open" }));

      fireEvent.change(screen.getByRole("combobox", { name: "Your comment" }), { target: { value: "Before" } });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save comment" })));

      expect(calls.find((call) => call.url.endsWith("/threads") && call.method === "POST")?.body).not.toHaveProperty("scenario_id");
    });
  });

  describe("presenting a scenario", () => {
    const DEMO = {
      goLive: ["Sign in before you share your screen"],
      sections: [{ title: "Walkthrough", steps: [{ say: "I start on the statement page.", do: "Enter 1 9 2026", images: [{ name: "s01-start.png" }] }] }]
    };
    const PRESENTED = { ...SCENARIO, hasDemo: true, demo: DEMO };
    const SCRIPT_URL = `/review/${TOKEN}/script/s1`;
    const SCRIPT_TAB = "agent-hub-demo-script-s1";
    const BLOCKED = "Your browser blocked the script's tab, so it's beside the prototype instead. Allow pop-ups for the hub to open it in its own tab.";

    /** The browser's `window.open`, answering a tab that can be focused, or null as a pop-up blocker does. */
    function browserOpens(tab: boolean) {
      const focus = vi.fn();
      const open = vi.spyOn(window, "open").mockImplementation(() => (tab ? ({ focus } as unknown as Window) : null));
      return { open, focus };
    }

    async function demoScenario(): Promise<void> {
      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      fireEvent.click(screen.getByRole("button", { name: "Demo" }));
      await settle();
    }

    it("should open the script in its own named tab inside the Demo click, before the run is asked for", async () => {
      groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
      runAnswers = [{ status: "ready" }];
      shell();
      await settle();
      let runsWhenOpened = -1;
      const focus = vi.fn();
      const open = vi.spyOn(window, "open").mockImplementation(() => {
        runsWhenOpened = calls.filter((call) => call.url.endsWith("/runs")).length;
        return { focus } as unknown as Window;
      });

      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      fireEvent.click(screen.getByRole("button", { name: "Demo" }));

      // Called synchronously in the click: a pop-up blocker allows a tab only inside the user's gesture.
      expect(open).toHaveBeenCalledExactlyOnceWith(SCRIPT_URL, SCRIPT_TAB);
      expect(runsWhenOpened).toBe(0);
      expect(focus).toHaveBeenCalledOnce();
    });

    it("should set the scenario up as Start does and keep the comments rail, with no script in the shared tab", async () => {
      groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
      runAnswers = [{ status: "running", steps: ["Sign in"] }, { status: "ready" }];
      browserOpens(true);
      shell();
      await settle();

      await demoScenario();
      expect(screen.getByRole("button", { name: "Setting up…" })).toBeTruthy();
      await settle(1000);
      await settle(1000);

      expect(calls.filter((call) => call.url.endsWith("/scenarios/s1/runs") && call.method === "POST")).toHaveLength(1);
      expect(frame().getAttribute("src")).toBe(`${VIEWER}/f/${TOKEN}/_scenario/r1`);
      expect(screen.queryByRole("complementary", { name: "Demo script" })).toBeNull();
      expect(screen.queryByText("I start on the statement page.")).toBeNull();
      expect(screen.getByRole("complementary", { name: "Comments on this page" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Script" })).toBeNull();
      expect(screen.queryByText(BLOCKED)).toBeNull();
      expect(screen.getByText("Scenario ready: Start a claim")).toBeTruthy();
    });

    it("should bring the same tab back with Open script while the scenario is set up", async () => {
      groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
      runAnswers = [{ status: "ready" }];
      const { open, focus } = browserOpens(true);
      shell();
      await settle();
      await demoScenario();
      await settle(1000);

      fireEvent.click(screen.getByRole("button", { name: "Open script" }));

      expect(open).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenLastCalledWith(SCRIPT_URL, SCRIPT_TAB);
      expect(focus).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("complementary", { name: "Demo script" })).toBeNull();
    });

    it("should offer no Open script for a scenario with no demo", async () => {
      groups = GROUPS;
      runAnswers = [{ status: "ready" }];
      shell();
      await settle();

      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await settle(1000);

      expect(screen.getByRole("button", { name: "Restart scenario" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Open script" })).toBeNull();
    });

    it("should keep the comments rail, and open no tab, when a scenario with a demo is started with Start", async () => {
      groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
      runAnswers = [{ status: "ready" }];
      const { open } = browserOpens(true);
      shell();
      await settle();

      fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      await settle(1000);

      expect(open).not.toHaveBeenCalled();
      expect(frame().getAttribute("src")).toBe(`${VIEWER}/f/${TOKEN}/_scenario/r1`);
      expect(screen.queryByRole("complementary", { name: "Demo script" })).toBeNull();
      expect(screen.getByRole("complementary", { name: "Comments on this page" })).toBeTruthy();
    });

    describe("when the browser blocks the script's tab", () => {
      beforeEach(() => {
        browserOpens(false);
      });

      it("should say so, then show the script in place of the comments once the scenario is set up", async () => {
        groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
        runAnswers = [{ status: "running", steps: ["Sign in"] }, { status: "ready" }];
        shell();
        await settle();

        await demoScenario();
        expect(screen.getByRole("alert").textContent).toContain(BLOCKED);
        await settle(1000);
        await settle(1000);

        expect(frame().getAttribute("src")).toBe(`${VIEWER}/f/${TOKEN}/_scenario/r1`);
        const script = screen.getByRole("complementary", { name: "Demo script" });
        expect(within(script).getByText("I start on the statement page.")).toBeTruthy();
        expect(within(script).getByText("Walkthrough")).toBeTruthy();
        expect((script.querySelector("img") as HTMLImageElement).getAttribute("src")).toBe(`${BASE}/scenarios/s1/demo-images/s01-start.png`);
        expect(screen.queryByRole("complementary", { name: "Comments on this page" })).toBeNull();
        expect(screen.getByText("Scenario ready: Start a claim. The demo script is in the right-hand panel, since its own tab was blocked.")).toBeTruthy();
      });

      it("should switch between the script and the comments, and close the demo back to the comments", async () => {
        groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
        runAnswers = [{ status: "ready" }];
        shell();
        await settle();
        await demoScenario();
        await settle(1000);

        fireEvent.click(screen.getByRole("button", { name: "Comments" }));
        expect(screen.getByRole("complementary", { name: "Comments on this page" })).toBeTruthy();
        expect(screen.queryByRole("complementary", { name: "Demo script" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Script" }));
        fireEvent.click(screen.getByRole("button", { name: "Close demo" }));

        expect(screen.queryByRole("complementary", { name: "Demo script" })).toBeNull();
        expect(screen.getByRole("complementary", { name: "Comments on this page" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Script" })).toBeNull();
      });

      it("should bring the comments back to write one, from the script", async () => {
        groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
        runAnswers = [{ status: "ready" }];
        shell();
        await settle();
        await demoScenario();
        await settle(1000);
        await fromWidget({ type: "hello", path: "/start", title: "", version: "" });

        fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
        await fromWidget({ type: "picked", path: "/start", anchor: ANCHOR, snapshot: SNAPSHOT });

        expect(screen.getByRole("combobox", { name: "Your comment" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Comments" }).getAttribute("aria-pressed")).toBe("true");
      });

      it("should keep the script open across Restart scenario", async () => {
        groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
        runAnswers = [{ status: "ready" }, { status: "ready" }];
        shell();
        await settle();
        await demoScenario();
        await settle(1000);

        fireEvent.click(screen.getByRole("button", { name: "Restart scenario" }));
        await settle(1000);

        expect(calls.filter((call) => call.url.endsWith("/scenarios/s1/runs") && call.method === "POST")).toHaveLength(2);
        expect(screen.getByRole("complementary", { name: "Demo script" })).toBeTruthy();
      });

      it("should open the script with a demo that became ready after its panel was closed", async () => {
        groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
        runAnswers = [{ status: "ready" }];
        shell();
        await settle();
        fireEvent.click(screen.getByRole("button", { name: /Start a claim/ }));
        fireEvent.click(screen.getByRole("button", { name: "Demo" }));
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        await settle(1000);

        expect(screen.queryByRole("complementary", { name: "Demo script" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Open" }));

        expect(screen.getByRole("complementary", { name: "Demo script" })).toBeTruthy();
      });

      it("should put the script beside the prototype from Open script, and take it out again once a tab opens", async () => {
        groups = [{ ...GROUPS[0], scenarios: [PRESENTED] }];
        runAnswers = [{ status: "ready" }];
        shell();
        await settle();
        await demoScenario();
        await settle(1000);
        fireEvent.click(screen.getByRole("button", { name: "Close demo" }));
        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

        fireEvent.click(screen.getByRole("button", { name: "Open script" }));
        expect(screen.getByRole("complementary", { name: "Demo script" })).toBeTruthy();
        expect(screen.getByRole("alert").textContent).toContain(BLOCKED);

        browserOpens(true);
        fireEvent.click(screen.getByRole("button", { name: "Open script" }));
        expect(screen.queryByRole("complementary", { name: "Demo script" })).toBeNull();
        expect(screen.getByRole("complementary", { name: "Comments on this page" })).toBeTruthy();
      });
    });
  });
});
