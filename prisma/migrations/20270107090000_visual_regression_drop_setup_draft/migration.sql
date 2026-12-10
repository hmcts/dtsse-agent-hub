-- The Assistant saves a verification's set-up as its next version, as the owner does, rather than as a draft held for
-- review: every version is kept and each run records the one it used.
ALTER TABLE "visual_regression_verification"
  DROP CONSTRAINT "visual_regression_verification_setup_draft_check",
  DROP COLUMN "setup_draft",
  DROP COLUMN "setup_draft_saved_at",
  DROP COLUMN "setup_draft_conversation_id";
