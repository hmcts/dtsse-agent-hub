"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { type RecordingSession, startRecordingSession } from "./recording";
import { gzipJson, type Person, putBlob, type ReviewApi, ReviewRequestFailed, reviewApi, scenarioHandoffUrl, withRetries } from "./reviewClient";
import { ScenarioNav } from "./ScenarioNav";
import { ScenarioPanel } from "./ScenarioPanel";
import { Badge, button, Icon, Key, Spinner } from "./shellLook";
import { useScenarioRun } from "./useScenarioRun";

/**
 * The review page around a framed prototype: a bar with Add comment, Record and the reviewer's name, the scenarios down
 * the left, the frame inset in the middle under a strip naming its page and scenario, and the page's comment threads
 * down the right. Both sides collapse so the prototype can have the width. It never reloads, so the microphone runs on
 * across the frame's page loads.
 *
 * It talks to the widget in the frame only by `postMessage`, and takes a message only from the frame's own window at
 * the viewer's origin. It is the only thing that calls the hub's feedback routes; the widget calls nothing.
 */

export interface ReviewShellProps {
  token: string;
  /** The project the link is of, whose comments page Finish takes the team to. */
  projectId: string;
  /** The frame's first `src`: the viewer's `/_auth?ticket=…`, which lands on the page under the link's prefix. */
  frameSrc: string;
  projectName: string;
  linkLabel: string;
  viewerName: string;
  access: "team" | "reviewer";
  maskInputs: boolean;
  retentionDays: number;
  /** For tests, which replace the hub's routes. */
  api?: ReviewApi;
  /** For tests: where Finish sends the team; the browser's own navigation otherwise. */
  go?: (href: string) => void;
}

