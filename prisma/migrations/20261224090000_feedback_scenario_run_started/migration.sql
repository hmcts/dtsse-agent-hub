-- When a run began running, as opposed to when it was queued, so a run waiting on the runner is not judged by the time it has run.
ALTER TABLE "feedback_scenario_run" ADD COLUMN "running_at" TIMESTAMPTZ;
