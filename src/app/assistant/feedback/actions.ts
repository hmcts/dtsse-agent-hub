import {
  addFeedbackLink,
  archiveFeedbackProject,
  clearFeedbackScenarioSecret,
  deleteFeedbackScenario,
  generateFeedbackScenarios,
  importFeedbackScenarios,
  moveFeedbackScenario,
  probeFeedbackLink,
  refineFeedback,
  replyToFeedbackThread,
  revokeFeedbackLink,
  rotateFeedbackLink,
  setFeedbackMembers,
  setFeedbackScenarioSecret,
  setFeedbackTheme,
  setFeedbackThreadStatus,
  testFeedbackScenario,
  updateFeedbackScenario,
  updateFeedbackSettings
} from "@/app/_actions/feedback";
import type { ProjectActions } from "@/components/feedback/dev/ProjectPage";
import type { ScenarioActions } from "@/components/feedback/dev/ScenariosView";

/** The server actions a project's pages hand their components. */
export const PROJECT_ACTIONS: ProjectActions = {
  addLink: addFeedbackLink,
  revokeLink: revokeFeedbackLink,
  rotateLink: rotateFeedbackLink,
  setMembers: setFeedbackMembers,
  updateSettings: updateFeedbackSettings,
  archive: archiveFeedbackProject,
  reply: replyToFeedbackThread,
  setStatus: setFeedbackThreadStatus,
  probe: probeFeedbackLink,
  setTheme: setFeedbackTheme,
  refine: refineFeedback
};

/** The server actions the scenarios page hands its component. */
export const SCENARIO_ACTIONS: ScenarioActions = {
  import: importFeedbackScenarios,
  update: updateFeedbackScenario,
  remove: deleteFeedbackScenario,
  move: moveFeedbackScenario,
  test: testFeedbackScenario,
  setSecret: setFeedbackScenarioSecret,
  clearSecret: clearFeedbackScenarioSecret,
  generate: generateFeedbackScenarios
};
