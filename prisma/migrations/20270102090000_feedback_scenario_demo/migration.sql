-- The presenter's script for a sprint demo of a scenario: what to say and do at each step, read beside the live
-- prototype. Null for a story that has none; its pictures are feedback blobs under the project.
ALTER TABLE "feedback_scenario" ADD COLUMN "demo" JSONB;
