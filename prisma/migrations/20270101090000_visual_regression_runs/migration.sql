-- What a verification compares and its runs. The set-up is saved as numbered versions, so a run records the one it
-- used and saving another never changes what an earlier run did. See src/visual-regression/setup.ts and run.ts.
CREATE TABLE "visual_regression_setup" (
  "verification_id" UUID        NOT NULL REFERENCES "visual_regression_verification" ("id") ON DELETE CASCADE,
  "version"         INTEGER     NOT NULL CHECK ("version" >= 1),
  -- Checked by `verificationSetup` before it is saved.
  "content"         JSONB       NOT NULL,
  "saved_by_oid"    TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY ("verification_id", "version")
);

CREATE TABLE "visual_regression_run" (
  "id"              UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  "verification_id" UUID        NOT NULL REFERENCES "visual_regression_verification" ("id") ON DELETE CASCADE,
  -- A baseline captures the reference; a check captures the target and compares it with a baseline.
  "kind"            TEXT        NOT NULL CHECK ("kind" IN ('baseline', 'check')),
  "status"          TEXT        NOT NULL DEFAULT 'queued'
                                CHECK ("status" IN ('queued', 'running', 'passed', 'failed', 'cancelled', 'timed-out', 'interrupted')),
  "started_by_oid"  TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  -- The verification's addresses and scope as they were when the run was started.
  "reference_url"   TEXT        NOT NULL CHECK (char_length("reference_url") <= 2048 AND "reference_url" ~ '^https://'),
  "target_url"      TEXT        NOT NULL CHECK (char_length("target_url") <= 2048 AND "target_url" ~ '^https://'),
  "scope"           TEXT        NOT NULL CHECK ("scope" IN ('all', 'ticket', 'list-type', 'route', 'journey')),
  "scope_value"     TEXT        CHECK (char_length("scope_value") BETWEEN 1 AND 200),
  "setup_version"   INTEGER     NOT NULL,
  -- The baseline a check compares with; a baseline run has none.
  "baseline_run_id" UUID        REFERENCES "visual_regression_run" ("id") ON DELETE SET NULL,
  -- The SHA-256 of the bearer its runner reports with, minted when the orchestrator claims it and cleared when it ends.
  "run_token_hash"  BYTEA       CHECK (octet_length("run_token_hash") = 32),
  -- The Kubernetes Job the orchestrator applied for it, once it has.
  "job_name"        TEXT        CHECK (char_length("job_name") <= 63),
  -- What the runner last said it was doing: {phase, done, total}.
  "progress"        JSONB       NOT NULL DEFAULT '{}',
  "log_tail"        TEXT        NOT NULL DEFAULT '' CHECK (char_length("log_tail") <= 65536),
  -- What the comparison found, once it has: the engine's totals.
  "summary"         JSONB,
  "error"           TEXT        CHECK (char_length("error") <= 2000),
  -- Where the report is in the hub's Blob Storage, under the run's own prefix.
  "report_path"     TEXT        CHECK (char_length("report_path") <= 1024),
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "started_at"      TIMESTAMPTZ,
  -- Asked to stop while running: the orchestrator stops its Job, which plays clean-up on the way out.
  "cancel_requested_at" TIMESTAMPTZ,
  "ended_at"        TIMESTAMPTZ,
  -- When the sweep deletes its report and the run with it; none while it is its verification's baseline.
  "expires_at"      TIMESTAMPTZ,
  "updated_at"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY ("verification_id", "setup_version") REFERENCES "visual_regression_setup" ("verification_id", "version") ON DELETE CASCADE,
  CHECK (("scope" = 'all') = ("scope_value" IS NULL)),
  CHECK ("kind" = 'check' OR "baseline_run_id" IS NULL),
  CHECK (("status" IN ('queued', 'running')) = ("ended_at" IS NULL)),
  CHECK ("status" = 'queued' OR "started_at" IS NOT NULL OR "status" IN ('cancelled', 'interrupted'))
);

CREATE INDEX "visual_regression_run_verification_idx" ON "visual_regression_run" ("verification_id", "created_at" DESC);
-- The orchestrator claims the oldest queued run of a verification that has none running.
CREATE INDEX "visual_regression_run_queued_idx" ON "visual_regression_run" ("created_at") WHERE "status" = 'queued';
CREATE INDEX "visual_regression_run_expires_idx" ON "visual_regression_run" ("expires_at") WHERE "expires_at" IS NOT NULL;
-- One run at a time per verification, because its runs share test accounts and seeded data.
CREATE UNIQUE INDEX "visual_regression_run_one_running_idx" ON "visual_regression_run" ("verification_id") WHERE "status" = 'running';

ALTER TABLE "visual_regression_verification"
  -- The set-up a new run uses; none until the owner first saves one.
  ADD COLUMN "setup_version"   INTEGER,
  -- The baseline run new checks compare with: the latest baseline that passed.
  ADD COLUMN "baseline_run_id" UUID REFERENCES "visual_regression_run" ("id") ON DELETE SET NULL,
  -- The named secrets the set-up uses as `{{secret:<name>}}`, sealed as feedback's scenario secrets are.
  ADD COLUMN "secrets"         TEXT,
  ADD FOREIGN KEY ("id", "setup_version") REFERENCES "visual_regression_setup" ("verification_id", "version");
