import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHubClient } from "./hub.ts";
import { runVerification } from "./run.ts";

/**
 * The Job's process: one run, named by the orchestrator in `RUN_ID`, reported to the hub at `HUB_URL` with
 * `RUN_TOKEN`, and stopped by `RUN_DEADLINE`, the time the Job's own deadline stops the pod. SIGTERM stops the run at
 * once and still removes what it seeded: as timed out past its deadline, as cancelled when the hub has said so, since deleting a
 * cancelled run's Job sends one, and as interrupted when anything else sent it, such as a node drain.
 * `SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS=true` lets its sign-ins and downloads reach services on private addresses, as
 * HMCTS test environments are from inside the cluster; they still reach only the service and its sign-in origins.
 */

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

const hub = createHubClient({ hubUrl: required("HUB_URL"), runId: required("RUN_ID"), token: required("RUN_TOKEN") });
const stop = new AbortController();
process.once("SIGTERM", () => stop.abort());
process.once("SIGINT", () => stop.abort());

const workDir = await mkdtemp(path.join(process.env.WORK_DIR ?? tmpdir(), "run-"));
try {
  const jobDeadline = Date.parse(process.env.RUN_DEADLINE ?? "");
  const outcome = await runVerification({
    hub,
    workDir,
    signal: stop.signal,
    addresses: { env: process.env },
    ...(Number.isNaN(jobDeadline) ? {} : { jobDeadline })
  });
  await hub.end(outcome);
  console.info(`the run ended ${outcome.status}`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  // The message can carry the hub's answer, so it is kept to one line: a line break in it cannot forge a log line.
  console.error(`the run could not go on: ${message.replaceAll(/[\r\n]+/g, " ")}`);
  await hub.end({ status: "failed", error: message.slice(0, 2_000) }).catch(() => undefined);
  process.exitCode = 1;
}
