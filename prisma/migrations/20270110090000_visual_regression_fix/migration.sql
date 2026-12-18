-- A draft pull request a team member asked cath-service's ui-baseline-fix workflow for, for one list type, page or the
-- shared findings of a check. One row per run and target: asking again once the last attempt failed or found nothing to
-- fix replaces it. What the workflow did is read back from GitHub, and kept here once it is settled.
CREATE TABLE "visual_regression_fix" (
  "run_id"          UUID           NOT NULL REFERENCES "visual_regression_run" ("id") ON DELETE CASCADE,
  "target"          TEXT           NOT NULL,
  -- The findings ticked, by id; empty when every one of the target's was.
  "finding_ids"     TEXT[]         NOT NULL DEFAULT '{}',
  "requested_by_oid" TEXT          NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "base_branch"     TEXT           NOT NULL,
  -- requested, running, pr, open, no-fix or failed (src/visual-regression/fix.ts).
  "state"           TEXT           NOT NULL DEFAULT 'requested',
  "workflow_run_id" BIGINT,
  "workflow_url"    TEXT,
  "pr_number"       INTEGER,
  "pr_url"          TEXT,
  "requested_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  PRIMARY KEY ("run_id", "target")
);

CREATE INDEX "visual_regression_fix_requested_by_idx" ON "visual_regression_fix" ("requested_by_oid");
