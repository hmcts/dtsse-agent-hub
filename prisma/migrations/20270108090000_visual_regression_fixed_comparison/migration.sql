-- Every verification runs ui-baseline's own flows against one fixed pair of services, with secrets the hub reads from
-- fixed Key Vault secrets, so a verification holds no set-up, secrets or sign-in services of its own and the
-- Assistant drafts none. A run seeds its own data under a run token, which the hub records until a run removes it.
--
-- Dropping a column drops the foreign keys and checks on it, the multi-column ones to the set-up versions included,
-- so the tables those keys point at can then go.
ALTER TABLE "visual_regression_run" DROP COLUMN "setup_version";

ALTER TABLE "visual_regression_verification"
  DROP COLUMN "setup_version",
  DROP COLUMN "secrets",
  DROP COLUMN "sign_in_origins",
  DROP COLUMN "vault_secrets";

DROP TABLE "visual_regression_drafting";
DROP TABLE "visual_regression_setup";

-- A run checks everything, one list type or one page. A ticket's or a journey's pages are not a scope the fixed flows
-- take, so verifications and runs narrowed to one check everything instead.
UPDATE "visual_regression_verification" SET "scope" = 'all', "scope_value" = NULL WHERE "scope" IN ('ticket', 'journey');
UPDATE "visual_regression_run" SET "scope" = 'all', "scope_value" = NULL WHERE "scope" IN ('ticket', 'journey');

ALTER TABLE "visual_regression_verification"
  DROP CONSTRAINT "visual_regression_verification_scope_check",
  ADD CONSTRAINT "visual_regression_verification_scope_check" CHECK ("scope" IN ('all', 'list-type', 'route'));

ALTER TABLE "visual_regression_run"
  DROP CONSTRAINT "visual_regression_run_scope_check",
  ADD CONSTRAINT "visual_regression_run_scope_check" CHECK ("scope" IN ('all', 'list-type', 'route'));

-- A run token a run seeded pip or CaTH under, recorded before the runner first writes under it. Until a run says it
-- removed the token, a later run is told to remove it once its own run has ended, and to leave it while that run is
-- still going. A token reported removed that was never recorded is kept as removed, with the run that removed it.
CREATE TABLE "visual_regression_seed" (
  "service"     TEXT        NOT NULL CHECK ("service" IN ('pip', 'cath')),
  "token"       TEXT        NOT NULL CHECK (char_length("token") <= 40),
  -- The run that recorded it; a run that is deleted leaves its seeds, which are then leftovers.
  "run_id"      UUID        REFERENCES "visual_regression_run" ("id") ON DELETE SET NULL,
  "recorded_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "removed_at"  TIMESTAMPTZ,
  PRIMARY KEY ("service", "token")
);

CREATE INDEX "visual_regression_seed_run_idx" ON "visual_regression_seed" ("run_id");
-- Every spec and every sweep reads the seeds not yet removed.
CREATE INDEX "visual_regression_seed_unremoved_idx" ON "visual_regression_seed" ("recorded_at") WHERE "removed_at" IS NULL;
