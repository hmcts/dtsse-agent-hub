# @hmcts-cft/visual-regression-runner

The Job that runs one visual regression run for the hub. The orchestrator starts one Job per run, and this package's
image is what that Job runs. It is not published: the image is built from
`docker/visual-regression-runner/Dockerfile` and pushed by `publish-visual-regression-runner-image.yml`.

## What a run does

The runner fetches its spec from the hub. The spec holds the set-up version the run was started with, the two
addresses, the scope and the secrets. Then the runner works through these phases, telling the hub which phase it is in:

1. **set-up**: plays the captured side's set-up steps, HTTP or browser, keeping what each step captures for later steps.
2. **sign-in**: plays each sign-in in a browser context of its own and keeps the cookies it leaves.
3. **pages**: captures every page in scope, per viewport and language, signed in as the page's sign-in.
4. **journeys**: plays each journey and captures its checkpoints.
5. **files**: downloads each file the pages offer, as the page's sign-in.
6. **baseline** and **compare** (a check only): downloads the baseline's captures and compares the target with them.
7. **report**: writes the report with `writeReport` from `@hmcts-cft/ui-baseline`.
8. **upload**: uploads the report to `report/`, and for a baseline its captures to `capture/` too.

Clean-up plays after the run, however it ended. A clean-up that fails is logged and does not change how the run
ended.

A baseline captures the reference service. A check captures the target service and compares it with the
verification's current baseline. A check that finds a difference ends as `differs` with a summary and no error. A run
that cannot go on ends as `failed` with the error.

The runner stops, and still plays clean-up, at the next phase, or at once when the process has had `SIGTERM` or
`SIGINT`, which gives up the step going so that clean-up fits in the pod's grace. It decides why in this order:

- as `timed-out` once it is within ten minutes of its deadline: the spec's `limit_seconds` from when it started, or the
  Job's own deadline in `RUN_DEADLINE`, whichever is sooner. The Job's deadline sends a `SIGTERM` too, by which time the
  runner is past its own;
- as `cancelled` when the hub says the run has been cancelled, asked once more on a `SIGTERM`, since deleting a
  cancelled run's Job sends one and the last heartbeat may be 30 seconds old;
- as `interrupted` for any other `SIGTERM`, as a node drain, an upgrade or a preempted pod sends.

An error longer than the hub keeps, 2,000 characters, is cut to fit when the run is ended, so the hub takes its
status, summary and log rather than refusing them.

## The hub

The runner calls the hub's `/api/visual-regression-runs/{runId}/` routes with the run's own token:

| Route | What for |
| --- | --- |
| `GET spec` | the run's spec |
| `POST progress` | the phase, how far through it, and the end of the log; answers whether the run has been cancelled |
| `POST uploads` | write-only addresses for files under the run's folder |
| `GET baseline` | read-only addresses for the baseline's captures, a page at a time |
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
| `SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS` | `true` lets steps reach services on private addresses, which HMCTS test environments have inside the cluster |

Each side's steps can reach only that side's own service, whether or not private addresses are allowed.

## Running and testing

The package runs from its TypeScript source with Node's type stripping, so it uses only erasable syntax. It imports
`@hmcts-cft/scenario-runner` and `@hmcts-cft/ui-baseline` from their source too.

```sh
yarn workspace @hmcts-cft/visual-regression-runner run typecheck
yarn workspace @hmcts-cft/visual-regression-runner run test:coverage
```

The tests drive a real Chromium against a small service on `127.0.0.1` (`src/service.test-helper.ts`), with the hub
and Blob Storage kept in memory (`src/hub.test-helper.ts`). One test records a real baseline and then checks the same
service against it.
