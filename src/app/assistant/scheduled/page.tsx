import type { Metadata } from "next";
import Link from "next/link";
import { deleteScheduled, pauseScheduled, runScheduledNow, saveScheduledPrompt } from "@/app/_actions/scheduled";
import { type ScheduledActions, ScheduledPrompts } from "@/components/assistant/ScheduledPrompts";
import { requireViewer } from "@/viewer/current";
import { scheduledPage } from "@/web/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Scheduled" };

const ACTIONS: ScheduledActions = { save: saveScheduledPrompt, pause: pauseScheduled, remove: deleteScheduled, runNow: runScheduledNow };

/** The Scheduled page: prompts a person's assistant is sent on a schedule, each run in a chat of its own. */
export default async function ScheduledPage() {
  const viewer = await requireViewer();
  const now = new Date();
  const view = await scheduledPage(viewer, now);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[960px] flex-col gap-6 px-5 pb-10 pt-7">
        <div className="flex flex-col gap-2">
          <h1 className="text-[22px] font-semibold tracking-tight">Scheduled</h1>
          <p className="text-pretty text-[13px] text-asst-body">
            Set a prompt for your assistant to run on weekdays at a time you choose, such as a daily digest or a review of what moved on GitHub. Each run starts
            a chat of its own in your sidebar. Your assistant uses your own sign-ins, and only reads and reports: nobody is there to answer its questions.
          </p>
          <p className="text-pretty text-[13px] text-asst-muted">
            Runs start your assistant if it is stopped. They pause if you have not used CFT Workspace for 14 days, and start again once you do.
          </p>
        </div>
        <ScheduledPrompts view={view} now={now.toISOString()} actions={ACTIONS} />
        <p className="text-[13px]">
          <Link href="/assistant" className="text-asst-accent underline hover:text-asst-accent-hover">
            Back to CFT Workspace
          </Link>
        </p>
      </div>
    </div>
  );
}
