import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AssistantFrame, loadFrame } from "@/app/assistant/frame";
import { FeedbackHeader } from "@/components/feedback/dev/ProjectList";
import { verificationPath } from "@/components/visual-regression/look";
import { RunFixesSection } from "@/components/visual-regression/RunFixes";
import { RunPage } from "@/components/visual-regression/Runs";
import { requireViewer } from "@/viewer/current";
import { RUN_KIND_LABELS } from "@/visual-regression/run";
import { visualRegressionRun, visualRegressionRunFixes, visualRegressionVerification } from "@/web/visual-regression-data";
import { FIX_ACTIONS, VERIFICATION_ACTIONS } from "../../../actions";

export const dynamic = "force-dynamic";

type Params = Promise<{ verificationId: string; runId: string }>;

export async function generateMetadata({ params }: Readonly<{ params: Params }>): Promise<Metadata> {
  const { verificationId, runId } = await params;
  const run = await visualRegressionRun(await requireViewer(), verificationId, runId);
  return { title: run === undefined ? "Run" : `${RUN_KIND_LABELS[run.kind]} run` };
}

/**
 * One run of a verification, for its owner and team; anyone else's is not found. It refreshes as the run reports. A check
 * that ran to the end offers draft pull requests fixing what it found, read from GitHub on every load.
 */
export default async function VisualRegressionRunPage({ params }: Readonly<{ params: Params }>) {
  const viewer = await requireViewer();
  const { verificationId, runId } = await params;
  const [frame, verification, run, fixes] = await Promise.all([
    loadFrame(viewer),
    visualRegressionVerification(viewer, verificationId),
    visualRegressionRun(viewer, verificationId, runId),
    visualRegressionRunFixes(viewer, verificationId, runId)
  ]);
  if (verification === undefined || run === undefined) {
    notFound();
  }
  return (
    <AssistantFrame frame={frame} activeId={verification.id}>
      <div className="mx-auto flex max-w-[1280px] flex-col gap-5 px-5 pb-10 pt-5">
        <FeedbackHeader title={`${RUN_KIND_LABELS[run.kind]} run`} back={{ href: `${verificationPath(verification.id)}?tab=runs`, label: verification.name }} />
        <RunPage verificationId={verification.id} run={run} actions={VERIFICATION_ACTIONS} />
        {fixes === null ? null : <RunFixesSection verificationId={verification.id} runId={run.id} fixes={fixes} actions={FIX_ACTIONS} />}
      </div>
    </AssistantFrame>
  );
}
