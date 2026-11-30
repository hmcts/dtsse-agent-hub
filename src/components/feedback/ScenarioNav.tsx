"use client";

import type { ReviewerScenario, ReviewerScenarioGroup } from "@/feedback/reviewer-run-store";

/**
 * The scenarios written for the link, down the review page's left side: each group a native disclosure, each story a
 * button that opens it in the panel over the frame. The scenario being worked through is marked with `aria-current`.
 */
export function ScenarioNav({
  groups,
  activeId,
  onChoose
}: {
  groups: readonly ReviewerScenarioGroup[];
  activeId: string | null;
  onChoose: (scenario: ReviewerScenario) => void;
}) {
  return (
    <nav
      id="review-scenarios"
      aria-label="Scenarios"
      className="flex w-[260px] shrink-0 flex-col gap-2 overflow-y-auto border-r border-asst-line bg-asst-panel p-3"
    >
      {groups.map((group) => (
        <details key={group.id} open className="rounded-lg border border-asst-line bg-asst-raised">
          <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">
            {group.title}
            {group.jiraKey === null ? null : <span className="ml-1.5 text-xs font-normal text-asst-muted">{group.jiraKey}</span>}
          </summary>
          {group.scenarios.length === 0 ? <p className="px-3 pb-2 text-xs text-asst-muted">No stories yet</p> : null}
          <ul className="flex flex-col gap-0.5 px-1.5 pb-1.5">
            {group.scenarios.map((scenario) => (
              <li key={scenario.id}>
                <button
                  type="button"
                  aria-current={scenario.id === activeId ? "true" : undefined}
                  onClick={() => onChoose(scenario)}
                  className={`w-full rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-asst-field ${scenario.id === activeId ? "bg-asst-active font-semibold" : ""}`}
                >
                  {scenario.title}
                  {scenario.jiraKey === null ? null : <span className="ml-1.5 text-xs text-asst-muted">{scenario.jiraKey}</span>}
                  {scenario.hasSetUp ? null : <span className="ml-1.5 text-xs text-asst-muted">(no set-up yet)</span>}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </nav>
  );
}
