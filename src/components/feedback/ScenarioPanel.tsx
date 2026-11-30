"use client";

import { useEffect, useRef } from "react";
import { AssistantMarkdown } from "@/components/assistant/AssistantMarkdown";
import type { ReviewerScenario } from "@/feedback/reviewer-run-store";
import type { ScenarioRunState } from "./useScenarioRun";

function startLabel(phase: ScenarioRunState["phase"]): string {
  if (phase === "failed") {
    return "Try again";
  }
  return phase === "running" ? "Setting up…" : "Start";
}

/** The story, background and acceptance criteria a reviewer reads before starting. */
function ScenarioText({ scenario }: Readonly<{ scenario: ReviewerScenario }>) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">Story</h3>
        <AssistantMarkdown source={scenario.story} />
      </div>
      {scenario.background.trim() === "" ? null : (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">Background</h3>
          <AssistantMarkdown source={scenario.background} />
        </div>
      )}
      {scenario.acceptanceCriteria.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Acceptance criteria</h3>
          <ol className="flex flex-col gap-3">
            {scenario.acceptanceCriteria.map((criterion, index) => (
              <li key={`${index}-${criterion.title}`} className="flex flex-col gap-1">
                <h4 className="text-[13px] font-semibold">{criterion.title}</h4>
                <pre className="overflow-x-auto whitespace-pre rounded-lg bg-asst-rail px-3 py-2 font-plex-mono text-[13px] leading-5">{criterion.gherkin}</pre>
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

/**
 * A scenario over the frame: its story, background and acceptance criteria, and the Start button that sets it up on
 * the prototype. While it is being set up the steps are listed as they begin, in a live region; one that fails shows
 * why and offers Try again. Focus moves to its heading on opening, and back to where it came from on closing.
 */
export function ScenarioPanel({
  scenario,
  state,
  onStart,
  onClose
}: {
  scenario: ReviewerScenario;
  state: ScenarioRunState;
  onStart: () => void;
  onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const opener = document.activeElement;
    heading.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  const here = state.phase !== "idle" && state.scenario.id === scenario.id ? state : { phase: "idle" as const };
  const running = here.phase === "running";
  const elsewhere = state.phase === "running" && !running ? state.scenario : null;

  return (
    <section
      aria-labelledby="scenario-title"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
      className="absolute inset-0 z-10 flex flex-col gap-4 overflow-y-auto bg-asst-bg p-5"
    >
      <div className="flex items-start gap-3">
        <h2 id="scenario-title" ref={heading} tabIndex={-1} className="min-w-0 flex-1 text-lg font-semibold outline-none">
          {scenario.title}
          {scenario.jiraKey === null ? null : <span className="ml-2 text-sm font-normal text-asst-muted">{scenario.jiraKey}</span>}
        </h2>
        <button type="button" onClick={onClose} className="rounded-lg border border-asst-strong px-3 py-1 text-sm hover:bg-asst-field">
          Close
        </button>
      </div>
      <ScenarioText scenario={scenario} />
      <div className="flex flex-col gap-2">
        {here.phase === "failed" ? (
          <p role="alert" className="text-[13px] text-asst-error">
            {here.error}
          </p>
        ) : null}
        <div aria-live="polite" className="flex flex-col gap-1">
          {elsewhere === null ? null : (
            <p className="text-[13px] text-asst-muted">Setting up “{elsewhere.title}”. Wait for it to finish before starting another.</p>
          )}
          {here.phase === "running" ? (
            <>
              <p className="text-[13px] text-asst-muted">
                Setting up the prototype{here.stepCount > 0 ? ` (${here.steps.length} of ${here.stepCount} steps)` : ""}…
              </p>
              <ol className="list-decimal pl-6 text-[13px]">
                {here.steps.map((label, index) => (
                  <li key={`${index}-${label}`}>{label}</li>
                ))}
              </ol>
            </>
          ) : null}
        </div>
        {scenario.hasSetUp ? null : (
          <p id="scenario-no-set-up" className="text-[13px] text-asst-muted">
            This story has no set-up yet
          </p>
        )}
        <div>
          <button
            type="button"
            onClick={onStart}
            aria-describedby={scenario.hasSetUp ? undefined : "scenario-no-set-up"}
            disabled={state.phase === "running" || !scenario.hasSetUp}
            className="rounded-lg bg-asst-accent px-4 py-1.5 text-sm font-semibold text-asst-ink hover:bg-asst-accent-hover disabled:cursor-not-allowed disabled:bg-asst-field disabled:text-asst-faint"
          >
            {startLabel(here.phase)}
          </button>
        </div>
      </div>
    </section>
  );
}
