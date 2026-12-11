ALTER TABLE "visual_regression_verification"
  -- The identity providers a sign-in may pass through on its way back to a service, such as AAT IDAM: https origins.
  ADD COLUMN "sign_in_origins" TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality("sign_in_origins") <= 5),
  -- Secrets the set-up names that the hub reads from a Key Vault when a run starts, as
  -- {"<name>": {"vault": "...", "secret": "..."}}: references only, never a value.
  ADD COLUMN "vault_secrets"   JSONB  NOT NULL DEFAULT '{}' CHECK (jsonb_typeof("vault_secrets") = 'object');
