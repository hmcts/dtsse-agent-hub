# The visual regression tool

A place in the CFT Workspace to keep a visual regression verification: a named check of CaTH against pip, the service
it replaces, which its owner and team come back to for every run. It is built the way a feedback project is: a workflow
on the sidebar's plus, a list, a three-step wizard, a page with tabs, a row in the sidebar, and archiving rather than
deleting. The checks themselves are [ui-baseline](https://github.com/hmcts/cath-service/tree/master/apps/ui-baseline),
which compares every page's accessibility tree, frame, metadata and axe results, and every list's PDF and Excel files,
against a recorded baseline. The hub runs ui-baseline's own AAT flows as fixed code: anyone on the team records a
baseline of pip or runs a check of CaTH against it, and each run is a Kubernetes Job the orchestrator starts
(`packages/visual-regression-runner`), whose report the team opens on the viewer's host. There is nothing to set up
beyond a name, a scope, a team and a retention.

## Where it is on

The pages are wherever the Assistant is: they have no flag of their own, and need nothing beyond the hub's Postgres. Runs
need more, and until they have it a run stays queued:

- `VIRTUAL_AGENTS_ENABLED=true`, without which the runner's and the orchestrator's routes are not found;
- an orchestrator with `VISUAL_REGRESSION_RUNNER_IMAGE` set, which claims queued runs and starts their Jobs (see
  [`virtual-agents.md`](virtual-agents.md));
- the hub's Blob Storage (`FEEDBACK_STORAGE_*`, in the container `VISUAL_REGRESSION_STORAGE_CONTAINER`,
  `visual-regression` by default), which holds each run's captures and report;
- `AGENT_HUB_VIEWER_HOST`, which serves the reports;
- Get on three Key Vaults for the hub's identity (The secrets the hub reads, below).

## What it compares, and why staging

Every verification compares the same pair, which `COMPARISON` in `src/visual-regression/verification.ts` fixes:

| | Address |
| --- | --- |
| Reference, which is right and which baselines are recorded from | pip staging, `https://pip-frontend.staging.platform.hmcts.net` |
| New service, which checks compare with it | CaTH AAT, `https://cath.aat.platform.hmcts.net` |
| APIs a run seeds and cleans up through | `https://cath-api.aat.platform.hmcts.net`, `https://pip-data-management.staging.platform.hmcts.net`, `https://pip-account-management.staging.platform.hmcts.net` |
| Identity providers a sign-in may pass through | `https://hmcts-access.aat.platform.hmcts.net`, `https://idam-web-public.aat.platform.hmcts.net` |

The reference is pip staging rather than pip test because of sign-in. pip test signs CFT users in through perftest's
IDAM, and CaTH AAT through AAT's, so no one account signs in to both. pip staging signs them in through AAT IDAM too, so
CaTH's own AAT test account (`cath-bootstrap-aat`/`cft-valid-test-account`) signs in to both services, and a page is
captured as the same user on each side.

The server records these addresses on every verification and run whatever it is sent, and the runner is given
`COMPARISON`'s, so a verification saved when the reference was pip test runs against staging all the same.

## The two flows

- **A baseline** runs ui-baseline's `record-pip --env aat` against pip staging. It signs in, once per locale in a
  browser context of its own; seeds pip through its APIs with courts and lists named under a run token, `uib` and six
  hex digits; captures the list pages and pip's other pages, with their variants and on mobile; collects the PDF and
  Excel files pip generates from its storage; and records the downloads. It runs no journeys, as ui-baseline runs none
  against a deployed pip. However the run ends, it deletes everything under its token through pip's testing-support
  API.
- **A check** runs ui-baseline's `check --env aat` against CaTH AAT. It removes CaTH runs ui-baseline left more than
  three hours ago; seeds CaTH through its test-support and publication APIs under a token of its own, `uic` and more;
  signs in and seeds the records a signed-in page needs; maps the baseline's pip ids to CaTH's; captures the pages its
  scope selects, leaving out any CaTH does not serve; and compares the pages, generated files and downloads with the
  baseline. However it ends, it removes what it seeded.

Neither reviews or investigates a difference, writes evidence or a pull request comment, or runs `make-report.mjs`: the
hub's own report (`packages/ui-baseline/src/report/`) is what the team reads.

## Pages

