# The visual regression tool

A place in the CFT Workspace to set up a visual regression verification: a named check of a new service against the
one it replaces, which its owner and team come back to for every run. It is built the way a feedback project is: a
workflow on the sidebar's plus, a list, a three-step wizard, a page with tabs, a row in the sidebar, and archiving
rather than deleting. The checks themselves are [ui-baseline](https://github.com/hmcts/cath-service/tree/master/apps/ui-baseline),
which compares every page's accessibility tree, frame, metadata and axe results, and every list's PDF and Excel files,
against a recorded baseline. Running them from here is not built yet: a verification holds what a run will be asked to
check, and its Runs tab says there are none.

## The feature flag

Off unless `VISUAL_REGRESSION_ENABLED=true`. Off, the plus does not offer it, every page under
`/assistant/visual-regression` is not found, every action refuses, verifications are left out of the sidebar and its
search, and the sweep does not run. It needs nothing else. The chart turns it on for the persistent AAT release and off
for previews and the pipeline's AAT stage.

## Pages

| Address | What it is |
| --- | --- |
| `/assistant/visual-regression` | The tool's landing page: "Visual regression tool", the way to start a verification, and the viewer's own and their team's. `?archived=1` lists the archived ones too |
| `/assistant/visual-regression/new` | The wizard: the verification (its name, what it compares, the new service's address and what to check), the people and settings, and a last look. Nothing is saved until Create |
| `/assistant/visual-regression/{id}` | One verification, `?tab=` `overview`, `runs`, `people` or `settings` (the owner's alone). Not found for anyone off its team |

## What a verification holds

| Field | What it is |
| --- | --- |
| Comparison | The pair of services compared, each an adapter of ui-baseline's. One for now, `pip-cath`: CaTH against pip-frontend. It cannot be changed once made |
| Target address | Where runs check the new service: an https address such as a pull request's preview, or none for the comparison's default (`https://cath.aat.platform.hmcts.net`) |
| Scope | What a run checks unless asked otherwise: everything, or one ticket, list type, page or journey. Each value must have the shape ui-baseline's command line takes (`cli-input.ts`): a ticket is the cath-service GitHub issue number |
| Retention | 1–365 days a run's report is kept, 30 by default as ui-baseline's hosted runs are |

## Who may do what

A verification is its owner's and its team's (`visualRegressionAccess` in `src/access/rules.ts`). The team sees it and
its runs, and pins it in their own sidebar; only the owner renames it, changes what it checks, changes the team or
archives it (`canChangeVisualRegression`). There is no share link: anyone else is answered as if it were not there.

Every change NOTIFYs a `visual_regression` event carrying only the verification's id, which the UI stream sends to the
owner and the team, whose pages re-read it.

## Archiving

Archived, a verification leaves every list but the archived one, and can no longer be changed. The sweep
(`src/visual-regression/sweep.ts`) deletes it, its team and its pins seven days later.
