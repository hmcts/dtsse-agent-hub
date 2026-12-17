import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { HttpError } from "@/agent-api/http";
import { THEME_COOKIE, themeOf } from "@/assistant/theme";
import { DemoScriptPage } from "@/components/feedback/DemoScript";
import { reviewerDemoScript } from "@/feedback/scenario-store";
import { feedbackEnabled } from "@/feedback/settings";
import { prisma } from "@/store/prisma";
import { requireViewer } from "@/viewer/current";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string; scenarioId: string }> };

/** The script when the viewer may read the scenario through the link, read once for the metadata and the page together. */
const readable = cache(async (token: string, scenarioId: string) => {
  if (!feedbackEnabled()) {
    notFound();
  }
  const viewer = await requireViewer();
  try {
    return await reviewerDemoScript(prisma, viewer.oid, token, scenarioId);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      notFound();
    }
    throw error;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token, scenarioId } = await params;
  const { title } = await readable(token, scenarioId);
  // One person's read of one link, which no search engine should keep.
  return { title: `Demo script: ${title}`, robots: { index: false, follow: false } };
}

/**
 * A scenario's demo script in a tab of its own, which Demo on the review page opens, so a presenter can share the
 * prototype's tab while the audience never sees the script. The same access as the review page and the script's
 * pictures: anyone signed in holding a live link, for a scenario of that link that has a demo; anything else is not found.
 */
export default async function DemoScriptRoute({ params }: Props) {
  const { token, scenarioId } = await params;
  const { title, demo } = await readable(token, scenarioId);
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <div className="asst-theme min-h-0 flex-1 overflow-y-auto bg-asst-bg font-plex text-asst-text" data-theme={theme}>
      <DemoScriptPage token={token} scenarioId={scenarioId} title={title} demo={demo} />
    </div>
  );
}
