# @hmcts-cft/ui-baseline

The comparison engine behind the hub's visual regression tool. It captures pages, journeys and published files from two
services and compares them. The visual regression runner calls it.

It is a copy of `apps/ui-baseline/core` from [hmcts/cath-service](https://github.com/hmcts/cath-service), taken at
`a218bb057c1dca587e19c7b17061fe6ae7caae8e`, together with `apps/ui-baseline/system-command.ts`. Only `core/` came
across. CaTH's and pip's adapters stayed behind, because they import CaTH's own packages and describe one pair of
services, and a verification now describes its own pair. Baselines recorded here have no link to the ones in
cath-service.

The copy differs from the source in eight ways:

- relative imports carry `.ts` instead of `.js`, as everywhere else in the hub;
- `system-command.ts` sits in `src/`, so the review code imports it from `../system-command.ts`;
- single-statement bodies have braces, which the hub's Biome rules require;
- `tsconfig.json` leaves indexed access unchecked, as cath-service does;
- `cli.ts`, the engine's command line, is left out: the runner calls the engine's functions with paths it makes
  itself, and nothing in the hub runs the engine from a command line;
- `captureBatches` and `runJourneySuite` take an optional `signal`, whose abort closes the browser each launched and
  starts nothing more, so a run its pod is told to stop can clean up without captures or journeys still going;
- captures record where things are on the page (`capture/boxes.ts`, written to `boxes.json`), and the comparison
  gives each finding the `regions` it is at on both screenshots (`compare/regions.ts`), which the report marks
  (`report/marks.ts`). This was written for VIBE-752 against cath-service's ui-baseline and ported here; cath-service
  does not have it. Its DOM test runs in jsdom, which the hub has, rather than happy-dom;
- `runJourneySuite` runs a suite built in memory, where `runJourneys` imports one from a module. The hub runs no
  journeys against deployed services, as ui-baseline runs none against a deployed pip.

The report, `src/report/`, is not a copy. It is written for any verification, where CaTH's `report/make-report.mjs`
describes CaTH against pip. Its look is CaTH's, taken at the same commit: `views/page.njk`, `views/report-page.njk`,
`views/navigation.njk`, `assets/report.css` and `assets/navigation.*` come from cath-service's `report/` and `src/views/`,
with CaTH's own navigation, defects page and files page left out. `writeReport` writes a baseline's report, which shows
what the reference showed, or a check's, which compares the target with it. Everything it shows is copied inside the
report, so the folder can be served or zipped on its own.

| What | Where |
| --- | --- |
| Capture: Chromium, settling, the page and the target, a local capture server | `src/capture/` |
| Compare: page pairs, normalising, PDF and Excel files, sequence diffs | `src/compare/` |
| Published files from blob storage | `src/files/` |
| Journeys: the suite, running it, comparing two runs | `src/journey/` |
| Reviewing findings with a model and investigating them against the source | `src/review/` |
| The HTML report of a baseline or a check, in GOV.UK Frontend | `src/report/` |
| The exports | `src/index.ts` |

`yarn test:coverage` runs its tests, and `yarn typecheck` checks it. The root `yarn test` and `yarn typecheck` call
both.
