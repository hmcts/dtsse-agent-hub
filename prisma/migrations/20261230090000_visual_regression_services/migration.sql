-- A verification names the two services it compares by their addresses: the reference, which is right and which a
-- baseline is recorded from, and the target, the new service each run checks. What else a pair of services needs to be
-- compared is the verification's own set-up rather than a fixed list of pairs, so "comparison" goes. A verification of
-- the one pair there was, CaTH against pip, keeps that pair's addresses.
ALTER TABLE "visual_regression_verification" ADD COLUMN "reference_url" TEXT;

UPDATE "visual_regression_verification"
   SET "reference_url" = 'https://pip-frontend.test.platform.hmcts.net',
       "target_url"    = COALESCE("target_url", 'https://cath.aat.platform.hmcts.net');

ALTER TABLE "visual_regression_verification"
  ALTER COLUMN "reference_url" SET NOT NULL,
  ALTER COLUMN "target_url" SET NOT NULL,
  ADD CHECK (char_length("reference_url") <= 2048 AND "reference_url" ~ '^https://'),
  DROP COLUMN "comparison";
