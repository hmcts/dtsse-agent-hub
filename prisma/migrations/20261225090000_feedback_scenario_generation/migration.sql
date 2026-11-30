-- An Assistant conversation a team member started to write a project's scenarios from its stories. The row is also
-- what lets that conversation's pod read, replace and try the project's scenarios through the virtual-agent routes,
-- so it goes with the conversation, and with the project and the person who started it.
CREATE TABLE "feedback_scenario_generation" (
  "id"              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  "project_id"      UUID        NOT NULL REFERENCES "feedback_project" ("id") ON DELETE CASCADE,
  "conversation_id" UUID        NOT NULL UNIQUE REFERENCES "assistant_conversation" ("id") ON DELETE CASCADE,
  "owner_oid"       TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "inputs"          JSONB       NOT NULL,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "feedback_scenario_generation_project_idx" ON "feedback_scenario_generation" ("project_id", "created_at");
