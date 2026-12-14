import { actionsBody } from "@/actions/schema";
import { insertActions } from "@/actions/store";
import { json, parse, readJson } from "@/agent-api/http";
import { agentRoute } from "@/agent-api/route";
import { prisma } from "@/store/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = agentRoute(async ({ caller, request }) => {
  const body = parse(actionsBody, await readJson(request));
  return json({ accepted: await insertActions(prisma, { userOid: caller.oid, virtualAgentId: caller.virtualAgentId ?? null }, body.actions) });
});
