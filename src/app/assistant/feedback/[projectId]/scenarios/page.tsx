import { notFound } from "next/navigation";
import { AssistantFrame, loadFrame } from "@/app/assistant/frame";
import { FeedbackHeader } from "@/components/feedback/dev/ProjectList";
import { ScenariosView } from "@/components/feedback/dev/ScenariosView";
import { requireViewer } from "@/viewer/current";
import { feedbackScenariosPage } from "@/web/feedback-data";
import { SCENARIO_ACTIONS } from "../../actions";
import { requireFeedback } from "../../require-feedback";

export const dynamic = "force-dynamic";

/** A project's scenarios, for its team to import, read and edit. Anyone else's project is not found. */
export default async function FeedbackScenariosPage({ params }: Readonly<{ params: Promise<{ projectId: string }> }>) {
  requireFeedback();
  const viewer = await requireViewer();
  const { projectId } = await params;
  const [frame, data] = await Promise.all([loadFrame(viewer), feedbackScenariosPage(viewer, projectId)]);
  if (data === undefined) {
    notFound();
  }
  return (
    <AssistantFrame frame={frame} activeId={data.project.id}>
      <div className="mx-auto flex max-w-[1100px] flex-col gap-5 px-5 pb-10 pt-5">
        <FeedbackHeader title="Scenarios" back={{ href: `/assistant/feedback/${data.project.id}`, label: data.project.name }} />
        <ScenariosView data={data} actions={SCENARIO_ACTIONS} />
      </div>
    </AssistantFrame>
  );
}
