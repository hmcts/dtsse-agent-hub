"use client";

import type { ReviewerScenario, ReviewerScenarioGroup } from "@/feedback/reviewer-run-store";
import { Icon, Spinner } from "./shellLook";

/**
 * The scenarios written for the link, down the review page's left side: each group a native disclosure, each story a
 * button that opens it in the panel over the frame. The scenario being worked through is marked with `aria-current`,
 * and the one being set up, or set up and waiting to be opened, says so.
 */
export function ScenarioNav({
  groups,
  activeId,
  onChoose,
  settingUpId = null,
  readyId = null
}: {
  groups: readonly ReviewerScenarioGroup[];
  activeId: string | null;
  onChoose: (scenario: ReviewerScenario) => void;
  settingUpId?: string | null;
  readyId?: string | null;
}) {
  return (
    <nav id="review-scenarios" aria-label="Scenarios" className="flex w-[272px] shrink-0 flex-col overflow-y-auto border-r border-asst-line bg-asst-panel">
      <h2 className="px-4 pb-2 pt-3 text-xs font-semibold uppercase tracking-wide text-asst-muted">Scenarios</h2>
      <div className="flex flex-col gap-1 px-2 pb-3">
        {groups.map((group) => (
          <details key={group.id} open className="group">
            <summary className="flex cursor-pointer list-none items-start gap-1.5 rounded-lg px-2 py-2 hover:bg-asst-hover focus-visible:outline-2 focus-visible:outline-asst-accent [&::-webkit-details-marker]:hidden">
              <Icon name="chevron" className="mt-0.5 size-3.5 text-asst-muted transition-transform group-open:rotate-90 motion-reduce:transition-none" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] font-semibold leading-5 text-asst-text">{group.title}</span>
                {group.jiraKey === null ? null : <span className="font-plex-mono text-[11px] leading-4 text-asst-faint">{group.jiraKey}</span>}
              </span>
              <span className="mt-0.5 rounded-full bg-asst-field px-1.5 text-[11px] font-medium leading-4 text-asst-muted">
                {group.scenarios.length}
                <span className="sr-only">{group.scenarios.length === 1 ? " story" : " stories"}</span>
              </span>
            </summary>
            {group.scenarios.length === 0 ? <p className="pb-2 pl-7 pr-2 text-xs text-asst-faint">No stories yet</p> : null}
            <ul className="ml-[15px] flex flex-col gap-px border-l border-asst-line pb-1 pl-1.5 empty:hidden">
              {group.scenarios.map((scenario) => {
                const current = scenario.id === activeId;
                return (
                  <li key={scenario.id}>
                    <button
                      type="button"
                      aria-current={current ? "true" : undefined}
                      onClick={() => onChoose(scenario)}
                      className={`relative flex w-full flex-col rounded-md px-2.5 py-1.5 text-left text-[13px] leading-5 hover:bg-asst-hover focus-visible:outline-2 focus-visible:outline-asst-accent ${
                        current
                          ? "bg-asst-active font-medium text-asst-text before:absolute before:-left-[7px] before:top-1 before:bottom-1 before:w-0.5 before:rounded-full before:bg-asst-accent"
                          : "text-asst-body"
                      }`}
                    >
                      <span>{scenario.title}</span>
                      <StoryMeta scenario={scenario} settingUp={scenario.id === settingUpId} ready={scenario.id === readyId} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
        ))}
      </div>
    </nav>
  );
}

function StoryMeta({ scenario, settingUp, ready }: Readonly<{ scenario: ReviewerScenario; settingUp: boolean; ready: boolean }>) {
  if (scenario.jiraKey === null && scenario.hasSetUp && !settingUp && !ready) {
    return null;
  }
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-[11px] font-normal leading-4 text-asst-faint">
      {scenario.jiraKey === null ? null : <span className="font-plex-mono">{scenario.jiraKey}</span>}
      {scenario.hasSetUp ? null : <span>No set-up yet</span>}
      {settingUp ? (
        <span className="inline-flex items-center gap-1 text-asst-muted">
          <Spinner className="size-2.5 border-[1.5px]" />
          Setting up
        </span>
      ) : null}
      {ready ? <span className="text-asst-ok">Ready</span> : null}
    </span>
  );
}
