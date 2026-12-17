"use client";

import { useEffect, useRef } from "react";
import { jiraIssueUrl } from "@/assistant/jira";
import { AssistantMarkdown } from "@/components/assistant/AssistantMarkdown";
import type { ReviewerScenario } from "@/feedback/reviewer-run-store";
import { button, Icon, Spinner } from "./shellLook";
import type { ScenarioRunState } from "./useScenarioRun";

/** The label of the button that began the run in `phase`, which is `idle` for the other one; `label` is its own. */
function runLabel(phase: ScenarioRunState["phase"], label: string): string {
  if (phase === "failed") {
    return "Try again";
  }
  return phase === "running" ? "Setting up…" : label;
}

const SECTION_HEADING = "text-xs font-semibold uppercase tracking-wide text-asst-muted";

/** The story, background and acceptance criteria a reviewer reads before starting. */
function ScenarioText({ scenario }: Readonly<{ scenario: ReviewerScenario }>) {
  return (
    <>
      <div className="flex flex-col gap-2">
        <h3 className={SECTION_HEADING}>Story</h3>
        <div className="text-[15px] leading-relaxed">
          <AssistantMarkdown source={scenario.story} />
        </div>
      </div>
      {scenario.background.trim() === "" ? null : (
        <div className="flex flex-col gap-2">
          <h3 className={SECTION_HEADING}>Background</h3>
          <AssistantMarkdown source={scenario.background} />
        </div>
      )}
      {scenario.acceptanceCriteria.length === 0 ? null : (
        <div className="flex flex-col gap-3">
          <h3 className={SECTION_HEADING}>Acceptance criteria</h3>
          <ol className="flex flex-col gap-4">
            {scenario.acceptanceCriteria.map((criterion, index) => (
              <li key={`${index}-${criterion.title}`} className="flex flex-col gap-1.5">
                <h4 className="text-sm font-semibold text-asst-text">{criterion.title}</h4>
                <pre className="overflow-x-auto whitespace-pre rounded-lg border border-asst-line bg-asst-rail px-4 py-3 font-plex-mono text-[13px] leading-6 text-asst-body">
                  {criterion.gherkin}
                </pre>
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
 * the prototype. A scenario with a demo script has a Demo button beside it, which opens the script in a tab of its own
 * and sets the scenario up the same way. While it is being set up the steps are listed as they begin, in a live
 * region; one that fails shows why and offers Try again on the button that began it. Focus moves to its heading on
 * opening, and back to where it came from on closing.
 */
export function ScenarioPanel({
  scenario,
  state,
  demoRun = false,
  onStart,
  onDemo,
  onClose
}: {
  scenario: ReviewerScenario;
  state: ScenarioRunState;
  /** Whether the run `state` follows was begun by Demo rather than Start. */
  demoRun?: boolean;
  onStart: () => void;
  onDemo?: () => void;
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
  const offerDemo = scenario.hasDemo && onDemo !== undefined;

  return (
    <section
      aria-labelledby="scenario-title"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
      className="absolute inset-0 z-10 overflow-y-auto bg-asst-bg"
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 pb-10 pt-6">
        <div className="flex items-center gap-3">
          <p className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-asst-muted">
            <Icon name="flag" className="size-3.5" />
            Scenario
            {scenario.jiraKey === null ? null : (
              <a
                href={jiraIssueUrl(scenario.jiraKey)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded font-plex-mono text-asst-accent underline-offset-2 hover:text-asst-accent-hover hover:underline focus-visible:outline-2 focus-visible:outline-asst-accent"
              >
                {scenario.jiraKey}
                <Icon name="external" className="size-3" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
          </p>
          <button type="button" onClick={onClose} className={button("secondary")}>
            Close
          </button>
        </div>
        <h2 id="scenario-title" ref={heading} tabIndex={-1} className="-mt-3 text-2xl font-semibold leading-tight text-asst-text outline-none">
          {scenario.title}
        </h2>
        <div className="flex flex-col rounded-xl border border-asst-line bg-asst-panel p-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button
              type="button"
              onClick={onStart}
              aria-describedby={scenario.hasSetUp ? undefined : "scenario-no-set-up"}
              disabled={state.phase === "running" || !scenario.hasSetUp}
              className={button("primary", "lg")}
            >
              {running && !demoRun ? <Spinner /> : null}
              {runLabel(demoRun ? "idle" : here.phase, "Start")}
            </button>
            {offerDemo ? (
              <button
                type="button"
                onClick={onDemo}
                aria-describedby={scenario.hasSetUp ? "scenario-demo-hint" : "scenario-no-set-up"}
                disabled={state.phase === "running" || !scenario.hasSetUp}
                className={button("secondary", "lg")}
              >
                {running && demoRun ? <Spinner /> : <Icon name="present" className="size-3.5" />}
                {runLabel(demoRun ? here.phase : "idle", "Demo")}
              </button>
            ) : null}
            {scenario.hasSetUp ? (
              <p className="min-w-0 flex-1 text-[13px] text-asst-muted">
                Sets the prototype up at the start of this story, then opens it here.
                {offerDemo ? (
                  <span id="scenario-demo-hint"> Demo also opens the presenter’s script in a tab of its own, so you can share just this one.</span>
                ) : null}
              </p>
            ) : (
              <p id="scenario-no-set-up" className="min-w-0 flex-1 text-[13px] text-asst-muted">
                This story has no set-up yet
              </p>
            )}
          </div>
          {here.phase === "failed" ? (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-asst-error/50 bg-asst-error/10 px-3 py-2 text-[13px] text-asst-text">
              <Icon name="warning" className="mt-0.5 size-4 text-asst-error" />
              <p role="alert">{here.error}</p>
            </div>
          ) : null}
          {/* Always rendered, and taking space only once it has something to say, so it is in the tree before its first announcement. */}
          <div aria-live="polite" className="flex flex-col gap-2 not-empty:mt-3">
            {elsewhere === null ? null : (
              <p className="text-[13px] text-asst-muted">Setting up “{elsewhere.title}”. Wait for it to finish before starting another.</p>
            )}
            {here.phase === "running" ? (
              <>
                <p className="text-[13px] font-medium text-asst-text">
                  Setting up the prototype{here.stepCount > 0 ? ` (${here.steps.length} of ${here.stepCount} steps)` : ""}…
                </p>
                <ol className="flex flex-col gap-1.5 text-[13px]">
                  {here.steps.map((label, index) => {
                    const current = index === here.steps.length - 1;
                    return (
                      <li key={`${index}-${label}`} className={`flex items-center gap-2 ${current ? "text-asst-text" : "text-asst-muted"}`}>
                        {current ? <Spinner className="text-asst-accent" /> : <Icon name="check" className="size-3.5 text-asst-ok" />}
                        {label}
                      </li>
                    );
                  })}
                </ol>
              </>
            ) : null}
          </div>
        </div>
        <ScenarioText scenario={scenario} />
      </div>
    </section>
  );
}
