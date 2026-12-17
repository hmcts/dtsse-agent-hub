import { HttpError, json } from "@/agent-api/http";
import { visualRegressionRunRoute } from "@/agent-api/route";
import { prisma } from "@/store/prisma";
import { requiredVisualRegressionBlobs, runPrefix } from "@/visual-regression/blob";
import { runBaseline } from "@/visual-regression/run-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Files the baseline's runner captured, listed a page at a time from after `cursor`. */
const PAGE = 500;

/** Read-only addresses for the captures of the baseline a check compares with, by their path under `capture/`. */
export const GET = visualRegressionRunRoute<{ runId: string }>(async ({ run, request }) => {
  const baseline = await runBaseline(prisma, run.id);
  if (baseline === null) {
    throw new HttpError(409, "this run compares with no baseline");
  }
  const blobs = requiredVisualRegressionBlobs();
  const prefix = `${runPrefix(baseline.verificationId, baseline.baselineRunId)}capture/`;
  const cursor = new URL(request.url).searchParams.get("cursor") ?? "";
  const names = (await blobs.listNames(prefix)).map((name) => name.slice(prefix.length)).filter((name) => name > cursor);
  const page = names.slice(0, PAGE);
  const files = await Promise.all(page.map(async (path) => ({ path, url: await blobs.readUrl(`${prefix}${path}`) })));
  return json({ files, next: names.length > PAGE ? (page.at(-1) ?? null) : null });
});
