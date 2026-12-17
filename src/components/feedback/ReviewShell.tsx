"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { initials } from "@/components/Avatar";
import { MAX_RECORDING_MS } from "@/feedback/limits";
import {
  isWidgetMessage,
  type MarkerThread,
  type RecordedEvent,
  type ShellMessageBody,
  shellMessage,
  type WidgetAnchor,
  type WidgetMessage
} from "@/feedback/protocol";
import type { ReviewerScenario, ReviewerScenarioGroup } from "@/feedback/reviewer-run-store";
import type { FeedbackThreadView } from "@/feedback/thread-store";
import { CommentsRail } from "./CommentsRail";
import { DemoRail, RailSwitch, type RailView } from "./DemoRail";
import { type LinkChoice, LinkSwitcher } from "./LinkSwitcher";
import { type RecordingSession, startRecordingSession } from "./recording";
import {
  checkPagePath,
  demoImageUrl,
  gzipJson,
  openDemoScript,
  type Person,
  prototypePageUrl,
  putBlob,
  type ReviewApi,
  ReviewRequestFailed,
  reviewApi,
  scenarioHandoffUrl,
  withRetries
} from "./reviewClient";
import { ScenarioNav } from "./ScenarioNav";
import { ScenarioPanel } from "./ScenarioPanel";
import { button, Icon, Key, Spinner } from "./shellLook";
import { useScenarioRun } from "./useScenarioRun";

/**
 * The review page around a framed prototype: a bar with Add comment and Record centred, the scenarios and comments
 * toggles at its edges and the reviewer's initials, the scenarios down the left, the frame inset in the middle under a
 * strip naming its page and scenario, and the page's comment threads down the right. Both sides collapse so the
 * prototype can have the width. It never reloads, so the microphone runs on across the frame's page loads.
 *
 * It talks to the widget in the frame only by `postMessage`, and takes a message only from the frame's own window at
 * the viewer's origin. It is the only thing that calls the hub's feedback routes; the widget calls nothing.
 */

const BLOCKED_SCRIPT = "Your browser blocked the script's tab, so it's beside the prototype instead. Allow pop-ups for the hub to open it in its own tab.";

export interface ReviewShellProps {
  token: string;
  /** The frame's first `src`: the viewer's `/_auth?ticket=…`, which lands on the page under the link's prefix. */
  frameSrc: string;
  projectName: string;
  linkLabel: string;
  /** The project's other live links, for the switcher beside the label. */
  otherLinks: LinkChoice[];
  viewerName: string;
  maskInputs: boolean;
  retentionDays: number;
  /** For tests, which replace the hub's routes. */
  api?: ReviewApi;
}

export const POLL_MS = 15_000;
/** How long after the frame loads the widget has to say hello before the page is called unsupported. */
export const HELLO_TIMEOUT_MS = 5000;

interface Draft {
  path: string;
  title: string;
  anchor: WidgetAnchor;
  snapshot: RecordedEvent[];
  /** The scenario on show when the comment was started, so one carried over a switch keeps what it was written about. */
  scenarioId: string | null;
}

interface Recording {
  session: RecordingSession;
  startedAt: number;
}

function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function messageOf(error: unknown): string {
  return error instanceof ReviewRequestFailed ? error.message : "Something went wrong. Try again.";
}

