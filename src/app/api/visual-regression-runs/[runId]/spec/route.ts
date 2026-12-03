import { json } from "@/agent-api/http";
import { visualRegressionRunRoute } from "@/agent-api/route";
import { requiredSessionSecret } from "@/feedback/scenario-run-store";
import { prisma } from "@/store/prisma";
import { runSpec } from "@/visual-regression/run-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the run's runner plays and captures, secrets included, which is why only its own token may read it. */
export const GET = visualRegressionRunRoute<{ runId: string }>(async ({ run }) => json(await runSpec(prisma, run.id, requiredSessionSecret())));
