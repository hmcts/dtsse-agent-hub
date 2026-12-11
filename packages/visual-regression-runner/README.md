# @hmcts-cft/visual-regression-runner

The Job that runs one visual regression run for the hub. The orchestrator starts one Job per run, and this package's
image is what that Job runs. It is not published: the image is built from
`docker/visual-regression-runner/Dockerfile` and pushed by `publish-visual-regression-runner-image.yml`.

## What a run does

A run is ui-baseline's fixed AAT flow, ported from hmcts/cath-service's `apps/ui-baseline` and run in-process: a
baseline records pip staging, and a check compares CaTH AAT with the verification's current baseline. There are no
set-up steps, journeys or review: what is seeded and captured is fixed in code and in `data/`. The runner fetches its
spec (version 2: the addresses of both services and their APIs, the sign-in origins, the scope, the secrets, and the
seed tokens other runs left or still hold), then works through these phases, telling the hub which it is in.

A **baseline** (`src/pip/record.ts`):

1. **seeds**: takes Entra tokens for pip's data- and account-management APIs, picks a run token (`uib` and six hex
   digits) and records it with the hub before writing anything; a token the hub does not record means nothing is
   seeded. Then it removes the leftovers the hub handed it, on pip and CaTH, and every pip run whose courts are named
   `uib…` that no running run holds.
2. **sign-in**: signs in to pip through AAT IDAM as the test account, once per language. Only VERIFIED/CFT_IDAM has an
   account; every other fixture user is reported as not signed in.
3. **seed**: creates the run's own system admin, uploads the fixture courts under ids of the run's own, creates list
   search configs only where pip has none, publishes every fixture (JSON, Excel and flat files) and the records
   signed-in pages show, and writes `seed.json`.
4. **capture**: every list page and every public or signed-in page of pip's route inventory, in English and Welsh,
   with their variants for other roles and a mobile copy.
5. **files**: the PDF and Excel files pip generated, from its `publications` storage container.
6. **downloads**: the files pip answers with rather than a page, as the user each is for.

It writes `run.json`. A baseline with captures that failed or are missing, or whose files step failed, ends as
`failed`: its report is uploaded, but not its captures, so it is not one a check can use.

A **check** (`src/cath/check.ts`):

1. **baseline**: downloads the baseline's captures, and picks what its scope covers: `all`, a `list-type` (pip's or
   CaTH's name) or a `route`. A scope that names nothing the baseline has fails before anything is seeded.
2. **seeds**: picks a run token (`uic` and the time in base 36) and records it with the hub, as a baseline does.
   Then it removes the leftovers the hub handed it, and every CaTH run started more than three hours ago that no
   running run holds.
3. **seed**: creates the run's own copies of the fixture courts through test-support and publishes what the scope
   needs through CaTH's publication API, as source systems do. An Excel list is published as the JSON CaTH's converter
   makes of it, kept in `data/generated/converted/`.
4. **sign-in**, when the scope needs it: signs in as the test account through AAT IDAM, once per language, and creates
   the records signed-in pages show.
5. **capture**: each page as the baseline captured it, at the CaTH address its pip address maps to, leaving out any
   CaTH answered with an error or redirected away from, with why.
6. **compare**: the list pages and other pages with the baseline's.
7. **files** and **downloads**: CaTH's generated files, from its `publications` container, and its downloads, against
   pip's. An Excel file CaTH cannot make from a list it was given as JSON, and PDFs when CaTH made none at all, are
   reported as not compared rather than missing.

Then either kind:

- **report**: writes the report with `writeReport` from `@hmcts-cft/ui-baseline`, lists and other pages together and
  generated files and downloads together.
- **upload**: uploads the report to `report/`, and for a baseline its captures to `capture/` too.

What the run seeded is removed after it ends, however it ended, by its full token, and the removal reported to the
hub. A removal that fails is logged and does not change how the run ended; the hub hands the token to a later run as
a leftover. A leftover that cannot be removed is left for a later run too.

A check that finds a difference ends as `differs` with a summary and no error. A run that cannot go on ends as
`failed` with the error.

The runner stops, and still removes what it seeded, at the next phase, or at once when the process has had `SIGTERM` or
`SIGINT`, which gives up the step going so that clean-up fits in the pod's grace. It decides why in this order:

- as `timed-out` once it is within ten minutes of its deadline: the spec's `limit_seconds` from when it started, or the
  Job's own deadline in `RUN_DEADLINE`, whichever is sooner. The Job's deadline sends a `SIGTERM` too, by which time the
  runner is past its own;
- as `cancelled` when the hub says the run has been cancelled, asked once more on a `SIGTERM`, since deleting a
  cancelled run's Job sends one and the last heartbeat may be 30 seconds old;
- as `interrupted` for any other `SIGTERM`, as a node drain, an upgrade or a preempted pod sends.

An error longer than the hub keeps, 2,000 characters, is cut to fit when the run is ended, so the hub takes its
status, summary and log rather than refusing them.

## What a run may reach

API calls are Node `fetch` to the spec's `endpoints` and Entra ID's token endpoint, and nothing else. Sign-in and
download browser contexts reach only the service being signed in to or fetched from and the spec's `sign_in_origins`,
each address checked to be public unless private addresses are allowed. The engine's capture launches a browser of
its own, which the runner cannot confine; it is given only the addresses of the service it captures.

## Data

`data/` is ui-baseline's data, copied unchanged from hmcts/cath-service at
`a218bb057c1dca587e19c7b17061fe6ae7caae8e` (`apps/ui-baseline`): `apps.json` (consent cookies), `fixtures/` (publications,
payloads, users, records, list search config) and `routes/` (pip's route inventory, the route map and downloads).

`data/generated/` is what the runner needs from CaTH's own code and cannot import: the JSON CaTH's Excel converter
makes of each Excel fixture, and the fixture courts with their regions and jurisdictions. It was generated once from
the same commit, and is regenerated when the fixtures or CaTH's converters change:

```sh
git -C <cath-service> worktree add /tmp/cath-fixtures <commit>
cd /tmp/cath-fixtures
YARN_ENABLE_SCRIPTS=false yarn install
yarn db:generate
node_modules/.bin/tsx <hub>/packages/visual-regression-runner/scripts/generate-fixtures.ts /tmp/cath-fixtures
git -C <cath-service> worktree remove /tmp/cath-fixtures
```

Copy `data/` from the same commit first when it changes, and update the commit named here.

## The hub

The runner calls the hub's `/api/visual-regression-runs/{runId}/` routes with the run's own token:

| Route | What for |
| --- | --- |
| `GET spec` | the run's spec |
| `POST progress` | the phase, how far through it, and the end of the log; answers whether the run has been cancelled |
| `POST uploads` | write-only addresses for files under the run's folder |
| `GET baseline` | read-only addresses for the baseline's captures, a page at a time |
| `POST seeds` | the run's own seed token, before anything is seeded under it, and every token whose removal it confirmed |
| `POST end` | how the run ended, its summary, error, report path and the end of its log |

A call that finds the hub unreachable, or answering 5xx, is tried five times with a longer pause each time. A run can
last hours, and the hub may restart during it. A 4xx answer is not tried again.

The runner has no Azure identity. It puts and gets the bytes itself, at the addresses the hub signs.

The log goes to standard output, so it is in the Job's own log. The hub is sent the last 64 KiB of it. Every secret
value is replaced in both.

## Environment

| Variable | What it is |
| --- | --- |
| `HUB_URL` | where the hub is |
| `RUN_ID` | the run |
| `RUN_TOKEN` | the run's token, accepted only while the run is running |
| `WORK_DIR` | where captures and the report are written (default: the system temporary folder) |
| `SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS` | `true` lets sign-in and downloads reach services on private addresses, which HMCTS test environments have inside the cluster |


## Running and testing

The package runs from its TypeScript source with Node's type stripping, so it uses only erasable syntax. It imports
`@hmcts-cft/scenario-runner` and `@hmcts-cft/ui-baseline` from their source too.

```sh
yarn workspace @hmcts-cft/visual-regression-runner run typecheck
yarn workspace @hmcts-cft/visual-regression-runner run test:coverage
```

The tests never reach a real pip, CaTH, IDAM or Azure. pip's and CaTH's APIs and Entra ID are an injected `fetch`, Blob
Storage is containers in memory, and the frontends and IDAM are small servers on this machine
(`src/service.test-helper.ts`); the hub is in memory too (`src/hub.test-helper.ts`). One test records a baseline
and checks CaTH against it with the real engine.
