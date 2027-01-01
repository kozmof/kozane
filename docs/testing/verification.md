# Choose verification checks

Run checks from the workspace root. Use Node 24 or later and the pnpm version
declared in `package.json`.

Run `pnpm lint` and `pnpm fmt:check` for source changes. Build the application
with `pnpm build` before running application end-to-end tests.

Run `pnpm verify` for the workspace verification plan. The plan is defined in
`scripts/verification-plan.mjs`. Use `pnpm verify:production` when checking a
production candidate, including package installation and browser behavior.

## Choose checks for a change

| Change                          | Checks                                                                     |
| ------------------------------- | -------------------------------------------------------------------------- |
| Core validation or services     | `pnpm test` and `pnpm check:core-browser`                                  |
| Database adapters               | `pnpm check:core-package` and `pnpm test:db-wasm`                          |
| Browser database adapters       | Also run `pnpm test:db-browser`                                            |
| Capture, restoration and epochs | `pnpm test:capture:native` and `pnpm test:capture:wasm`                    |
| Browser capture gate            | `pnpm test:capture:browser`                                                |
| Public types or exports         | `pnpm check:core-package` and `pnpm check:client-package`                  |
| Client contracts or adapters    | `pnpm test`, `pnpm check:client-contract`, and `pnpm check:client-browser` |
| Client views or lifecycle       | `pnpm test` and `pnpm test:client-package`                                 |
| Restoration                     | `pnpm test:restoration-harness`                                            |
| Host integration                | `pnpm check:app-imports` and `pnpm check`                                  |
| Application integration         | `pnpm check`, `pnpm test`, and `pnpm test:e2e`                             |
| Release scripts or versioning   | `pnpm release:check`                                                       |
| Package exports or build output | `pnpm test:packages`                                                       |
| Documentation                   | Check local links and run CLI/HTTP reference coverage tests                |
| Formatting and lint             | `pnpm fmt:check` and `pnpm lint`                                           |

The verification plan consumes prepared artifacts. Use `pnpm verify` to run the
workspace verification entry point. Use `pnpm release:local` for release preparation.