/** Where Finish takes the project's team: its comments, where everyone's are read and refined. */
export function commentsPath(projectId: string): string {
  return `/assistant/feedback/${projectId}?tab=comments`;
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
  const { token, projectId, projectName, linkLabel, viewerName, access, maskInputs, retentionDays } = props;
  const api = useMemo(() => props.api ?? reviewApi(token), [props.api, token]);
  // The first ticket until a scenario is set up: the page mints a fresh one each time it renders, as a refresh does,
  // and a new `src` would reload the prototype at the link's landing page, losing the reviewer's place and the page
  // being recorded. A scenario's hand-off is the one `src` that is meant to.
  const [frameSrc, setFrameSrc] = useState(props.frameSrc);
  const frameOrigin = useMemo(() => new URL(frameSrc).origin, [frameSrc]);
  const frame = useRef<HTMLIFrameElement>(null);
  const recordButton = useRef<HTMLButtonElement>(null);
  const helloSinceLoad = useRef(false);

  const [path, setPath] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [threads, setThreads] = useState<FeedbackThreadView[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [missing, setMissing] = useState<readonly string[]>([]);
  const [showResolved, setShowResolved] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [barHidden, setBarHidden] = useState(false);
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
  const [readyRun, setReadyRun] = useState<{ scenario: ReviewerScenario; runId: string } | null>(null);

  const recordingRef = useRef<Recording | null>(null);
  recordingRef.current = recording;
  const stopping = useRef(false);
  const pathRef = useRef<string | null>(null);
  pathRef.current = path;
  const activeRef = useRef<ReviewerScenario | null>(null);
  activeRef.current = active;
  const panelForRef = useRef<ReviewerScenario | null>(null);
  panelForRef.current = panelFor;

  const switchTo = (scenario: ReviewerScenario, runId: string) => {
    setActive(scenario);
    setPanelFor(null);
    setReadyRun(null);
    setPath(null);
    setFrameSrc(scenarioHandoffUrl(frameOrigin, token, runId));
    setAnnouncement(`Scenario ready: ${scenario.title}`);
  };

  const scenarioRun = useScenarioRun(api, (scenario, runId) => {
    if (panelForRef.current?.id === scenario.id) {
      switchTo(scenario, runId);
    } else {
      setReadyRun({ scenario, runId });
      setAnnouncement(`Scenario ready: ${scenario.title}`);
    }
  });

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

  /**
   * Ends the review: a comment still being written has to be saved or discarded first, a recording is stopped and
   * saved, and then the team goes to the project's comments while a reviewer, who cannot open them, is told theirs are
   * saved. Every comment was saved as it was made, so there is nothing else to send.
   */
  const finish = async () => {
    if (draft !== null && draftBody.trim() !== "") {
      setPanelOpen(true);
      setNotice("Save or discard the comment you are writing before you finish.");
      return;
    }
    setDraft(null);
    if (recordingRef.current !== null) {
      await stopRecording();
    }
    if (access === "team") {
      (props.go ?? ((href: string) => window.location.assign(href)))(commentsPath(projectId));
      return;
    }
    setFinished(true);
  };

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
          break;
        case "marker-clicked":
          setFocused(message.id);
          setPanelOpen(true);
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

  const accessWord = access === "team" ? "Team" : "Reviewer";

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
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-asst-bg font-plex text-asst-text">
      <p aria-live="polite" role="status" className="sr-only">
        {announcement}
      </p>
      {barHidden ? (
        <button
          type="button"
          onClick={() => setBarHidden(false)}
          className="fixed right-3 top-3 z-30 inline-flex items-center gap-2 rounded-full border border-asst-strong bg-asst-raised px-3.5 py-1.5 text-xs font-medium text-asst-text shadow-lg hover:bg-asst-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-asst-accent"
        >
          {recording === null ? null : <span aria-hidden="true" className="size-2 rounded-full bg-asst-error" />}
          Show feedback bar{recording === null ? "" : ` (recording ${clock(elapsed)})`}
        </button>
      ) : (
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-asst-line bg-asst-panel px-3 py-2">
          {/* Below each breakpoint the secondary labels become screen-reader text, keeping every name, and at the narrowest
              the controls wrap onto a second row rather than being cut off. */}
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
          <h1 className="flex min-w-24 flex-1 items-baseline gap-2 px-1 text-sm" title={`${projectName} – ${linkLabel}`}>
            <span className="min-w-0 shrink truncate font-semibold">{projectName}</span>
            <span aria-hidden="true" className="shrink-0 text-asst-faint">
              /
            </span>
            <span className="sr-only"> – </span>
            <span className="min-w-0 truncate text-asst-muted">{linkLabel}</span>
          </h1>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={togglePicking}
              disabled={!canComment && !picking}
              aria-keyshortcuts="Alt+C"
              aria-pressed={picking}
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
          <Divider />
          <button
            type="button"
            onClick={() => setPanelOpen((open) => !open)}
            aria-expanded={panelOpen}
            aria-controls="review-comments"
            className={button("quiet")}
          >
            <Icon name="railRight" />
            <span className="tabular-nums">{openCount}</span>{" "}
            <span className="sr-only xl:not-sr-only">{openCount === 1 ? "open comment" : "open comments"}</span>
          </button>
          <button type="button" onClick={() => void finish()} disabled={recordBusy || saving} className={button("secondary")}>
            Finish
          </button>
          <Divider />
          <details className="relative">
            <summary className={`${button("quiet")} list-none [&::-webkit-details-marker]:hidden`}>
              <Icon name="help" />
              <span className="sr-only xl:not-sr-only">Help</span>
            </summary>
            <div className="absolute right-0 top-[calc(100%+6px)] z-30 w-80 rounded-xl border border-asst-strong bg-asst-raised p-4 text-sm shadow-2xl">
              <p className="font-semibold">Keyboard shortcuts</p>
              <dl className="mt-2 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-2 text-[13px] text-asst-body">
                <dt>
                  <Key>Alt</Key>+<Key>C</Key>
                </dt>
                <dd>Add a comment, or cancel choosing</dd>
                <dt>
                  <Key>Tab</Key>
                </dt>
                <dd>While choosing, move to the next element</dd>
                <dt>
                  <Key>Enter</Key>
                </dt>
                <dd>While choosing, comment on the element</dd>
                <dt>
                  <Key>Esc</Key>
                </dt>
                <dd>Stop choosing</dd>
              </dl>
            </div>
          </details>
          <button type="button" onClick={() => setBarHidden(true)} title="Hide this bar to see the prototype alone" className={button("quiet")}>
            <Icon name="chevronUp" />
            <span className="sr-only xl:not-sr-only">Hide</span>
          </button>
          <Divider />
          <div className="flex shrink-0 items-center gap-2 pl-0.5" title={`Signed in as ${viewerName} (${accessWord})`}>
            <span aria-hidden="true" className="flex size-7 items-center justify-center rounded-full bg-asst-active text-[11px] font-semibold text-asst-body">
              {initials(viewerName)}
            </span>
            <span className="sr-only max-w-[160px] truncate text-xs text-asst-muted 2xl:not-sr-only">{viewerName}</span>
            <span className="sr-only lg:not-sr-only">
              <Badge status="neutral">{accessWord}</Badge>
            </span>
          </div>
        </header>
      )}
      {recording === null || barHidden ? null : (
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
                  <span
                    className={`min-w-0 truncate text-asst-faint ${unavailable ? "" : "font-plex-mono"}`}
                    title={unavailable ? undefined : (path ?? undefined)}
                  >
                    {unavailable ? "Page not available for feedback" : (path ?? "Loading…")}
                  </span>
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
                    <button type="button" onClick={() => switchTo(readyRun.scenario, readyRun.runId)} className={button("primary", "sm")}>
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
                  onStart={() => scenarioRun.start(panelFor)}
                  onClose={closePanel}
                />
              )}
            </div>
          </div>
        </main>
        {panelOpen ? (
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
          />
        ) : null}
      </div>
      {finished ? <FinishedDialog onBack={() => setFinished(false)} /> : null}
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

function Divider() {
  return <span aria-hidden="true" className="mx-1 hidden h-5 w-px shrink-0 bg-asst-line lg:block" />;
}

const DIALOG_BACKDROP = "fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-5";
const DIALOG = "flex w-full max-w-md flex-col gap-3 rounded-2xl border border-asst-strong bg-asst-raised p-6 font-plex text-asst-text shadow-2xl";

/** What a reviewer sees once they finish: that their comments are kept, and the way back if they have more to say. */
function FinishedDialog({ onBack }: { onBack: () => void }) {
  const back = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    back.current?.focus();
  }, []);

  return (
    <div className={DIALOG_BACKDROP}>
      <div role="dialog" aria-modal="true" aria-labelledby="finished-title" className={DIALOG}>
        <h2 id="finished-title" className="text-lg font-semibold">
          Thank you, your comments are saved
        </h2>
        <p className="text-sm text-asst-body">The project's team can read them now. You can close this tab.</p>
        <div className="mt-2 flex justify-end">
          <button ref={back} type="button" onClick={onBack} className={button("secondary")}>
            Back to the prototype
          </button>
        </div>
      </div>
    </div>
  );
}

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
