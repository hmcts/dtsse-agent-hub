import {
  archiveVisualRegressionVerification,
  cancelVisualRegressionRun,
  createVisualRegressionVerification,
  requestVisualRegressionFix,
  setVisualRegressionMembers,
  startVisualRegressionRun,
  updateVisualRegressionSettings
} from "@/app/_actions/visual-regression";
import type { FixActions } from "@/components/visual-regression/RunFixes";
import type { VerificationActions } from "@/components/visual-regression/VerificationPage";
import type { VerificationWizardActions } from "@/components/visual-regression/VerificationWizard";

/** The server actions the wizard hands its component. */
export const WIZARD_ACTIONS: VerificationWizardActions = { create: createVisualRegressionVerification };

/** The server actions a verification's page hands its component. */
export const VERIFICATION_ACTIONS: VerificationActions = {
  setMembers: setVisualRegressionMembers,
  updateSettings: updateVisualRegressionSettings,
  archive: archiveVisualRegressionVerification,
  startRun: startVisualRegressionRun,
  cancelRun: cancelVisualRegressionRun
};

/** The server action a check's draft pull requests hand their component. */
export const FIX_ACTIONS: FixActions = { requestFix: requestVisualRegressionFix };
