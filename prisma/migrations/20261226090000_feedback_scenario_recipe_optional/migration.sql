-- A story added by hand or imported from Jira has no recipe until one is written for it; it can be read in the review
-- shell but not set up.
ALTER TABLE "feedback_scenario" ALTER COLUMN "recipe" DROP NOT NULL;
