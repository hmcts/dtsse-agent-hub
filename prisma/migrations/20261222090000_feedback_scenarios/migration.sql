-- Scenarios: groups of user stories (such as an epic) a project's reviewers work through on a link's prototype, each
-- with a declarative recipe that sets its case up and the path to start on.
CREATE TABLE "feedback_scenario_group" (
  "id"         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  "project_id" UUID        NOT NULL REFERENCES "feedback_project" ("id") ON DELETE CASCADE,
  "title"      TEXT        NOT NULL,
  "jira_key"   TEXT,
  "position"   INTEGER     NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "feedback_scenario_group_project_idx" ON "feedback_scenario_group" ("project_id", "position");

CREATE TABLE "feedback_scenario" (
  "id"                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  "group_id"            UUID        NOT NULL REFERENCES "feedback_scenario_group" ("id") ON DELETE CASCADE,
  "link_id"             UUID        NOT NULL REFERENCES "feedback_link" ("id") ON DELETE CASCADE,
  "title"               TEXT        NOT NULL,
  "jira_key"            TEXT,
  "story"               TEXT        NOT NULL,
  "background"          TEXT        NOT NULL DEFAULT '',
  "acceptance_criteria" JSONB       NOT NULL,
  "recipe"              JSONB       NOT NULL,
  "start_path"          TEXT        NOT NULL,
  "position"            INTEGER     NOT NULL,
  "last_run_status"     TEXT,
  "last_run_at"         TIMESTAMPTZ,
  "last_run_error"      TEXT,
  "created_at"          TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at"          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "feedback_scenario_group_idx" ON "feedback_scenario" ("group_id", "position");
CREATE INDEX "feedback_scenario_link_idx" ON "feedback_scenario" ("link_id");

-- One execution of a scenario's recipe for a reviewer. The cookies are a sealed blob, filled in once the recipe has run.
CREATE TABLE "feedback_scenario_run" (
  "id"           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  "scenario_id"  UUID        NOT NULL REFERENCES "feedback_scenario" ("id") ON DELETE CASCADE,
  "link_id"      UUID        NOT NULL,
  "reviewer_oid" TEXT        NOT NULL,
  "status"       TEXT        NOT NULL,
  "progress"     JSONB       NOT NULL DEFAULT '{}',
  "cookies"      TEXT,
  "error"        TEXT,
  "started_at"   TIMESTAMPTZ NOT NULL DEFAULT now(),
  "finished_at"  TIMESTAMPTZ,
  CONSTRAINT "feedback_scenario_run_status_check" CHECK ("status" IN ('queued', 'running', 'ready', 'failed', 'consumed'))
);
CREATE INDEX "feedback_scenario_run_reviewer_idx" ON "feedback_scenario_run" ("reviewer_oid", "status");
CREATE INDEX "feedback_scenario_run_scenario_idx" ON "feedback_scenario_run" ("scenario_id", "started_at");

-- The scenario a thread or recording was made while working through. Deleting the scenario keeps them.
ALTER TABLE "feedback_thread" ADD COLUMN "scenario_id" UUID REFERENCES "feedback_scenario" ("id") ON DELETE SET NULL;
CREATE INDEX "feedback_thread_scenario_idx" ON "feedback_thread" ("scenario_id");
ALTER TABLE "feedback_recording" ADD COLUMN "scenario_id" UUID REFERENCES "feedback_scenario" ("id") ON DELETE SET NULL;
CREATE INDEX "feedback_recording_scenario_idx" ON "feedback_recording" ("scenario_id");
