import { json, parse, readJson } from "@/agent-api/http";
import { orchestratorRoute } from "@/agent-api/route";
import { prisma } from "@/store/prisma";
import { claimBody } from "@/virtual-agents/schemas";
import { RUN_LIMIT_SECONDS } from "@/visual-regression/limits";
import { claimRunsForOrchestrator } from "@/visual-regression/run-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Each claimed run's token is in this answer and nowhere else; the hub keeps only its hash. */
export const POST = orchestratorRoute(async ({ request }) => {
  const { cluster } = parse(claimBody, await readJson(request));
  const claim = await claimRunsForOrchestrator(prisma, cluster);
  if (!claim.active) {
    return json({ active: false, runs: [], running: [], lease: { cluster: claim.lease.cluster, renewed_at: claim.lease.renewedAt.toISOString() } });
  }
  return json({
    active: true,
    runs: claim.runs.map((run) => ({ id: run.id, kind: run.kind, token: run.token, limit_seconds: RUN_LIMIT_SECONDS })),
    running: claim.running.map((run) => ({
      id: run.id,
      job_name: run.jobName,
      started_at: run.startedAt.toISOString(),
      cancel_requested_at: run.cancelRequestedAt?.toISOString() ?? null
    }))
  });
});
