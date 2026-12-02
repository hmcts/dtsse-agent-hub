import {
  addFeedbackEpic,
  addFeedbackLink,
  addFeedbackScenario,
  archiveFeedbackProject,
  clearFeedbackScenarioSecret,
  deleteFeedbackEpic,
  deleteFeedbackScenario,
  fetchFeedbackStory,
  generateFeedbackScenarios,
  importFeedbackEpicStories,
  importFeedbackScenarios,
  moveFeedbackEpic,
  moveFeedbackScenario,
  probeFeedbackLink,
  refineFeedback,
  renameFeedbackEpic,
  renameFeedbackLink,
  replyToFeedbackThread,
  revokeFeedbackLink,
  rotateFeedbackLink,
  setFeedbackMembers,
  setFeedbackScenarioSecret,
  setFeedbackSignInOrigins,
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
  renameLink: renameFeedbackLink,
  setMembers: setFeedbackMembers,
  updateSettings: updateFeedbackSettings,
  setSignInOrigins: setFeedbackSignInOrigins,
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
  generate: generateFeedbackScenarios,
  addEpic: addFeedbackEpic,
  importStories: importFeedbackEpicStories,
  renameEpic: renameFeedbackEpic,
  removeEpic: deleteFeedbackEpic,
  moveEpic: moveFeedbackEpic,
  fetchStory: fetchFeedbackStory,
  addScenario: addFeedbackScenario
};