| Address | What it is |
| --- | --- |
| `/assistant/visual-regression` | The tool's landing page: "Visual regression tool", the way to start a verification, and the viewer's own and their team's. `?archived=1` lists the archived ones too |
| `/assistant/visual-regression/new` | The wizard: the verification (its name and what it checks), the people and settings, and a last look. Nothing is saved until Create |
| `/assistant/visual-regression/{id}` | One verification, `?tab=` `overview`, `runs`, `people` or `settings` (the owner's alone). Not found for anyone off its team |
| `/assistant/visual-regression/{id}/runs/{run id}` | One run: its status, progress while it runs, its summary, what went wrong, the end of its log and its report |
| `/assistant/visual-regression/report/{run id}` | Hands a member of the team a ticket to the run's report, `https://<AGENT_HUB_VIEWER_HOST>/vr/<run id>/` (see the viewer in [`agent-api.md`](agent-api.md)) |

## What a verification holds

| Field | What it is |
| --- | --- |
| Name | 1–120 characters |
| Scope | What a run checks unless asked otherwise (Scopes, below) |
| Team | Up to 50 people besides its owner |
| Retention | 1–365 days a run's report is kept, 30 by default as ui-baseline's hosted runs are |

The wizard and the settings tab send only these; the two services are `COMPARISON`'s, which the server fills in.

## Scopes

| Scope | Value | What a run covers |
| --- | --- | --- |
| `all` | none | Everything ui-baseline captures |
| `list-type` | A list type's name, such as `CIVIL_DAILY_CAUSE_LIST` | That list type's pages and files |
| `route` | A page's path, such as `/summary-of-publications` | That one page |

Each value must have the shape ui-baseline's command line takes (`cli-input.ts`). A check covers the verification's scope
unless the team narrows it, for that check alone ("Check something narrower" on the Runs tab). A baseline always records
the verification's own scope and is refused a narrower one, since it becomes what every later check compares with; a
check compares only what its scope selects, so a narrowed check is not told the rest of the baseline is missing.

## Using a verification

1. **Start it.** The sidebar's plus, or "Start a new verification" on the tool's page, opens the wizard. Name it, say
   how much it checks, add the team, and say how long runs' reports are kept.
2. **Record a baseline.** On the Runs tab, "Record a baseline" captures pip staging. Once it passes, it is the
   verification's current baseline.
3. **Run a check.** "Run a check" captures CaTH AAT and compares it with the current baseline. Its report opens from the
   run, for the team alone.
4. **Fix what it found.** On a check's own page, "Draft pull requests" lists what it found by list type and page. Tick
   the differences to fix and "Create draft pull request" (Draft pull requests, below).

The owner, or whoever started a run, can cancel it while it is queued or running.

## Baselines

The latest baseline that passed is the verification's current baseline, which each new check is queued against and
keeps, so a later baseline does not change a check already queued. The current baseline has no expiry; once a newer one
replaces it, it expires with the verification's retention like any other run. A baseline uploads ui-baseline's own
capture beside its report, under `verifications/<id>/runs/<run id>/capture/`: `run.json`, `seed.json` (pip's ids for
each seeded court and publication, which a check maps to CaTH's), `lists/`, `pages/` with each capture's provenance,
`files/` and `downloads/`. A check downloads it to compare with.

The hub's baselines are its own: they have no link to the ones cath-service's ui-baseline records in `cathsaaat`.

### Marks on the screenshots

A check's report marks each finding about something on the page where it is, on both screenshots of the pair, with a
number that matches the finding in the list below them: dashed when only the reference has it (missing from the
target), solid when only the target has it, dotted when it changed, and grey in the header, banners or footer. A
number in the list scrolls to its mark, and a mark to its finding. Findings about the page as a whole (its title,
language, form fields, axe results) have no mark; one that should have a mark but was not found, such as text split
across several elements, is listed as "not located on the page".

Marks come from `boxes.json`, which every capture writes beside `page.png`: where each heading, link, button, form
control, table, row and run of text is, in `page.png`'s pixels. A finding is found there by its role and its text,
after the same normalisation the comparison uses. Positions are never compared. A baseline recorded before captures
wrote `boxes.json` shows the reference's screenshots unmarked, with a note saying why: record a new baseline to get
marks on them. A journey's reference steps are thumbnails, so only the target's screenshot of a step is marked.

## A run, from Start to report

```mermaid
sequenceDiagram
  actor Team as Team member
  participant Hub
  participant Vault as Key Vaults
  participant Orch as Orchestrator
  participant Job as Runner Job
  participant Blob as Blob Storage
  participant Svc as pip or CaTH
  Team->>Hub: Record a baseline or Run a check (startRun)
  Note over Hub: visual_regression_run, queued: the scope and, for a check, the baseline
  Orch->>Hub: claim (one running per verification)
  Hub-->>Orch: the run, its token
  Orch->>Job: apply the Job, with the token
  Job->>Hub: GET spec
  Hub->>Vault: read every fixed secret
  Hub-->>Job: the comparison, scope, secrets, seeds, baseline
  Job->>Svc: remove the leftovers, then POST seeds (removed)
  Job->>Hub: POST seeds (recorded), before its first write
  Job->>Svc: seed, sign in, capture
  opt a check
    Job->>Hub: GET baseline
    Hub-->>Job: signed links to the baseline's captures
    Job->>Blob: download them, then compare
  end
  Job->>Hub: POST uploads
  Hub-->>Job: signed links
  Job->>Blob: the report, and a baseline's captures
  Job->>Svc: remove what it seeded, however it ended
  Job->>Hub: POST seeds (removed)
  Job->>Hub: POST end (passed, differs, failed, cancelled, timed-out or interrupted)
  Orch->>Hub: end a run whose Job was lost, failed or ran out of time
  Team->>Hub: open the report (a ticket for the viewer's host)
```

1. **Queued.** Starting a run (`startRun` in `src/visual-regression/run-store.ts`) writes the run with the
   verification's scope as it is then, and, for a check, the current baseline. A check with no baseline is refused.
2. **Claimed.** The orchestrator claims queued runs (`POST /api/orchestrator/visual-regression-runs/claim`) one at a time
   per verification, and is handed each run's own token, which the hub keeps only the hash of.
3. **Started.** It applies a Job per run (`src/orchestrator/runs.ts`) from `VISUAL_REGRESSION_RUNNER_IMAGE`, with no
   retries, five minutes to stop and clean up when told to, and kept for a day after it finishes for `kubectl logs`. Its
   `activeDeadlineSeconds` is the run's limit of three hours plus 15 minutes for waiting on a node and pulling the image,
   and those five minutes: the deadline counts from when the Job is made and the runner's limit from when it starts, so
   the runner reaches its own limit, and cleans up, before Kubernetes stops it.
4. **Run.** The runner reads its spec (`GET /api/visual-regression-runs/{id}/spec`), for which the hub reads every
   fixed secret from its vault; a vault that refuses fails the request, naming the vault and the secret. It removes the
   leftovers it is given, records its own token, and plays its flow. It reports its phase and the end of its log every
   30 seconds (`progress`), which is also how it hears of a cancel, and stops when cancelled, near its deadline or when
   its pod is told to stop. It removes what it seeded either way.
5. **Reported.** It writes the report, uploads it through signed links (`uploads`), and a baseline's captures beside it,
   then ends the run (`end`) with its status, summary and error.
6. **Watched.** Each pass, the orchestrator ends a running run whose runner could not: `interrupted` when its Job is lost,
   failed or finished without ending it, `timed-out` when the Job reached its deadline, and `cancelled` when a cancelled
   run's Job is gone. A cancelled run whose runner has not stopped within ten minutes has its Job deleted, and so is a
   Job whose run the hub no longer has running, once it has stayed so for two minutes.
7. **Read.** The team opens the report from the run's page, through a ticket for the viewer's host. The sweep deletes a
   run's files and row once it expires.

Each side's runner reaches that side's service and its APIs, and its sign-ins the two sign-in services as well.

## The secrets the hub reads

A verification holds no secrets. Every run is given all of these, read by the hub with its own identity when the runner
asks for its spec (`FIXED_SECRETS` in `src/visual-regression/fixed-secrets.ts`, read by `vault-reader.ts`): its workload
identity in a pod, and the developer's `az login` locally. A run is given every one, since any run may remove a
leftover's data from either service.

| Key in the spec | Vault / secret |
| --- | --- |
| `idam_user` | `cath-bootstrap-aat` / `cft-valid-test-account` |
| `idam_password` | `cath-bootstrap-aat` / `cft-valid-test-account-password` |
| `cath_tenant` | `cath-bootstrap-aat` / `app-tenant` |
| `cath_api_client_id` | `cath-bootstrap-aat` / `cath-service-api-client-id` |
| `cath_api_client_secret` | `cath-bootstrap-aat` / `cath-service-api-client-secret` |
| `cath_storage_connection_string` | `cath-bootstrap-aat` / `storageaccount-connection-string` (the `cathsaaat` account) |
| `pip_tenant` | `cath-bootstrap-aat` / `app-tenant`: `pip-ss-kv-stg` holds no tenant, and both apps are registered in the one HMCTS tenant |
| `pip_data_management_client_id` | `pip-ss-kv-stg` / `app-pip-account-management-id` |
| `pip_data_management_client_secret` | `pip-ss-kv-stg` / `app-pip-account-management-pwd` |
| `pip_data_management_scope` | `pip-ss-kv-stg` / `app-pip-data-management-scope` |
| `pip_account_management_client_id` | `pip-ss-kv-stg` / `app-pip-publication-services-id` |
| `pip_account_management_client_secret` | `pip-ss-kv-stg` / `app-pip-publication-services-pwd` |
| `pip_account_management_scope` | `pip-ss-kv-stg` / `app-pip-account-management-scope` |
| `pip_storage_connection_string` | `pip-ss-kv-stg` / `shared-storageaccount-connection-string` (the `pipsssastg` account) |

The pip clients follow ui-baseline's own mapping (`environments.json`, `aat.pip.api`): data management is called as the
account management app, and account management as the publication services app. They come from pip's app vault,
which pip already lets CFT Jenkins read the same way (`cft_jenkins_access` in hmcts/pip-shared-infrastructures'
`tf-kv-access.tf`); its bootstrap vault, `pip-bootstrap-stg-kv`, holds the same clients but not the storage connection
string.

Each vault grants the hub's identity Get on its own terms, as it does the CFT Jenkins identity and a team's GitHub
Actions app: an `azurerm_key_vault_access_policy` with secret permission Get for `dtsse-agent-hub-aat-mi` (object id
`7295773f-900f-4309-bb10-9319a18cc426`) on `cath-bootstrap-aat` and `pip-ss-kv-stg`, in the
owning team's Terraform: CaTH's in hmcts/cath-service `infrastructure/keyvault-bootstrap.tf`, pip's beside
`cft_jenkins_access` in hmcts/pip-shared-infrastructures `tf-kv-access.tf`, for staging alone. Until both have, every run fails at its spec with `the hub could not read the run's
secrets: could not read <vault>/<secret>: the hub may not read it`, one for each secret refused. No value is ever in a
message, a log or a page.

## Seeds and leftovers

A run seeds pip or CaTH under its run token: every court, list and account it makes is named with it, so removing a run's
data is deleting everything under its token. The hub records the tokens in `visual_regression_seed`, so data a run left
behind is removed by a later one rather than forgotten:

- the runner reports its token (`POST /api/visual-regression-runs/{id}/seeds`, `recorded`) before its first write to
  either service, and seeds nothing if the hub does not accept it; a token another run holds unremoved is refused;
- it reports every token it removes (`removed`): its own, a leftover, or one it finds by listing a service's courts. A
  token removed that was never recorded is kept as removed, with the run that removed it;
- its spec lists the **leftovers**, tokens recorded by runs that have ended or been deleted and never removed, which it
  removes before it seeds its own, and the **active** tokens of other runs still queued or running, which it never
  removes, however it finds them. ui-baseline's three-hour rule for CaTH runs still applies on top;
- the sweep (`src/visual-regression/sweep.ts`) warns, with `console.warn`, of tokens unremoved for more than a day. It
  calls neither service: the next run removes them, so a warning means no run has since, or every run has failed to.

A deleted run's seeds stay, with no run, as leftovers.

## Statuses

A run ends in one of these, which the Runs tab explains to the team (`RUN_STATUS_MEANINGS` in
`src/visual-regression/run.ts`):

| Status | Shown as | What it means |
| --- | --- | --- |
| `passed` | Passed | A baseline that captured pip, which becomes the current baseline, or a check that found no differences |
| `differs` | Differences found | A check that ran to the end and found differences. It has a summary and a report, and no error |
| `failed` | Failed | The run could not finish: a service did not answer, seeding failed, or a vault refused a secret. Its error says why |
| `cancelled` | Cancelled | Stopped by the owner or whoever started it |
| `timed-out` | Timed out | It reached its time limit |
| `interrupted` | Interrupted | It stopped for a reason outside the run: its pod was told to stop, as a node drain does, or the orchestrator ended it because its Job was lost, failed or never started |

Keeping `differs` apart from `failed` matters because they call for different things: differences are for the team
to judge in the report, and a failure is a run to fix and start again.

A run's report is the engine's HTML, with inline scripts, so it is served on the viewer's host rather than the hub's, and
read again against the run's team on every request.

## Draft pull requests

A check that ran to the end, passed or found differences, offers a draft pull request in cath-service for what it found,
which Claude writes in cath-service's `ui-baseline-fix` workflow (`.github/workflows/ui-baseline-fix.yml` there). The
check's page lists each **target**: a list type, another page, or the findings seen on more than one of those, which
have one cause (a shared template, layout or locale) and so are fixed once. Each target's findings are listed with a
tick each, all ticked to start with; "Create draft pull request" starts the workflow for the ticked ones. The workflow
gives every finding it was given a verdict: fixed, a difference CaTH means to have, or one left for a person. It opens a
draft into `master` only when it fixed something, and its tests passed.

```mermaid
sequenceDiagram
  actor Team as Team member
  participant Hub
  participant Blob as Blob Storage
  participant GH as GitHub (cath-service)
  Note over Blob: the check left fix/targets.json and fix/<target>.tar.gz
  Team->>Hub: Create draft pull request (requestVisualRegressionFix)
  Hub->>GH: dispatch ui-baseline-fix.yml as the GitHub App
  GH-->>Hub: the workflow run's id
  GH->>Blob: download the target's bundle, as cath-service's CI identity
  Note over GH: Claude fixes, the steps around it check, push, open the draft
  Team->>Hub: open the check's page
  Hub->>GH: the workflow run, and a pull request on its branch
```

- **What a check leaves.** At the end of a check the runner sorts its findings into targets
  (`packages/visual-regression-runner/src/fix/targets.ts`, as cath-service's ui-baseline sorted them) and writes, under
  `fix/` in the run's folder, `targets.json` and a bundle per target: `findings.json`, the pairs compared on the pages
  the findings are on (`results.json`), and both sides' captures of those pages (`pages/`). A finding's id is a hash of
  what it is, so the same difference has the same id in every run. A check whose findings cannot be bundled still ends
  as it would, with a line in its log.
- **Starting one** (`requestFix`, `src/visual-regression/fix-store.ts`) dispatches the workflow with the
  verification's and run's ids, the target, the ticked findings (none when all are) and `master` as the base. The hub
  claims the target's row before it calls GitHub, so two people pressing at once start one fix. A target is refused while
  a fix of it is going or its pull request is open, and while any open pull request labelled `claude:ui-baseline-fix`
  names it in its marker; after a fix failed or found nothing, it can be asked for again.
- **How it went** is read from GitHub each time the page loads, every 30 seconds while a fix is going, and kept once
  it is settled (`settle` in `src/visual-regression/fix.ts`):

| State | Shown as | What GitHub said |
| --- | --- | --- |
| `running` | Fixing | The workflow run is queued or in progress |
| `pr` | Draft pull request open | A pull request is open on `ui-baseline-fix/<target>/run-<run id>` |
| `open` | Already being fixed | The run succeeded without one, as another fix pull request covers the target |
| `no-fix` | Nothing to fix | The run succeeded without one: every finding was intended or left for a person |
| `failed` | The fix failed | The run did not succeed, or GitHub has no such run |

What the bundle holds is the same AAT test data the report shows. The workflow reads it with cath-service's own GitHub
Actions identity, which the hub's Terraform lets read the `visual-regression` container and nothing else
(`cath_github_actions_visual_regression_reader` in `infrastructure/storage.tf`); nothing secret is passed in the
workflow's inputs, which a public repository shows to anyone.

### What fixes need

Without these the page still lists what a check found, and says fixes are not set up or why GitHub could not be read:

- A GitHub App installed on hmcts/cath-service with Actions: write and Pull requests: read. Its id and private key go in
  the hub's `dtsse` vault as `ui-baseline-fix-github-app-id` and `ui-baseline-fix-github-app-private-key`; the chart
  names the vault in `VISUAL_REGRESSION_FIX_VAULT`. The hub reads them the first time a page needs them, so a hub without
  them still starts.
- cath-service's `ui-baseline-fix` workflow on its `master`, with what its README asks for.
- The role assignment above, applied by this repository's Terraform.

## Who may do what

A verification is its owner's and its team's (`visualRegressionAccess` in `src/access/rules.ts`). The team sees it and
its runs, starts runs, asks for draft pull requests from a check (`canRequestVisualRegressionFix`), and pins it in their
own sidebar; only the owner renames it, changes what it checks, changes the
team or archives it (`canChangeVisualRegression`). There is no share link: anyone else is answered as if it were not
there.

Every change NOTIFYs a `visual_regression` event carrying only the verification's id, which the UI stream sends to the
owner and the team, whose pages re-read it.

## Archiving

Archived, a verification leaves every list but the archived one, and can no longer be changed. The sweep deletes it, its
team, its pins and its runs seven days later.
