import { z } from "zod";
import { MAX_JIRA_KEY } from "./limits.ts";

/** A Jira issue key such as HDPI-123, which the scenario import and the generation form both take. Pure, so the browser can use it. */
export const jiraKey = z
  .string()
  .trim()
  .max(MAX_JIRA_KEY)
  .regex(/^[A-Z][A-Z0-9]+-\d+$/, "must be a Jira key such as HDPI-123");
