import type { ScenarioGroupView } from "./scenario-store.ts";

/**
 * A project's scenarios as the import takes them, so a file written out can be edited and put back unchanged in
 * everything it did not touch. Empty optional fields are left out, and every scenario names its link.
 */
export function scenarioImportJson(groups: readonly ScenarioGroupView[]) {
  return {
    groups: groups.map((group) => ({
      title: group.title,
      ...(group.jiraKey === null ? {} : { jiraKey: group.jiraKey }),
      scenarios: group.scenarios.map((scenario) => ({
        title: scenario.title,
        ...(scenario.jiraKey === null ? {} : { jiraKey: scenario.jiraKey }),
        linkLabel: scenario.linkLabel,
        story: scenario.story,
        ...(scenario.background === "" ? {} : { background: scenario.background }),
        ...(scenario.acceptanceCriteria.length === 0 ? {} : { acceptanceCriteria: scenario.acceptanceCriteria }),
        recipe: scenario.recipe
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
      last_run_status: scenario.lastRunStatus
    }))
  );
}
