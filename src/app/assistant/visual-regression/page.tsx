import type { Metadata } from "next";
import { AssistantFrame, loadFrame } from "@/app/assistant/frame";
import { TOOL_TITLE } from "@/components/visual-regression/look";
import { VerificationList } from "@/components/visual-regression/VerificationList";
import { requireViewer } from "@/viewer/current";
import { visualRegressionVerifications } from "@/web/visual-regression-data";
import { requireVisualRegression } from "./require-visual-regression";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: TOOL_TITLE };

/** The tool's landing page: the viewer's verifications, the archived ones too with `?archived=1`. */
export default async function VisualRegressionPage({ searchParams }: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) {
  requireVisualRegression();
  const viewer = await requireViewer();
  const archived = (await searchParams).archived === "1";
  const [frame, verifications] = await Promise.all([loadFrame(viewer), visualRegressionVerifications(viewer, archived)]);
  return (
    <AssistantFrame frame={frame}>
      <VerificationList verifications={verifications} archived={archived} />
    </AssistantFrame>
  );
}
