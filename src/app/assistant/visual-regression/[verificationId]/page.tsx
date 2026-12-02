import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AssistantFrame, loadFrame } from "@/app/assistant/frame";
import { FeedbackHeader } from "@/components/feedback/dev/ProjectList";
import { TOOL_TITLE, VISUAL_REGRESSION_PATH, verificationTab } from "@/components/visual-regression/look";
import { VerificationPage } from "@/components/visual-regression/VerificationPage";
import { requireViewer } from "@/viewer/current";
import { visualRegressionVerification } from "@/web/visual-regression-data";
import { VERIFICATION_ACTIONS } from "../actions";
import { requireVisualRegression } from "../require-visual-regression";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: Readonly<{ params: Promise<{ verificationId: string }> }>): Promise<Metadata> {
  requireVisualRegression();
  const verification = await visualRegressionVerification(await requireViewer(), (await params).verificationId);
  return { title: verification?.name.trim() || "Verification" };
}

/** One verification, for its owner and team; `?tab=` picks the section. Anyone else's is not found. */
export default async function VisualRegressionVerificationPage({
  params,
  searchParams
}: Readonly<{ params: Promise<{ verificationId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }>) {
  requireVisualRegression();
  const viewer = await requireViewer();
  const [{ verificationId }, query] = await Promise.all([params, searchParams]);
  const [frame, verification] = await Promise.all([loadFrame(viewer), visualRegressionVerification(viewer, verificationId)]);
  if (verification === undefined) {
    notFound();
  }
  const tab = verificationTab(query.tab, verification.access === "owner");
  return (
    <AssistantFrame frame={frame} activeId={verification.id}>
      <div className="mx-auto flex max-w-[1280px] flex-col gap-5 px-5 pb-10 pt-5">
        <FeedbackHeader title={verification.name} back={{ href: VISUAL_REGRESSION_PATH, label: TOOL_TITLE }} />
        <VerificationPage verification={verification} tab={tab} actions={VERIFICATION_ACTIONS} />
      </div>
    </AssistantFrame>
  );
}
