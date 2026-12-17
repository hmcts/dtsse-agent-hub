import { json, parse, readJson } from "@/agent-api/http";
import { visualRegressionRunRoute } from "@/agent-api/route";
import { requiredVisualRegressionBlobs, runBlobPath } from "@/visual-regression/blob";
import { runUploadsBody } from "@/visual-regression/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Write-only addresses for the files the runner is about to put in its run's folder, and nowhere else. */
export const POST = visualRegressionRunRoute<{ runId: string }>(async ({ run, request }) => {
  const { paths } = parse(runUploadsBody, await readJson(request));
  const blobs = requiredVisualRegressionBlobs();
  const urls: Record<string, string> = {};
  for (const relative of paths) {
    urls[relative] = await blobs.uploadUrl(runBlobPath(run.verificationId, run.id, relative));
  }
  return json({ urls });
});
