-- A check that ran to the end and found differences is "differs", so "failed" is left to a run that could not finish.
ALTER TABLE "visual_regression_run" DROP CONSTRAINT "visual_regression_run_status_check";
ALTER TABLE "visual_regression_run" ADD CONSTRAINT "visual_regression_run_status_check"
  CHECK ("status" IN ('queued', 'running', 'passed', 'differs', 'failed', 'cancelled', 'timed-out', 'interrupted'));
