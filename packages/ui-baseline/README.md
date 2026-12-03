# @hmcts-cft/ui-baseline

The comparison engine behind the hub's visual regression tool. It captures pages, journeys and published files from two
services and compares them. The visual regression runner calls it.

It is a copy of `apps/ui-baseline/core` from [hmcts/cath-service](https://github.com/hmcts/cath-service), taken at
`a218bb057c1dca587e19c7b17061fe6ae7caae8e`, together with `apps/ui-baseline/system-command.ts`. Only `core/` came
across. CaTH's and pip's adapters stayed behind, because they import CaTH's own packages and describe one pair of
services, and a verification now describes its own pair. Baselines recorded here have no link to the ones in
cath-service.

The copy differs from the source in four ways:

- relative imports carry `.ts` instead of `.js`, as everywhere else in the hub;
- `system-command.ts` sits in `src/`, so the review code imports it from `../system-command.ts`;
- single-statement bodies have braces, which the hub's Biome rules require;
- `tsconfig.json` leaves indexed access unchecked, as cath-service does.

| What | Where |
| --- | --- |
| Capture: Chromium, settling, the page and the target, a local capture server | `src/capture/` |
| Compare: page pairs, normalising, PDF and Excel files, sequence diffs | `src/compare/` |
| Published files from blob storage | `src/files/` |
| Journeys: the suite, running it, comparing two runs | `src/journey/` |
| Reviewing findings with a model and investigating them against the source | `src/review/` |
| The exports | `src/index.ts` |

`yarn test:coverage` runs its tests, and `yarn typecheck` checks it. The root `yarn test` and `yarn typecheck` call
both.
