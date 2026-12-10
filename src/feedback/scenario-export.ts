import type { ScenarioGroupView } from "./scenario-store.ts";

/** Whether a scenario can name its link: the link is live and no other live link has its label. */
export function nameableLink(scenario: { linkId: string; linkLabel: string }, liveLinks: readonly { id: string; label: string }[]): boolean {
  return liveLinks.some((link) => link.id === scenario.linkId) && liveLinks.filter((link) => link.label === scenario.linkLabel).length === 1;
}

/**
 * A project's scenarios as the import takes them, so a file written out can be edited and put back unchanged in
 * everything it did not touch. Empty optional fields, the recipe of a story with no set-up yet and the demo of one with no script, are left out. A scenario names its link only when that link is
 * live and no other live link has its label: the import refuses a label no live link has, or more than one does, and
 * leaves it out to mean the first live link.
 */
export function scenarioImportJson(groups: readonly ScenarioGroupView[], liveLinks: readonly { id: string; label: string }[]) {
  return {
    groups: groups.map((group) => ({
      title: group.title,
      ...(group.jiraKey === null ? {} : { jiraKey: group.jiraKey }),
      scenarios: group.scenarios.map((scenario) => ({
        title: scenario.title,
        ...(scenario.jiraKey === null ? {} : { jiraKey: scenario.jiraKey }),
        ...(nameableLink(scenario, liveLinks) ? { linkLabel: scenario.linkLabel } : {}),
        story: scenario.story,
        ...(scenario.background === "" ? {} : { background: scenario.background }),
        ...(scenario.acceptanceCriteria.length === 0 ? {} : { acceptanceCriteria: scenario.acceptanceCriteria }),
        ...(scenario.recipe === null ? {} : { recipe: scenario.recipe }),
        ...(scenario.demo === null ? {} : { demo: scenario.demo })
      }))
    }))
  };
}

/** Where each scenario is, for choosing one to try: its id, its title, its group's and how it last fared. */
export function scenarioIndex(groups: readonly ScenarioGroupView[]) {
  return groups.flatMap((group) =>
    group.scenarios.map((scenario) => ({
      id: scenario.id,
      title: scenario.title,
      group_title: group.title,
      jira_key: scenario.jiraKey,
      has_set_up: scenario.recipe !== null,
      has_demo: scenario.demo !== null,
      last_run_status: scenario.lastRunStatus
    }))
  );
}
