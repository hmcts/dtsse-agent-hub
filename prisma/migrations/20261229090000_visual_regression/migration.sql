-- Visual regression verifications: a named check of a new service against the one it replaces, which its owner and
-- team come back to for every run of it. The check itself is configured here and run elsewhere; this holds what a
-- run is asked to do, and who may see it. See src/visual-regression/.
CREATE TABLE "visual_regression_verification" (
  "id"             UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  "owner_oid"      TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "name"           TEXT        NOT NULL CHECK (char_length("name") BETWEEN 1 AND 120),
  -- Which pair of services is compared, and so how a run seeds, signs in and maps one's pages to the other's.
  "comparison"     TEXT        NOT NULL CHECK ("comparison" IN ('pip-cath')),
  -- Where the new service is deployed, when not the comparison's own default.
  "target_url"     TEXT        CHECK (char_length("target_url") <= 2048 AND "target_url" ~ '^https://'),
  -- What a run checks unless it is asked otherwise: everything, or one ticket's, list type's, route's or journey's pages.
  "scope"          TEXT        NOT NULL DEFAULT 'all' CHECK ("scope" IN ('all', 'ticket', 'list-type', 'route', 'journey')),
  "scope_value"    TEXT        CHECK (char_length("scope_value") BETWEEN 1 AND 200),
  -- How long a run's report is kept, which the sweep applies once runs are kept.
  "retention_days" INTEGER     NOT NULL DEFAULT 30 CHECK ("retention_days" BETWEEN 1 AND 365),
  -- Archived, it is out of every list; the sweep deletes it a week later.
  "archived_at"    TIMESTAMPTZ,
  "created_at"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (("scope" = 'all') = ("scope_value" IS NULL))
);

CREATE INDEX "visual_regression_verification_owner_idx" ON "visual_regression_verification" ("owner_oid", "created_at");
CREATE INDEX "visual_regression_verification_archived_idx" ON "visual_regression_verification" ("archived_at") WHERE "archived_at" IS NOT NULL;

-- The verification's team besides its owner: they see it and its runs. Shaped like `feedback_member`, and like it a
-- person has to have used the hub to be named.
CREATE TABLE "visual_regression_member" (
  "verification_id" UUID        NOT NULL REFERENCES "visual_regression_verification" ("id") ON DELETE CASCADE,
  "member_oid"      TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  -- Always the verification's owner, who alone changes the team.
  "added_by_oid"    TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY ("verification_id", "member_oid")
);

CREATE INDEX "visual_regression_member_member_idx" ON "visual_regression_member" ("member_oid", "created_at");

-- One person's own pin of a verification in the Assistant's sidebar, which nobody else sees.
CREATE TABLE "visual_regression_person" (
  "verification_id" UUID        NOT NULL REFERENCES "visual_regression_verification" ("id") ON DELETE CASCADE,
  "person_oid"      TEXT        NOT NULL REFERENCES "user" ("oid") ON DELETE CASCADE,
  "pinned_at"       TIMESTAMPTZ,
  PRIMARY KEY ("verification_id", "person_oid")
);
