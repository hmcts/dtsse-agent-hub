ALTER TABLE "visual_regression_verification"
  -- The set-up the owner's Assistant last drafted, which no run uses until the owner reviews it and saves it as a
  -- version; with when it was saved and the conversation that saved it.
  ADD COLUMN "setup_draft"                 JSONB,
  ADD COLUMN "setup_draft_saved_at"        TIMESTAMPTZ(6),
  ADD COLUMN "setup_draft_conversation_id" UUID REFERENCES "assistant_conversation" ("id") ON DELETE SET NULL,
  ADD CONSTRAINT "visual_regression_verification_setup_draft_check" CHECK (("setup_draft" IS NULL) = ("setup_draft_saved_at" IS NULL));
