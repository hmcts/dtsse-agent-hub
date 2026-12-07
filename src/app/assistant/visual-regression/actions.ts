import {
  archiveVisualRegressionVerification,
  cancelVisualRegressionRun,
  clearVisualRegressionSecret,
  createVisualRegressionVerification,
  discardVisualRegressionSetupDraft,
  draftVisualRegressionSetup,
  saveVisualRegressionSetup,
  setVisualRegressionMembers,
  setVisualRegressionSecret,
  setVisualRegressionVaultSecret,
  startVisualRegressionRun,
  updateVisualRegressionSettings
} from "@/app/_actions/visual-regression";
import type { VerificationActions } from "@/components/visual-regression/VerificationPage";
import type { VerificationWizardActions } from "@/components/visual-regression/VerificationWizard";

/** The server actions the wizard hands its component. */
export const WIZARD_ACTIONS: VerificationWizardActions = { create: createVisualRegressionVerification };

/** The server actions a verification's page hands its component. */
export const VERIFICATION_ACTIONS: VerificationActions = {
  setMembers: setVisualRegressionMembers,
  updateSettings: updateVisualRegressionSettings,
  archive: archiveVisualRegressionVerification,
  saveSetup: saveVisualRegressionSetup,
  draftSetup: draftVisualRegressionSetup,
  discardDraft: discardVisualRegressionSetupDraft,
  setSecret: setVisualRegressionSecret,
  setVaultSecret: setVisualRegressionVaultSecret,
  clearSecret: clearVisualRegressionSecret,
  startRun: startVisualRegressionRun,
  cancelRun: cancelVisualRegressionRun
};