The verification plan checks the fixed native capture inventory from the full
source coverage report, so those tests run once. It also runs the focused WASM
capture gate. CI and full local release preparation run the browser capture gate.
Each capture gate rejects skipped or missing checks. CI runs the production
dependency audit before verification so dependency failures surface earlier.
See [the capture gates](#run-the-capture-gates).

## Run the capture gates

The capture gates check action capture, restoration, composition and replay on
each database adapter. Run one adapter at a time.

```sh
pnpm test:capture:native
pnpm test:capture:wasm
pnpm test:capture:browser
```

The browser gate needs Chromium installed for Playwright. All three commands use
the fixed suite list in `scripts/check-action-capture.mjs`. The WASM and browser
gates also run the adapter concurrency suite. A gate fails when a suite is
missing or a test is skipped, even if the test process reports success.

## What coverage measures

The thresholds in `vitest.source.config.ts` apply to measured TypeScript source.
They require 85% lines, statements and functions, and 75% branches.
These are configured thresholds, not a report of current coverage across the application.

| Verification layer          | What it checks                                                  | Limits of the source coverage report                                             |
| --------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Source tests                | Core rules, services, client adapters and measured host helpers | Excludes test infrastructure, database setup and schema declarations.            |
| Component and browser tests | Svelte views, hydration, interaction and lifecycle              | Compiled Svelte coverage is not attributed to component source by this V8 setup. |
| CLI subprocess tests        | Command registration, workspace discovery and command behavior  | Subprocess execution is not included in the parent process's source coverage.    |
| Application integration     | Route loading, server behavior and browser workflows            | Page and layout server modules are excluded from source coverage.                |
| Package consumer checks     | Published exports, declarations and isolated consumer builds    | Source aliases alone cannot verify the shipped artifacts.                        |

Report source coverage beside the results of the relevant browser, subprocess and
package checks. Use the exclusions in `vitest.source.config.ts` as the exact inventory.
A passing source threshold does not establish that the other layers passed.

## Parallel CI verification

CI runs source coverage in ten shards for each supported Node version. Package
checks and the WASM capture gate run alongside those shards. The final `verify`
job requires every parallel job to pass, merges coverage and enforces the
original global thresholds. It also requires every source test file exactly once
and checks the fixed native capture inventory for skipped or missing tests.

Server, database and CLI suites run in Node. Component tests use jsdom with the
Svelte test setup. The CLI suspension clock explicitly requests jsdom for browser
events. Both projects contribute to the same coverage report.

Shards balance twenty execution lanes across ten two-worker jobs, then run the
longest estimated suites first. A separate `source-timings` job updates scheduling
estimates from completed, passing suites even when another suite fails. It checks
both the JSON report and the worker completion event. Failed, interrupted and
entirely skipped suites retain their earlier estimates. Timing updates never
authorize coverage or verification success. A shared timing snapshot keeps shard
assignments consistent within each run. The planning job resolves each Node
version once. Its shards and merge job use that exact version. The first run
estimates costs from test file sizes. New suites use timing data from similar
suites when available. After a test file grows or shrinks by more than 25%,
the scheduler discards its earlier estimate when it has a recorded file size.

For a single-suite worker, the elapsed time includes startup, imports, hooks
and shutdown. Each successful sample contributes one third of the updated
estimate. If two successive samples are both more than 25% above or below
the estimate, the latest sample contributes two thirds instead.

The `source-timings` job summary compares predicted and actual Vitest times per
shard, excluding runner queues, checkout and installation. It shows how many
suites had measured timings and marks incomplete shards. Merged results and
timings remain available as CI artifacts. The WASM gate also retains its full
JSON report for three days as `capture-wasm-24` or `capture-wasm-node`,
including on runner failure. An invocation removes its previous report before
starting. Report retention does not change the gate's exit status or
complete-inventory checks. For local retention, set
`KOZANE_CAPTURE_REPORT_DIRECTORY` when running `pnpm test:capture:wasm`. The
target is at most 15 minutes from workflow start through all required checks.
Confirm it with complete passing runs and include queue, setup and coverage
merge time. Failed runs can stop tests early and do not establish the full
runtime. The last reported passing run took 23 minutes 21 seconds on 2027-01-01
with ten shards per Node version. The 15-minute target remains unmet. Collect
per-job execution and queue timings from several complete passing runs to guide
further changes.

One worker runs each test file, so the longest file limits how short its shard
can be. Split a file when it takes much longer than the average worker. Keep
the shared setup in `src/test-utils` and every case in one of the new files. Parallel jobs can use more total CI minutes.

The [action history performance report](../performance/action-history-performance.md) records
local production-code measurements and a repeatable benchmark. Those operation
timings do not establish the complete CI runtime.
The [run 327 and 332 comparison](../performance/ci-performance-327-332.md) records the later CI
regression and local recovery-source preparation measurements. Staging cases use
independent copies of a source published once per suite. They retain their own
validation, destination and file evidence.
The [schema inspection report](../performance/schema-inspection-performance.md) measures immutable
SQL token reuse on native libsql and SQLite WASM, plus the archive-image timeout
follow-up. Every schema inspection retains its five live database reads.
The [glue limit follow-up](../performance/glue-limit-ci-followup.md) records the four-worker stress
check and its case-specific budget. This budget change is not a CI speedup claim.
The [production operation report](../performance/production-operations-performance.md) adds
receipt, restoration, inventory-repair and image-publication measurements.
The [inventory repair report](../performance/inventory-repair-performance.md) measures grouped
footprint reads, including memory use and smaller-workspace overhead.
The [recovery history report](../performance/recovery-history-performance.md) measures bulk
history reads and captured edits after recovery activation.
The [recovery inspection report](../performance/recovery-inspection-performance.md) measures
archive validation during inspection and activation acknowledgements.
The [history capture report](../performance/history-capture-performance.md) measures checkpoint
and archive capture, including read transaction time and content equivalence.
The [workspace archive report](../performance/workspace-archive-performance.md) measures durable
run-context reconstruction and its remaining scaling costs.
The [selection batch report](../performance/workspace-selection-batch-performance.md) measures
shared reads across prior selections while retaining per-selection reconstruction.
The [owned row report](../performance/owned-row-performance.md) measures repeated row parsing,
fresh-input overhead and wider workspace capture.
The [archive reconstruction report](../performance/archive-reconstruction-performance.md) measures
duplicate validation work and reports repeated wider-fixture comparisons.

The recovery-staging gate has nine independently scheduled suites containing the
same 84 cases. Each case receives fresh databases, files and a copy of canonical
source data prepared once per suite. Schema introspection reads all objects in
five queries. Only SQL tokenization and the deeply frozen canonical expectation
are reused. Every validation still reads the live database schema.

The WASM capture gate uses four forks, each capped at 768 MiB of V8 old space.
Browser capture uses two isolated test pages per job. Both gates still require
every fixed suite and reject skipped, failed or missing assertions. These worker
budgets use the existing CI jobs and retain both Node versions.

Source forks set `--max-old-space-size=768` and expose garbage collection to
recovery fixtures. Those fixtures collect after test-owned database handles close. The
[native driver's detached transaction handles](https://github.com/tursodatabase/libsql-client-ts/issues/350)
can otherwise survive until a later collection despite client cleanup. This
test-only cleanup reduces native retention between cases. It does not retry tests
or accept worker crashes. Worker diagnostics retain the interrupted suite, exit
signal, slow hook intervals and available memory, process and temporary storage
statistics. Coverage blobs retain the data for merging. Shard JSON reports
retain individual test results and timings.

If a source shard stops printing results, check the `[source-shard]` lines in
GitHub Actions. The first line gives the selected suite count. Each minute the
Vitest controller reports how many suites finished and which files are loading
or running. Vitest batches events, so a blocked worker can leave the test name
or hook unavailable. Once every suite finishes, look for the coverage message.

Tests that run the CLI through `spawnCli` stop a command after 60 seconds and
report the command and its output. Vitest timeouts can't do this because
`spawnSync` blocks the worker.

A command that printed its complete output but never ended points to a Node bug:
`process.exit()` can wait forever for a background compilation. Node 26.15.1 has the
[fix](https://github.com/nodejs/node/pull/66171), but Node 24.24.0 doesn't. The CLI
therefore turns off these background compilers in `src/cli/lib/foreground-compilation.ts`.

CI stops the shard command after 30 minutes and allows 30 seconds for shutdown.
After a timeout, check `shard-3/worker-events.jsonl` in `source-24-3` for Node 24
shard 3. Substitute the job's Node label and shard number for other jobs.
To reproduce the same assignment, extract the matching `source-timing-input-24`
artifact into `tmp` and use the Node version in `tmp/source-node-version.txt`.

Run-asset retention checks prepare their saved sources once, then copy the
checkpointed database and published files into a new directory for each case.
Each case keeps independent database and file identities while exercising its
own validation, catalog changes, image races and cleanup.

Run `pnpm verify` for complete local verification. CI uses
`pnpm verify --package-checks-only --skip-browser-tests` for its package job.
Separate jobs run source coverage and WASM tests and build the browser harnesses.

Browser verification runs in four capture jobs plus independent application,
restoration and client test jobs. The capture partitions cover every fixed suite
exactly once and refuse missing or skipped tests. Each browser worker runs files
sequentially, with two files running concurrently in each capture job.
Restoration cases are split into three jobs with one browser worker per job. One
build produces the application and both harnesses for all five test jobs.
Browser capture runs alongside that build. The required `browser-e2e` status
requires every capture partition, the build and every browser test job.

To reproduce source shards, use a fresh output directory and run all ten before
merging. The merge requires the same revision, Node version and timing snapshot
for every shard.

```sh
for shard in 1 2 3 4 5 6 7 8 9 10; do
  pnpm test:coverage:shard "$shard" tmp/source-shards
done
pnpm test:coverage:merge tmp/source-shards
```

Run the complete local browser capture gate with `pnpm test:capture:browser`.
To reproduce a CI partition, download `source-timing-input-24` to `tmp` and run
`KOZANE_BROWSER_TIMINGS=tmp/browser-test-timings.json pnpm test:capture:browser 1`.
Use a partition number from 1 to 4. All four jobs use the same browser timing
snapshot. Without that file, the runner estimates costs from file sizes.
Restoration CI jobs add `--fully-parallel` and `--shard=1/3` through
`--shard=3/3` to their Playwright command.

For every driver, retain consumer checks for committed writes, rollback after
callback failure, reads after rollback and subsequent successful writes. Test
commit and rollback failures in the host that owns the driver hooks.
