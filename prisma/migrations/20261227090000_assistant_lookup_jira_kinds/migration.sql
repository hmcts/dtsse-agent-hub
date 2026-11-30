-- A lookup may also read a Jira epic with its stories, or one Jira issue, which the scenarios page uses to import stories.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "assistant_lookup"
  DROP CONSTRAINT "assistant_lookup_kind_check",
  ADD CONSTRAINT "assistant_lookup_kind_check" CHECK ("kind" IN ('jira_project', 'confluence_page', 'github_repo', 'github_project', 'jira_epic', 'jira_issue'));
