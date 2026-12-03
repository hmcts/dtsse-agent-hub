# The visual regression tool

A place in the CFT Workspace to set up a visual regression verification: a named check of a new service against the
one it replaces, which its owner and team come back to for every run. It is built the way a feedback project is: a
workflow on the sidebar's plus, a list, a three-step wizard, a page with tabs, a row in the sidebar, and archiving
rather than deleting. The checks themselves are [ui-baseline](https://github.com/hmcts/cath-service/tree/master/apps/ui-baseline),
which compares every page's accessibility tree, frame, metadata and axe results, and every list's PDF and Excel files,
against a recorded baseline. The hub runs them: the owner saves a set-up (the pages, journeys, files and sign-ins to
check), anyone on the team records a baseline of the reference service or runs a check of the new service against it, and
each run is a Kubernetes Job the orchestrator starts (`packages/visual-regression-runner`), whose report the team opens on
the viewer's host.

## Where it is on

The pages are wherever the Assistant is: they have no flag of their own, and need nothing beyond the hub's Postgres. Runs
need more, and until they have it a run stays queued:

- `VIRTUAL_AGENTS_ENABLED=true`, without which the runner's and the orchestrator's routes are not found;
- an orchestrator with `VISUAL_REGRESSION_RUNNER_IMAGE` set, which claims queued runs and starts their Jobs (see
  [`virtual-agents.md`](virtual-agents.md));
- the hub's Blob Storage (`FEEDBACK_STORAGE_*`, in the container `VISUAL_REGRESSION_STORAGE_CONTAINER`,
  `visual-regression` by default), which holds each run's captures and report;
- `AGENT_HUB_VIEWER_HOST`, which serves the reports.

## Pages

| Address | What it is |
| --- | --- |
| `/assistant/visual-regression` | The tool's landing page: "Visual regression tool", the way to start a verification, and the viewer's own and their team's. `?archived=1` lists the archived ones too |
| `/assistant/visual-regression/new` | The wizard: the verification (its name, what it compares, the new service's address and what to check), the people and settings, and a last look. Nothing is saved until Create |
| `/assistant/visual-regression/{id}` | One verification, `?tab=` `overview`, `setup`, `runs`, `people` or `settings` (the owner's alone). Not found for anyone off its team |
| `/assistant/visual-regression/{id}/runs/{run id}` | One run: its status, progress while it runs, its summary, what went wrong, the end of its log and its report |
| `/assistant/visual-regression/report/{run id}` | Hands a member of the team a ticket to the run's report, `https://<AGENT_HUB_VIEWER_HOST>/vr/<run id>/` (see the viewer in [`agent-api.md`](agent-api.md)) |

## What a verification holds

| Field | What it is |
| --- | --- |
| Reference service | The https address of the service that is right, such as the one being replaced, which baselines are recorded from: `https://pip-frontend.test.platform.hmcts.net` to check CaTH against pip |
| New service | The https address runs check, such as its AAT address or a pull request's preview. The owner can change either address |
| Scope | What a run checks unless asked otherwise: everything, or one ticket, list type, page or journey. Each value must have the shape ui-baseline's command line takes (`cli-input.ts`): a ticket is the cath-service GitHub issue number |
| Retention | 1–365 days a run's report is kept, 30 by default as ui-baseline's hosted runs are |

## Set-up and runs

The Set-up tab shows the current set-up, which is versioned: each save is a new version and a run records the one it
ran. The owner edits it as JSON, and keeps its secrets (passwords for its sign-ins) beside it; the team sees the secrets'
names and never their values. Rather than write the set-up by hand, the owner can ask their Assistant to draft it, with notes of their own: the Assistant reads both services' code, writes the set-up and saves it as the next version, for the owner to check and edit here (see Visual regression set-ups from a pod in [`agent-api.md`](agent-api.md)). A check is offered once there is a current baseline, the last baseline that passed, and
compares with it. The owner, or whoever started a run, can cancel it while it is queued or running.

A run ends in one of these statuses, which the Runs tab explains to the team (`RUN_STATUS_MEANINGS` in
`src/visual-regression/run.ts`):

| Status | Shown as | What it means |
| --- | --- | --- |
| `passed` | Passed | A baseline that captured the reference, which becomes the current baseline, or a check that found no differences |
| `differs` | Differences found | A check that ran to the end and found differences. It has a summary and a report, and no error |
| `failed` | Failed | The run could not finish: a service did not answer, a set-up step broke. Its error says why |
| `cancelled` | Cancelled | Stopped by the owner or whoever started it |
| `timed-out` | Timed out | It reached its time limit |
| `interrupted` | Interrupted | The orchestrator ended it because the runner could not: its Job was lost, failed or never started |

Keeping `differs` apart from `failed` matters because they call for different things: differences are for the team
to judge in the report, and a failure is a run to fix and start again.

A run's report is the engine's HTML, with inline scripts, so it is served on the viewer's host rather than the hub's, and
read again against the run's team on every request.

## Who may do what

A verification is its owner's and its team's (`visualRegressionAccess` in `src/access/rules.ts`). The team sees it and
its runs, and pins it in their own sidebar; only the owner renames it, changes what it checks, changes the team or
archives it (`canChangeVisualRegression`). There is no share link: anyone else is answered as if it were not there.

Every change NOTIFYs a `visual_regression` event carrying only the verification's id, which the UI stream sends to the
owner and the team, whose pages re-read it.

## Archiving

Archived, a verification leaves every list but the archived one, and can no longer be changed. The sweep
(`src/visual-regression/sweep.ts`) deletes it, its team and its pins seven days later.