export function ReviewShell(props: ReviewShellProps) {
  const { token, projectName, linkLabel, otherLinks, viewerName, maskInputs, retentionDays } = props;
  const api = useMemo(() => props.api ?? reviewApi(token), [props.api, token]);
  // The first ticket until a scenario is set up: the page mints a fresh one each time it renders, as a refresh does,
  // and a new `src` would reload the prototype at the link's landing page, losing the reviewer's place and the page
  // being recorded. A scenario's hand-off is the one `src` that is meant to.
  const [frameSrc, setFrameSrc] = useState(props.frameSrc);
  // Bumped on every jump so typing the address the frame is already at still loads it again.
  const [frameKey, setFrameKey] = useState(0);
  const frameOrigin = useMemo(() => new URL(frameSrc).origin, [frameSrc]);
  const frame = useRef<HTMLIFrameElement>(null);
  const recordButton = useRef<HTMLButtonElement>(null);
  const helloSinceLoad = useRef(false);
  const pathInput = useRef<HTMLInputElement>(null);

  const [path, setPath] = useState<string | null>(null);
  const [typedPath, setTypedPath] = useState<string | null>(null);
  // What the reviewer jumped to, shown until the new page says hello.
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const pathErrorId = useId();
  const [unavailable, setUnavailable] = useState(false);
  const [threads, setThreads] = useState<FeedbackThreadView[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [missing, setMissing] = useState<readonly string[]>([]);
  const [showResolved, setShowResolved] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [consentOpen, setConsentOpen] = useState(false);
  const [consented, setConsented] = useState(false);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [recordBusy, setRecordBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [groups, setGroups] = useState<ReviewerScenarioGroup[]>([]);
  const [navOpen, setNavOpen] = useState(true);
  const [panelFor, setPanelFor] = useState<ReviewerScenario | null>(null);
  const [active, setActive] = useState<ReviewerScenario | null>(null);
  const [readyRun, setReadyRun] = useState<{ scenario: ReviewerScenario; runId: string; demo: boolean } | null>(null);
  // The scenario being presented with its script beside the prototype, which is only when the browser blocked the
  // script's own tab: it is in the right-hand rail in place of the comments while `railView` says so.
  const [demo, setDemo] = useState<ReviewerScenario | null>(null);
  const [railView, setRailView] = useState<RailView>("comments");
  // The scenario whose run was begun by Demo, and whether its script goes in the rail once it is ready because its tab
  // was blocked.
  const [demoRunFor, setDemoRunFor] = useState<{ id: string; inRail: boolean } | null>(null);

  const recordingRef = useRef<Recording | null>(null);
  recordingRef.current = recording;
  const stopping = useRef(false);
  const pathRef = useRef<string | null>(null);
  pathRef.current = path;
  const activeRef = useRef<ReviewerScenario | null>(null);
  activeRef.current = active;
  const panelForRef = useRef<ReviewerScenario | null>(null);
  panelForRef.current = panelFor;
  const demoRef = useRef<ReviewerScenario | null>(null);
  demoRef.current = demo;
  const demoRunForRef = useRef<{ id: string; inRail: boolean } | null>(null);
  demoRunForRef.current = demoRunFor;

  // A script in the rail stays open across Restart scenario, and closes when another scenario is switched to without one.
  const switchTo = (scenario: ReviewerScenario, runId: string, asDemo = false) => {
    setActive(scenario);
    setPanelFor(null);
    setReadyRun(null);
    setPath(null);
    setPendingPath(null);
    setFrameSrc(scenarioHandoffUrl(frameOrigin, token, runId));
    setDemoRunFor(null);
    if (asDemo) {
      setDemo(scenario);
      setRailView("script");
      setPanelOpen(true);
      setAnnouncement(`Scenario ready: ${scenario.title}. The demo script is in the right-hand panel, since its own tab was blocked.`);
      return;
    }
    if (demoRef.current !== null && demoRef.current.id !== scenario.id) {
      setDemo(null);
      setRailView("comments");
    }
    setAnnouncement(`Scenario ready: ${scenario.title}`);
  };

  const scenarioRun = useScenarioRun(api, (scenario, runId) => {
    const asDemo = demoRunForRef.current?.id === scenario.id && demoRunForRef.current.inRail;
    if (panelForRef.current?.id === scenario.id) {
      switchTo(scenario, runId, asDemo);
    } else {
      setReadyRun({ scenario, runId, demo: asDemo });
      setAnnouncement(`Scenario ready: ${scenario.title}`);
    }
  });

  const goToPath = (typed: string) => {
    const checked = checkPagePath(token, typed);
    if (!checked.ok) {
      setPathError(checked.error);
      return;
    }
    setTypedPath(null);
    setPathError(null);
    setPath(null);
    setPendingPath(checked.path);
    setFrameSrc(prototypePageUrl(frameOrigin, token, checked.path));
    setFrameKey((key) => key + 1);
    pathInput.current?.blur();
  };

  const send = useCallback(
    (body: ShellMessageBody) => {
      frame.current?.contentWindow?.postMessage(shellMessage(body), frameOrigin);
    },
    [frameOrigin]
  );

  const refresh = useCallback(
    async (pagePath: string | null = pathRef.current) => {
      if (pagePath === null) {
        return;
      }
      try {
        const loaded = await api.threads(pagePath);
        if (pathRef.current === pagePath) {
          setThreads(loaded);
        }
      } catch (error) {
        setNotice(messageOf(error));
      }
    },
    [api]
  );

  useEffect(() => {
    api.people().then(setPeople, () => undefined);
    api.scenarios().then(setGroups, () => undefined);
  }, [api]);

  const numbered = useMemo(() => threads.map((thread, index) => ({ thread, number: index + 1 })), [threads]);
  const visible = useMemo(() => numbered.filter(({ thread }) => showResolved || thread.status !== "resolved"), [numbered, showResolved]);
  const openCount = threads.filter((thread) => thread.status === "open").length;

  useEffect(() => {
    if (path === null) {
      return;
    }
    const markers: MarkerThread[] = visible.map(({ thread, number }) => ({ id: thread.id, number, anchor: thread.anchor, status: thread.status }));
    send({ type: "markers", threads: markers });
  }, [visible, path, send]);

  const stopRecording = useCallback(async () => {
    const current = recordingRef.current;
    // The time limit and the button can both ask while a stop is still uploading its last segments, and a second
    // `session.stop()` would complete the recording twice.
    if (current === null || stopping.current) {
      return;
    }
    stopping.current = true;
    setRecordBusy(true);
    send({ type: "record-stop" });
    try {
      await current.session.stop();
      setAnnouncement("Recording saved");
    } catch (error) {
      setNotice(`The recording could not be finished: ${messageOf(error)}`);
    } finally {
      stopping.current = false;
      setRecording(null);
      setRecordBusy(false);
    }
  }, [send]);

  const onWidget = useCallback(
    (message: WidgetMessage) => {
      const arrived = (pagePath: string) => {
        helloSinceLoad.current = true;
        setUnavailable(false);
        pathRef.current = pagePath;
        setPath(pagePath);
        setMissing([]);
        setPicking(false);
        void refresh(pagePath);
        if (recordingRef.current !== null) {
          send({ type: "record-start", maskInputs });
        }
      };
      switch (message.type) {
        case "present":
          // A `hello` the shell missed, posted before its listener was attached, is caught up on here; otherwise the
          // page is the one already announced, and nothing about it has changed.
          if (pathRef.current === message.path) {
            helloSinceLoad.current = true;
            setUnavailable(false);
          } else {
            arrived(message.path);
          }
          break;
        case "hello":
          arrived(message.path);
          break;
        case "navigated":
          pathRef.current = message.path;
          setPath(message.path);
          setMissing([]);
          void refresh(message.path);
          break;
        case "pick-cancel":
          setPicking(false);
          break;
        case "picked":
          setPicking(false);
          setDraft({
            path: message.path,
            title: message.title ?? "",
            anchor: message.anchor,
            snapshot: message.snapshot,
            scenarioId: activeRef.current?.id ?? null
          });
          setDraftBody("");
          setPanelOpen(true);
          setRailView("comments");
          break;
        case "marker-clicked":
          setFocused(message.id);
          setPanelOpen(true);
          setRailView("comments");
          break;
        case "replay-events":
          recordingRef.current?.session.addReplay(message.path, message.events);
          break;
        case "detached":
          setMissing(message.ids);
          break;
      }
    },
    [refresh, send, maskInputs]
  );

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.origin !== frameOrigin || event.source === null || event.source !== frame.current?.contentWindow || !isWidgetMessage(event.data)) {
        return;
      }
      onWidget(event.data);
    };
    window.addEventListener("message", listener);
    // The first page's widget may have said `hello` before this listener was here to hear it.
    send({ type: "ping" });
    return () => window.removeEventListener("message", listener);
  }, [frameOrigin, onWidget, send]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    };
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (recording === null) {
      return;
    }
    const timer = setInterval(() => {
      const ms = Date.now() - recording.startedAt;
      setElapsed(ms);
      if (ms >= MAX_RECORDING_MS) {
        clearInterval(timer);
        void stopRecording();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [recording, stopRecording]);

  const recordingRunning = recording !== null;
  const unsavedComment = draft !== null && draftBody.trim() !== "";

  // With no Finish button, closing the tab is how a recording or a half-written comment is lost, so the browser is
  // asked to confirm only while there is something to lose.
  useEffect(() => {
    if (!recordingRunning && !unsavedComment) {
      return;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [recordingRunning, unsavedComment]);

  // Best effort: a page being left may not finish the uploads, but the recording is closed off as far as it can be.
  useEffect(() => {
    if (!recordingRunning) {
      return;
    }
    const onPageHide = () => void stopRecording();
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [recordingRunning, stopRecording]);

  // A page's widget runs before the frame's `load`, so its `hello` has usually arrived already: the flag is cleared
  // and the widget asked again, and only a page that does not answer is the one without a widget.
  const onFrameLoad = () => {
    helloSinceLoad.current = false;
    send({ type: "ping" });
    setTimeout(() => {
      if (!helloSinceLoad.current) {
        setUnavailable(true);
        setPicking(false);
      }
    }, HELLO_TIMEOUT_MS);
  };

  const togglePicking = useCallback(() => {
    if (path === null) {
      return;
    }
    if (picking) {
      send({ type: "pick-cancel" });
      setPicking(false);
      return;
    }
    setDraft(null);
    send({ type: "pick-start" });
    setPicking(true);
    frame.current?.focus();
  }, [path, picking, send]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === "KeyC") {
        event.preventDefault();
        togglePicking();
      } else if (event.key === "Escape" && picking) {
        send({ type: "pick-cancel" });
        setPicking(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePicking, picking, send]);

  const saveDraft = async () => {
    const body = draftBody.trim();
    if (draft === null || body === "" || saving) {
      return;
    }
    setSaving(true);
    const current = recordingRef.current;
    try {
      const { thread, snapshotUrl } = await api.createThread({
        pagePath: draft.path,
        pageTitle: draft.title,
        anchor: draft.anchor,
        body,
        snapshot: draft.snapshot.length > 0,
        ...(draft.scenarioId === null ? {} : { scenarioId: draft.scenarioId }),
        ...(current === null ? {} : { recording: { id: current.session.recordingId, offsetMs: current.session.elapsed() } })
      });
      setDraft(null);
      setDraftBody("");
      setAnnouncement("Comment saved");
      setFocused(thread.id);
      if (snapshotUrl !== null) {
        const bytes = await gzipJson(draft.snapshot);
        await withRetries(() => putBlob(snapshotUrl, bytes, "application/json")).catch(() =>
          setNotice("Your comment was saved, but the picture of the page could not be.")
        );
      }
      await refresh(draft.path);
    } catch (error) {
      setNotice(messageOf(error));
    } finally {
      setSaving(false);
    }
  };

  const beginRecording = async () => {
    setConsentOpen(false);
    setConsented(true);
    setRecordBusy(true);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setNotice("Your microphone could not be used. Check the browser lets this page use it, and try again.");
      setRecordBusy(false);
      recordButton.current?.focus();
      return;
    }
    try {
      const session = await startRecordingSession({ api, stream, onUploadError: setNotice, scenarioId: activeRef.current?.id });
      setElapsed(0);
      setRecording({ session, startedAt: Date.now() });
      send({ type: "record-start", maskInputs });
      setAnnouncement("Recording started");
    } catch (error) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      setNotice(`The recording could not start: ${messageOf(error)}`);
    } finally {
      setRecordBusy(false);
      recordButton.current?.focus();
    }
  };

  const onRecord = () => {
    if (recording !== null) {
      void stopRecording();
    } else if (consented) {
      void beginRecording();
    } else {
      setConsentOpen(true);
    }
  };

  const threadActions = (thread: FeedbackThreadView) => ({
    onReply: async (body: string) => {
      try {
        await api.reply(thread.id, body);
        setAnnouncement("Reply saved");
        await refresh();
        return null;
      } catch (error) {
        return messageOf(error);
      }
    },
    onStatus: async (status: "open" | "resolved") => {
      try {
        await api.setStatus(thread.id, status);
        setAnnouncement(status === "resolved" ? "Comment resolved" : "Comment reopened");
        await refresh();
        return null;
      } catch (error) {
        return messageOf(error);
      }
    },
    onFocus: () => {
      if (focused !== thread.id) {
        setFocused(thread.id);
        send({ type: "focus-thread", id: thread.id });
      }
    }
  });

  const canComment = path !== null && !unavailable;
  const hasScenarios = groups.length > 0;

  const chooseScenario = (scenario: ReviewerScenario) => {
    setPanelFor(scenario);
  };

  const settingUp = scenarioRun.state.phase === "running" ? scenarioRun.state.scenario : null;

  const restartScenario = () => {
    if (active !== null && settingUp === null) {
      setPanelFor(active);
      scenarioRun.start(active);
    }
  };

  const closePanel = () => {
    setPanelFor(null);
    if (scenarioRun.state.phase === "failed") {
      scenarioRun.reset();
      setDemoRunFor(null);
    }
  };

  /**
   * Opens a scenario's script in its own tab, so a presenter sharing the prototype's tab never shows it. Called inside
   * the click, before anything is awaited, or the browser blocks it. Answers whether the tab opened; when the browser
   * blocked it, the script has to go in the rail instead, and the notice says why.
   */
  const openScript = (scenario: ReviewerScenario): boolean => {
    if (openDemoScript(token, scenario.id)) {
      // The tab has it now, so the rail goes back to the comments rather than show it on the shared screen too.
      if (demoRef.current !== null) {
        setDemo(null);
        setRailView("comments");
      }
      return true;
    }
    setNotice(BLOCKED_SCRIPT);
    return false;
  };

  const startDemo = (scenario: ReviewerScenario) => {
    const inTab = openScript(scenario);
    setDemoRunFor({ id: scenario.id, inRail: !inTab });
    scenarioRun.start(scenario);
  };

  const reopenScript = () => {
    if (active === null || openScript(active)) {
      return;
    }
    setDemo(active);
    setRailView("script");
    setPanelOpen(true);
  };

  const closeDemo = () => {
    setDemo(null);
    setRailView("comments");
    setAnnouncement("Demo script closed");
  };

  const showingScript = panelOpen && demo?.demo != null && railView === "script";

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-asst-bg font-plex text-asst-text">
      <p aria-live="polite" role="status" className="sr-only">
        {announcement}
      </p>
      <header className="grid min-h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-b border-asst-line bg-asst-panel px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        {/* Below xl the Scenarios, Stop recording and open-comments labels become screen-reader text, and the viewer's
            name does so below 2xl, keeping every name; below sm the Add comment and Record group drops to a row of its
            own, still centred. */}
        <div className="flex min-w-0 items-center justify-start gap-2 col-start-1 row-start-1">
          {hasScenarios ? (
            <button
              type="button"
              onClick={() => setNavOpen((open) => !open)}
              aria-expanded={navOpen}
              aria-controls="review-scenarios"
              className={button("quiet")}
            >
              <Icon name="railLeft" />
              <span className="sr-only xl:not-sr-only">Scenarios</span>
            </button>
          ) : null}
          <div className="flex min-w-0 items-baseline gap-1 px-1 text-sm">
            <h1 className="flex min-w-0 items-baseline gap-2" title={`${projectName} – ${linkLabel}`}>
              <span className="min-w-0 shrink truncate font-semibold">{projectName}</span>
              <span aria-hidden="true" className="shrink-0 text-asst-faint">
                /
              </span>
              <span className="sr-only"> – </span>
              <span className="min-w-0 truncate text-asst-muted">{linkLabel}</span>
            </h1>
            <LinkSwitcher others={otherLinks} />
          </div>
        </div>
        <div className="col-span-2 col-start-1 row-start-2 flex items-center justify-center gap-2 justify-self-center sm:col-span-1 sm:col-start-2 sm:row-start-1">
          <button
            type="button"
            onClick={togglePicking}
            disabled={!canComment && !picking}
            aria-keyshortcuts="Alt+C"
            aria-pressed={picking}
            title={picking ? undefined : "Add comment (Alt+C)"}
            className={button(picking ? "secondary" : "primary")}
          >
            {picking ? null : <Icon name="comment" />}
            {picking ? "Cancel" : "Add comment"}
          </button>
          <button
            ref={recordButton}
            type="button"
            onClick={onRecord}
            disabled={recordBusy}
            aria-pressed={recording !== null}
            className={button(recording === null ? "secondary" : "recording")}
          >
            {recording === null ? (
              <>
                <span aria-hidden="true" className="size-2.5 rounded-full border-2 border-asst-error" />
                Record
              </>
            ) : (
              <>
                <span aria-hidden="true" className="size-2.5 rounded-[2px] bg-asst-error" />
                <span className="sr-only xl:not-sr-only">Stop recording</span> <span className="tabular-nums">{clock(elapsed)}</span>
              </>
            )}
          </button>
        </div>
        <div className="flex min-w-0 items-center justify-end gap-2 col-start-2 row-start-1 sm:col-start-3">
          <button
            type="button"
            onClick={() => setPanelOpen((open) => !open)}
            aria-expanded={panelOpen}
            aria-controls={showingScript ? "review-demo" : "review-comments"}
            className={button("quiet")}
          >
            <Icon name="railRight" />
            <span className="tabular-nums">{openCount}</span>{" "}
            <span className="sr-only xl:not-sr-only">{openCount === 1 ? "open comment" : "open comments"}</span>
          </button>
          <div className="flex min-w-0 items-center gap-2 pl-0.5" title={`Signed in as ${viewerName}`}>
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-asst-active text-[11px] font-semibold text-asst-body"
            >
              {initials(viewerName)}
            </span>
            <span className="sr-only max-w-[160px] truncate text-xs text-asst-muted 2xl:not-sr-only 2xl:block 2xl:overflow-hidden 2xl:whitespace-nowrap">
              {viewerName}
            </span>
          </div>
        </div>
      </header>
      {recording === null ? null : (
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-asst-error/40 bg-asst-error/10 px-4 text-[13px]">
          <span aria-hidden="true" className="size-2 rounded-full bg-asst-error" />
          <span className="font-semibold">Recording</span>
          <span className="truncate text-asst-muted">Your voice and what you do on the prototype are being recorded. Choose Stop recording to finish.</span>
        </div>
      )}
      {notice === null ? null : (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-asst-warn/40 bg-asst-warn/10 px-4 py-1.5 text-[13px] text-asst-text">
          <Icon name="warning" className="size-4 text-asst-warn" />
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className={button("quiet", "sm")}>
            Dismiss
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {hasScenarios && navOpen ? (
          <ScenarioNav
            groups={groups}
            activeId={active?.id ?? null}
            onChoose={chooseScenario}
            settingUpId={settingUp?.id ?? null}
            readyId={readyRun?.scenario.id ?? null}
          />
        ) : null}
        <main aria-label="Prototype" className="flex min-w-0 flex-1 flex-col bg-asst-rail p-2">
          <div
            className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border shadow-sm ${picking ? "border-asst-accent ring-1 ring-asst-accent" : "border-asst-line"}`}
          >
            <div
              className={`flex h-9 shrink-0 items-center gap-3 border-b px-3 text-xs ${picking ? "border-asst-accent-line bg-asst-accent/10" : "border-asst-line bg-asst-panel"}`}
            >
              {picking ? (
                <span className="flex min-w-0 items-center gap-2">
                  <Icon name="pointer" className="size-3.5 text-asst-accent" />
                  <span className="shrink-0 font-semibold text-asst-text">Choose what to comment on</span>
                  <span className="truncate text-asst-muted">
                    Click it, or <Key>Tab</Key> to it and press <Key>Enter</Key>. <Key>Esc</Key> stops choosing.
                  </span>
                </span>
              ) : (
                <>
                  <span className="shrink-0 font-medium text-asst-muted">Prototype</span>
                  <input
                    ref={pathInput}
                    type="text"
                    aria-label="Prototype page"
                    aria-invalid={pathError !== null}
                    aria-describedby={pathError === null ? undefined : pathErrorId}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={unavailable ? "/" : "Loading…"}
                    value={typedPath ?? path ?? pendingPath ?? ""}
                    onChange={(event) => {
                      setTypedPath(event.target.value);
                      setPathError(null);
                    }}
                    onBlur={() => {
                      setTypedPath(null);
                      setPathError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        goToPath(typedPath ?? path ?? pendingPath ?? "");
                      } else if (event.key === "Escape") {
                        setTypedPath(null);
                        setPathError(null);
                        pathInput.current?.blur();
                      }
                    }}
                    className={`min-w-0 max-w-md flex-1 truncate rounded border bg-transparent px-1 py-0.5 font-plex-mono text-asst-faint outline-hidden hover:border-asst-line focus:border-asst-accent-line focus:text-asst-text ${pathError === null ? "border-transparent" : "border-asst-error"}`}
                  />
                  {pathError === null ? null : (
                    <span id={pathErrorId} role="alert" className="shrink-0 text-asst-error">
                      {pathError}
                    </span>
                  )}
                  {unavailable ? <span className="shrink-0 text-asst-faint">Page not available for feedback</span> : null}
                </>
              )}
              <div className="ml-auto flex min-w-0 items-center gap-3">
                {settingUp === null ? null : (
                  <span className="flex min-w-0 items-center gap-1.5 text-asst-muted">
                    <Spinner size="sm" className="text-asst-accent" />
                    <span className="truncate" title={settingUp.title}>
                      Setting up: {settingUp.title}…
                    </span>
                  </span>
                )}
                {readyRun === null ? null : (
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-asst-text" title={readyRun.scenario.title}>
                      Scenario ready — {readyRun.scenario.title}
                    </span>
                    <button type="button" onClick={() => switchTo(readyRun.scenario, readyRun.runId, readyRun.demo)} className={button("primary", "sm")}>
                      Open
                    </button>
                  </span>
                )}
                {active === null ? null : (
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon name="flag" className="size-3.5 text-asst-accent" />
                    <span className="truncate text-asst-muted" title={active.title}>
                      Scenario: <span className="font-semibold text-asst-text">{active.title}</span>
                    </span>
                    <button type="button" onClick={restartScenario} disabled={settingUp !== null} className={button("secondary", "sm")}>
                      Restart scenario
                    </button>
                    {active.hasDemo ? (
                      <button type="button" onClick={reopenScript} className={button("secondary", "sm")}>
                        <Icon name="present" className="size-3.5" />
                        Open script
                      </button>
                    ) : null}
                  </span>
                )}
              </div>
            </div>
            {unavailable ? (
              <p role="status" className="flex shrink-0 items-center gap-2 border-b border-asst-warn/40 bg-asst-warn/10 px-3 py-1.5 text-[13px] text-asst-text">
                <Icon name="warning" className="size-4 text-asst-warn" />
                Feedback is unavailable on this page. You can still use the prototype; comments work again on pages that support them.
              </p>
            ) : null}
            <div className="relative min-h-0 flex-1 bg-white">
              <iframe
                key={frameKey}
                ref={frame}
                title={linkLabel}
                src={frameSrc}
                onLoad={onFrameLoad}
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
                className="absolute inset-0 h-full w-full border-0 bg-white"
              />
              {panelFor === null ? null : (
                <ScenarioPanel
                  key={panelFor.id}
                  scenario={panelFor}
                  state={scenarioRun.state}
                  demoRun={demoRunFor?.id === panelFor.id}
                  onStart={() => {
                    setDemoRunFor(null);
                    scenarioRun.start(panelFor);
                  }}
                  onDemo={() => startDemo(panelFor)}
                  onClose={closePanel}
                />
              )}
            </div>
          </div>
        </main>
        {showingScript && demo?.demo != null ? (
          <DemoRail
            key={demo.id}
            title={demo.title}
            demo={demo.demo}
            imageSrc={(name) => demoImageUrl(token, demo.id, name)}
            onView={setRailView}
            onClose={closeDemo}
          />
        ) : null}
        {panelOpen && !showingScript ? (
          <CommentsRail
            path={path}
            unavailable={unavailable}
            draftAnchor={draft?.anchor ?? null}
            draftBody={draftBody}
            onDraftBody={setDraftBody}
            onSave={() => void saveDraft()}
            onDiscard={() => setDraft(null)}
            saving={saving}
            people={people}
            visible={visible}
            openCount={openCount}
            showResolved={showResolved}
            onShowResolved={setShowResolved}
            canComment={canComment}
            focused={focused}
            missing={missing}
            actionsFor={threadActions}
            switcher={demo === null ? undefined : <RailSwitch view="comments" onView={setRailView} />}
          />
        ) : null}
      </div>
      {consentOpen ? (
        <ConsentDialog
          retentionDays={retentionDays}
          onAccept={() => void beginRecording()}
          onCancel={() => {
            setConsentOpen(false);
            recordButton.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

const DIALOG_BACKDROP = "fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-5";
const DIALOG = "flex w-full max-w-md flex-col gap-3 rounded-2xl border border-asst-strong bg-asst-raised p-6 font-plex text-asst-text shadow-2xl";

function ConsentDialog({ retentionDays, onAccept, onCancel }: { retentionDays: number; onAccept: () => void; onCancel: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    first.current?.focus();
  }, []);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const focusable = Array.from(dialog.current?.querySelectorAll<HTMLElement>("button") ?? []);
    const firstButton = focusable[0];
    const lastButton = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === firstButton) {
      event.preventDefault();
      lastButton?.focus();
    } else if (!event.shiftKey && document.activeElement === lastButton) {
      event.preventDefault();
      firstButton?.focus();
    }
  };

  return (
    <div className={DIALOG_BACKDROP}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="consent-title"
        aria-describedby="consent-body"
        onKeyDown={onKeyDown}
        className={DIALOG}
      >
        <h2 id="consent-title" className="text-lg font-semibold">
          Record your review?
        </h2>
        <div id="consent-body" className="flex flex-col gap-2 text-sm text-asst-body">
          <p>Recording captures your voice through your microphone and what happens on the prototype&apos;s pages: what you click, type and scroll.</p>
          <p>Password fields are never captured.</p>
          <p>Only this project&apos;s team can listen to it.</p>
          <p>
            It is kept for {retentionDays} {retentionDays === 1 ? "day" : "days"}, then deleted.
          </p>
          <p>You can stop at any time.</p>
        </div>
        <div className="mt-2 flex justify-end gap-2">
          <button ref={first} type="button" onClick={onCancel} className={button("secondary")}>
            Not now
          </button>
          <button type="button" onClick={onAccept} className={button("primary")}>
            Start recording
          </button>
        </div>
      </div>
    </div>
  );
}
