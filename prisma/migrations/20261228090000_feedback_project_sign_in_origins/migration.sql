-- The sign-in services, as https origins, a project's links and scenarios may use besides FEEDBACK_SIGN_IN_ORIGINS.
ALTER TABLE "feedback_project" ADD COLUMN "sign_in_origins" TEXT[] NOT NULL DEFAULT '{}';
