import type { Metadata } from "next";
import { AssistantFrame, loadFrame } from "@/app/assistant/frame";
import { FeedbackHeader } from "@/components/feedback/dev/ProjectList";
import { TOOL_TITLE, VISUAL_REGRESSION_PATH } from "@/components/visual-regression/look";
import { VerificationWizard } from "@/components/visual-regression/VerificationWizard";
import { requireViewer } from "@/viewer/current";
import { WIZARD_ACTIONS } from "../actions";
import { requireVisualRegression } from "../require-visual-regression";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "New verification" };

/** Starting a new visual regression verification. */
export default async function NewVerificationPage() {
  requireVisualRegression();
  const viewer = await requireViewer();
  const frame = await loadFrame(viewer);
  return (
    <AssistantFrame frame={frame}>
      <div className="mx-auto flex max-w-[960px] flex-col gap-6 px-5 pb-10 pt-5">
        <FeedbackHeader title="New verification" back={{ href: VISUAL_REGRESSION_PATH, label: TOOL_TITLE }} />
        <VerificationWizard actions={WIZARD_ACTIONS} viewerOid={viewer.oid} />
      </div>
    </AssistantFrame>
  );
}
