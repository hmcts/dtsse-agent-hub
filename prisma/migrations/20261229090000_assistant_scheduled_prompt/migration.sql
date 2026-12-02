-- A person's scheduled prompts: a prompt their Assistant is sent in a new chat of its own at a time on the weekdays they
-- chose. What the values may be is src/assistant/scheduled.ts's; what the sweep does with them is scheduled-sweep.ts's.
CREATE TABLE "assistant_scheduled_prompt" (
  "id"          UUID        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  "owner_oid"   TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "name"        TEXT        NOT NULL CHECK (char_length("name") BETWEEN 1 AND 80),
  "body"        TEXT        NOT NULL CHECK (char_length("body") BETWEEN 1 AND 30000),
  -- One of src/assistant/products.ts, checked in code as a conversation's is.
  "product"     TEXT        NOT NULL DEFAULT 'general',
  -- The owner's folder each run's chat goes in; NULL for none, and once the folder is deleted.
  "folder_id"   UUID        REFERENCES "assistant_folder" ("id") ON DELETE SET NULL,
  -- ISO weekdays, 1 for Monday to 5 for Friday: runs are weekday-only, as the evening stop and auto start are.
  "days"        SMALLINT[]  NOT NULL CHECK (cardinality("days") BETWEEN 1 AND 5 AND "days" <@ ARRAY[1, 2, 3, 4, 5]::SMALLINT[]),
  -- UK wall-clock `HH:MM`, one of the slots auto start offers, checked in code so the slots can change without a
  -- migration. One the evening stop no longer leaves room for is never run, and the page asks for a new time.
  "run_time"    TEXT        NOT NULL CHECK ("run_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "paused_at"   TIMESTAMPTZ,
  -- The UK date of the last scheduled run the sweep acted on, ran or not, so each prompt is acted on once a day.
  "last_run_on" DATE,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX "assistant_scheduled_prompt_owner_idx" ON "assistant_scheduled_prompt" ("owner_oid", "created_at");
CREATE INDEX "assistant_scheduled_prompt_due_idx" ON "assistant_scheduled_prompt" ("run_time") WHERE "paused_at" IS NULL;

-- One run of a scheduled prompt, on schedule or asked for with Run now, kept for 30 days.
CREATE TABLE "assistant_scheduled_run" (
  "id"              UUID        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL once the prompt is deleted: the run is kept, so its chat is still known not to be its owner's use.
  "prompt_id"       UUID        REFERENCES "assistant_scheduled_prompt" ("id") ON DELETE SET NULL,
  "owner_oid"       TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "manual"          BOOLEAN     NOT NULL DEFAULT false,
  -- starting while its chat is being made; sent once its message is in it; failed, missed (the sweep did not reach it
  -- within its window), or skipped (its owner had not used the Assistant for 14 days).
  "status"          TEXT        NOT NULL CHECK ("status" IN ('starting', 'sent', 'failed', 'missed', 'skipped')),
  "detail"          TEXT        CHECK (char_length("detail") <= 300),
  "conversation_id" UUID        REFERENCES "assistant_conversation" ("id") ON DELETE SET NULL,
  -- When its message was sent. A chat activity after it is the owner's own, which is what counts as using the Assistant.
  "sent_at"         TIMESTAMPTZ,
  -- When its owner first opened its chat. Reading a run counts as using the Assistant, as answering in it does.
  "opened_at"       TIMESTAMPTZ,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX "assistant_scheduled_run_prompt_idx" ON "assistant_scheduled_run" ("prompt_id", "created_at" DESC);
CREATE INDEX "assistant_scheduled_run_conversation_idx" ON "assistant_scheduled_run" ("conversation_id") WHERE "conversation_id" IS NOT NULL;
CREATE INDEX "assistant_scheduled_run_created_idx" ON "assistant_scheduled_run" ("created_at");
