-- One tool call of a Claude Code session, as its client shipped it. `tool_use_id` is Claude Code's own id for the call,
-- so a batch sent twice stores each call once. `virtual_agent_id` is set when the caller was a pod's launch token.
CREATE TABLE "agent_action" (
  "id"               BIGSERIAL      PRIMARY KEY,
  "user_oid"         TEXT           NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "virtual_agent_id" UUID           REFERENCES "virtual_agent" ("id") ON DELETE SET NULL,
  "session_id"       TEXT           NOT NULL,
  "tool_use_id"      TEXT           NOT NULL,
  "tool_name"        TEXT           NOT NULL,
  "summary"          TEXT           NOT NULL,
  "input"            JSONB          NOT NULL,
  "is_error"         BOOLEAN        NOT NULL,
  "cwd"              TEXT,
  "repo"             TEXT,
  "host"             TEXT,
  "occurred_at"      TIMESTAMPTZ(6) NOT NULL,
  "created_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  -- Words of the call a person may search for, stored rather than built per query so that a search over every
  -- person's calls reads an index instead of every row. `simple` because tool names, paths and commands are not
  -- English: stemming "pcs-api" or "yarn" would only blur them. Everything but letters and digits becomes a space first, because the parser would
  -- otherwise read `apps/pcs/pcs-api` or `Claim.java` as one file token that no word inside it can match. A query term is
  -- put through the same replacement. A prefix match (`term:*`) covers a part-typed word.
  "search"           TSVECTOR       GENERATED ALWAYS AS (to_tsvector('simple', regexp_replace("tool_name" || ' ' || "summary" || ' ' || coalesce("repo", ''), '[^[:alnum:]]+', ' ', 'g'))) STORED,
  CONSTRAINT "agent_action_user_oid_session_id_tool_use_id_key" UNIQUE ("user_oid", "session_id", "tool_use_id"),
  -- The API refuses input over 4 KiB as the client serialised it, but jsonb prints a number in full: `1e308` is 309
  -- digits, so 4 KiB of such numbers is about 210 KB as jsonb text. This is a backstop for a write that skipped the API,
  -- and sits above anything the API accepts.
  CONSTRAINT "agent_action_input_size" CHECK (octet_length("input"::text) <= 262144)
);

-- One person's calls, newest first, which is also the keyset order of the paged list.
CREATE INDEX "agent_action_user_oid_occurred_at_id_idx" ON "agent_action" ("user_oid", "occurred_at" DESC, "id" DESC);

-- Everybody's calls, newest first.
CREATE INDEX "agent_action_occurred_at_id_idx" ON "agent_action" ("occurred_at" DESC, "id" DESC);

-- The retention sweep.
CREATE INDEX "agent_action_created_at_idx" ON "agent_action" ("created_at");

-- Deleting a virtual agent sets its actions' `virtual_agent_id` to null, which without this reads the whole table.
CREATE INDEX "agent_action_virtual_agent_id_idx" ON "agent_action" ("virtual_agent_id") WHERE "virtual_agent_id" IS NOT NULL;

CREATE INDEX "agent_action_search_idx" ON "agent_action" USING GIN ("search");

-- At the default target the planner estimates a prefix match on `search` at one row for a word in an eighth of the
-- table and at thousands for a rare one, so it picks the full-text index for the first and walks the date index for
-- the second, each taking 100-200ms over two million rows. A target of 2000 gets both estimates right: 1-10ms.
ALTER TABLE "agent_action" ALTER COLUMN "search" SET STATISTICS 2000;
