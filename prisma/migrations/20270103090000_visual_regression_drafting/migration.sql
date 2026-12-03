-- An Assistant conversation a verification's owner started to draft its set-up. The row is also what lets that
-- conversation's pod read the verification and save set-ups through the virtual-agent routes, so it goes with the
-- conversation, and with the verification and the person who started it.
CREATE TABLE "visual_regression_drafting" (
  "id"              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  "verification_id" UUID        NOT NULL REFERENCES "visual_regression_verification" ("id") ON DELETE CASCADE,
  "conversation_id" UUID        NOT NULL UNIQUE REFERENCES "assistant_conversation" ("id") ON DELETE CASCADE,
  "owner_oid"       TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX "visual_regression_drafting_verification_idx" ON "visual_regression_drafting" ("verification_id", "created_at");
