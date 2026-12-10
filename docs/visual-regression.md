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

A verification that reads a test account from a Key Vault also needs `VISUAL_REGRESSION_VAULT_SECRETS` to offer it, and
the vault to grant the hub's identity Get (below).

## Pages

| Address | What it is |
| --- | --- |
| `/assistant/visual-regression` | The tool's landing page: "Visual regression tool", the way to start a verification, and the viewer's own and their team's. `?archived=1` lists the archived ones too |
| `/assistant/visual-regression/new` | The wizard: the verification (its name and what it checks), the people and settings, and a last look. Nothing is saved until Create |
| `/assistant/visual-regression/{id}` | One verification, `?tab=` `overview`, `setup`, `runs`, `people` or `settings` (the owner's alone). Not found for anyone off its team |
| `/assistant/visual-regression/{id}/runs/{run id}` | One run: its status, progress while it runs, its summary, what went wrong, the end of its log and its report |
| `/assistant/visual-regression/report/{run id}` | Hands a member of the team a ticket to the run's report, `https://<AGENT_HUB_VIEWER_HOST>/vr/<run id>/` (see the viewer in [`agent-api.md`](agent-api.md)) |

## What a verification holds

| Field | What it is |
| --- | --- |
| Reference service | The service that is right, which baselines are recorded from: always pip test, `https://pip-frontend.test.platform.hmcts.net` |
| New service | The service runs check: always CaTH AAT, `https://cath.aat.platform.hmcts.net`. CaTH against pip is the only comparison the hub runs, so `COMPARISON` in `src/visual-regression/verification.ts` fixes both addresses and the server refuses any other. A verification saved before keeps its addresses until its settings are next saved |
| Scope | What a run checks unless asked otherwise: everything, or one ticket, list type, page or journey. Each value must have the shape ui-baseline's command line takes (`cli-input.ts`): a ticket is the cath-service GitHub issue number |
| Sign-in services | The identity providers a sign-in may pass through on its way back to either service: always `https://hmcts-access.aat.platform.hmcts.net` and `https://idam-web-public.aat.platform.hmcts.net`, which CaTH AAT signs in through, and their `perftest` counterparts, which pip test signs in through. `COMPARISON` fixes them with the two addresses |
| Retention | 1–365 days a run's report is kept, 30 by default as ui-baseline's hosted runs are |

## Setting up a verification

1. **Start it.** The sidebar's plus, or "Start a new verification" on the tool's page, opens the wizard. Name it and say
   what runs check of CaTH AAT against pip test: everything, or one ticket, list type, page or journey. The two services
   and the IDAMs they sign in through are fixed. Add the team, and how long runs' reports are kept.
2. **Give it its secrets.** On the Set-up tab, under Secrets, add each value a sign-in needs: a test account's user name
   and password. Paste a value, or choose a Key Vault secret the hub offers, such as a team's AAT test account (Secrets
   from a Key Vault, below).
3. **Draft the set-up.** "Ask the Assistant to draft it", with notes on what matters most and which accounts to sign
   in as, starts a conversation in which the owner's Assistant reads both services' code and saves a set-up as the
   set-up's next version. Or write it by hand in the editor.
4. **Check it.** Read the set-up on the Set-up tab, correct what the Assistant got wrong and save that as the next
   version, before recording the first baseline. Every version is kept, and each run records the one it used.
5. **Record a baseline.** On the Runs tab, "Record a baseline" captures the reference service. Once it passes, it is the
   verification's current baseline.
6. **Run a check.** "Run a check" captures the new service and compares it with the current baseline, or with a
   narrower part of it ("Check something narrower"). Its report opens from the run, for the team alone.

## The set-up

A set-up is one JSON document, saved as numbered versions. Every part is optional, and each says what to do on the
reference and on the target separately, since the two are different applications. The `visual-regression-setup` skill
(`packages/agent-hub/plugins/visual-regression/skills/visual-regression-setup/SKILL.md`) describes it in full, with a
worked example a test checks against the schema; `verificationSetup` in `src/visual-regression/setup.ts` is the schema.

| Part | What it is |
| --- | --- |
| `vars` | Names for values the rest uses as `{{name}}` |
| `sign_ins` | Each a `name` and the browser actions that sign a fresh browser in on each side; a page, journey or file `view_as` that name is captured with the cookies it left |
| `set_up`, `clean_up` | HTTP and browser steps each side plays before anything is captured, to seed data, and after the run however it ended, to remove it. A step may capture a value for later steps |
| `pages` | Pairs of a reference path and the target path that does its job, with `view_as`, `locales` (`en`, `cy`), `viewports` (`desktop`, `mobile`), and the `tickets` and `list_type` a narrowed run selects them by |
| `journeys` | Browser actions on each side, with named `checkpoint`s where the page is compared; the two sides' checkpoints are matched by name |
| `files` | A PDF or Excel download on each side, compared by content, with the `page` whose sign-in it is downloaded as |

