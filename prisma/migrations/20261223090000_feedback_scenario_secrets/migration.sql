-- The named secrets a project's scenario recipes use as {{secret:<name>}}, as one sealed blob. Only the hub can open it.
ALTER TABLE "feedback_project" ADD COLUMN "scenario_secrets" TEXT;