Any string may use `{{name}}`: a var, a value an earlier step on that side captured, `{{uuid}}`, `{{now}}`, `{{target}}`
(the address of the side's own service), and `{{secret:<name>}}`. A name nothing defines is refused when the set-up is
saved.

## Baselines

A baseline is a run that captured the reference service: every page, journey checkpoint and file the set-up names,
across the verification's whole scope, since a baseline is refused a narrower one. The latest baseline that passed is
the verification's current baseline, which each new check is queued against and keeps, so a later baseline does not
change a check already queued. The current baseline has no expiry; once a newer one replaces it, it expires with the
verification's retention like any other run. Its captures sit beside its report in the hub's storage, under
`verifications/<id>/runs/<run id>/capture/`, which a check downloads to compare with.

The hub's baselines are its own: they have no link to the ones cath-service's ui-baseline records in `cathsaaat`.

## A run, from Start to report

```mermaid
sequenceDiagram
  actor Team as Team member
  participant Hub
  participant Orch as Orchestrator
  participant Job as Runner Job
  participant Blob as Blob Storage
  participant Svc as Service under test
  Team->>Hub: Record a baseline or Run a check (startRun)
  Note over Hub: visual_regression_run, queued: the addresses, scope, set-up version and baseline as they are now
  Orch->>Hub: claim (one running per verification)
  Hub-->>Orch: the run, its token
  Orch->>Job: apply the Job, with the token
  Job->>Hub: GET spec
  Note over Hub: checks its vault secrets may be used, reads them
  Hub-->>Job: the set-up for its scope, secrets, baseline
  Job->>Svc: set-up steps, sign-ins
  Job->>Svc: capture pages, journeys, files
  opt a check
    Job->>Hub: GET baseline
    Hub-->>Job: signed links to the baseline's captures
    Job->>Blob: download them, then compare
  end
  Job->>Hub: POST uploads
  Hub-->>Job: signed links
  Job->>Blob: the report, and a baseline's captures
  Job->>Hub: POST end (passed, differs, failed, cancelled or timed-out)
  Job->>Svc: clean-up steps, however it ended
  Orch->>Hub: end a run whose Job was lost, failed or ran out of time
  Team->>Hub: open the report (a ticket for the viewer's host)
```

1. **Queued.** Starting a run (`startRun` in `src/visual-regression/run-store.ts`) writes the run with the
   verification's addresses, scope and set-up version as they are then, and, for a check, the current baseline. A run
   that would send a vault secret where its vault does not allow is refused here, with every reason.
2. **Claimed.** The orchestrator claims queued runs (`POST /api/orchestrator/visual-regression-runs/claim`) one at a time
   per verification, because a verification's runs share test accounts and seeded data, and is handed each run's own
   token, which the hub keeps only the hash of.
3. **Started.** It applies a Job per run (`src/orchestrator/runs.ts`) from `VISUAL_REGRESSION_RUNNER_IMAGE`, with no
   retries, five minutes to stop and clean up when told to, and kept for a day after it finishes for `kubectl logs`. Its
   `activeDeadlineSeconds` is the run's limit of three hours plus 15 minutes for waiting on a node and pulling the image,
   and those five minutes: the deadline counts from when the Job is made and the runner's limit from when it starts, so
   the runner reaches its own limit, and cleans up, before Kubernetes stops it.
4. **Run.** The runner (`packages/visual-regression-runner`) reads its spec (`GET /api/visual-regression-runs/{id}/spec`),
   then plays its phases: set-up, sign-in, pages, journeys, files, and, for a check, fetching the baseline and comparing.
   It reports its phase and the end of its log every 30 seconds (`progress`), which is also how it hears of a cancel, and
   stops at the next phase when cancelled or within ten minutes of its deadline, and at once when its pod is told to
   stop: as `timed-out` past its deadline, which is the earlier of its own limit and the Job's (`RUN_DEADLINE`), as
   `cancelled` when the hub says so, and as `interrupted` otherwise, as for a node drain. Clean-up plays either way. A check compares only the pages, journeys and files its scope
   selects, so a narrowed check is not told the rest of the baseline is missing.
5. **Reported.** It writes the report, uploads it through signed links (`uploads`), and a baseline's captures beside it,
   then ends the run (`end`) with its status, summary and error. Clean-up plays whatever happened.
6. **Watched.** Each pass, the orchestrator ends a running run whose runner could not: `interrupted` when its Job is lost,
   failed or finished without ending it, `timed-out` when the Job reached its deadline, and `cancelled` when a cancelled
   run's Job is gone. A cancelled run whose runner has not stopped within ten minutes has its Job deleted, and so is a
   Job whose run the hub no longer has running, once it has stayed so for two minutes: a runner that has just ended its
   run is still exiting, and its Job is kept a day for its logs.
7. **Read.** The team opens the report from the run's page, through a ticket for the viewer's host. The sweep, which
   chooses what is due in a short transaction and deletes the files outside it, deletes a
   run's files and row once it expires.

## Set-up and runs

The Set-up tab shows the current set-up, which is versioned: each save is a new version and a run records the one it
ran. The owner edits it as JSON, and keeps its secrets (passwords for its sign-ins) beside it; the team sees the secrets'
names and never their values. Rather than write the set-up by hand, the owner can ask their Assistant to draft it, with notes of their own: the Assistant reads both services' code, writes the set-up and saves it as the next version, for the owner to check and edit here (see Visual regression set-ups from a pod in [`agent-api.md`](agent-api.md)). A check is offered once there is a current baseline, the last baseline that passed, and
compares with it. A check covers what the verification checks unless the team narrows it, for that check alone, to one
ticket, list type, page or journey ("Check something narrower" on the Runs tab). A baseline always records the whole of
the verification's scope, and is refused one narrower, since it becomes what every later check compares with. The owner,
or whoever started a run, can cancel it while it is queued or running.

A run ends in one of these statuses, which the Runs tab explains to the team (`RUN_STATUS_MEANINGS` in
`src/visual-regression/run.ts`):

| Status | Shown as | What it means |
| --- | --- | --- |
| `passed` | Passed | A baseline that captured the reference, which becomes the current baseline, or a check that found no differences |
| `differs` | Differences found | A check that ran to the end and found differences. It has a summary and a report, and no error |
| `failed` | Failed | The run could not finish: a service did not answer, a set-up step broke. Its error says why |
| `cancelled` | Cancelled | Stopped by the owner or whoever started it |
| `timed-out` | Timed out | It reached its time limit |
| `interrupted` | Interrupted | It stopped for a reason outside the run: its pod was told to stop, as a node drain does, or the orchestrator ended it because its Job was lost, failed or never started |

Keeping `differs` apart from `failed` matters because they call for different things: differences are for the team
to judge in the report, and a failure is a run to fix and start again.

Each side's runner reaches that side's service and nothing else, but for its sign-ins, which may also reach the
verification's sign-in services. The runner holds every request a sign-in's browser makes to those, redirects and form
posts included (`confine` and `openPage` from the scenario runner), and holds set-up and clean-up browser steps to the
service alone. Page and journey captures run in the engine's own browser contexts, which check only the addresses the
runner gives them.

## Secrets from a Key Vault

A secret either holds a value the owner pastes, sealed as feedback's scenario secrets are, or names a Key Vault secret
the hub reads when a run starts, such as a team's AAT test account. The second kind keeps no value at all: the
verification stores `{vault, secret}` in `vault_secrets`, and the hub reads it with its own identity when it builds the
run's spec (`src/visual-regression/vault-reader.ts`), its workload identity in a pod and the developer's `az login`
locally. Both kinds are `{{secret:<name>}}` in the set-up, and share one set of names.

The hub runs set-ups any owner writes, and an owner can point a verification at any address, so which vault secrets it
reads is hub configuration, `VISUAL_REGRESSION_VAULT_SECRETS`: a JSON list of vaults, each with the secrets it offers and
the hosts a run using one may reach.

```json
[
  {
    "vault": "cath-bootstrap-aat",
    "secrets": ["cft-valid-test-account", "cft-valid-test-account-password"],
    "hosts": ["cath.aat.platform.hmcts.net", "pip-frontend.test.platform.hmcts.net", "idam-web-public.aat.platform.hmcts.net", "hmcts-access.aat.platform.hmcts.net"]
  }
]
```

A verification may use a vault secret only when it is one the hub offers, the service of each side whose sign-ins use it
and every sign-in service are among that vault's hosts, and nothing but a sign-in uses it, since sign-ins are the browser contexts the runner holds to
their hosts and they capture nothing for the report (`vaultSecretProblems` in `src/visual-regression/vault-secrets.ts`).
It is checked when a run is started, which is refused with every reason, and again when the run's spec is built, before
anything is read, since the configuration or the verification may have changed meanwhile.

The vault grants the hub's identity Get on its own terms, as it does the CFT Jenkins identity and a team's GitHub
Actions app: an `azurerm_key_vault_access_policy` for `dtsse-agent-hub-aat-mi` (object id
`7295773f-900f-4309-bb10-9319a18cc426`) in the team's Terraform. A vault that has not granted it is reported as `could not
read <vault>/<secret>: the hub may not read it`.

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
