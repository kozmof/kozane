# CI bundle fixture preparation

The source shard log supplied on 2026-12-29 identifies repeated bundle preparation
as a useful optimization target. This change reuses prepared source evidence in
two test suites. Each case still operates on independent files and SQL connections.

## Reported CI timings

The supplied source shard passed all 40 suites and 968 tests in 2317.75 seconds.
`recovery-bundle.test.ts` took 2310.657 seconds across 104 cases. A single suite
therefore occupied almost the whole shard. Redistributing other files cannot
remove that lower bound. `retained-recovery-asset-payload.test.ts` took 703.574
seconds across 91 cases in the same run.

The separate supplied WASM log passed all 88 suites and 3542 tests in 1488.02
seconds. Its cumulative suite time was 5538.51 seconds across four workers.
`recovery-action-history.test.ts` took 439.300 seconds. The source fixture change
described here does not change that WASM workload.

The run URL, commit and resolved Node release were not supplied with these logs.
These observations identify expensive files. They do not establish a regression
against a particular revision or the cause of every slow CI job.

## Local comparison

Measurements use Node 26.13.1, one Vitest worker, V8 coverage, one libuv worker
and one Tokio worker. Temporary files use the workspace's `tmp/receipt-checks`
directory. The baseline is `54ffa2dc`. The comparison uses the changes
accompanying this report. Before and after runs execute the same selected tests
in separate processes. The compared interval starts when Vitest's JSON reporter
starts and ends when the final selected test finishes. It includes collection,
imports and cold fixture preparation. It excludes final coverage processing and
cleanup after the last test. This includes the bundle preparation that now runs
in a suite hook before the first test.

| Covered workload                                                     | Before    | After    |
| -------------------------------------------------------------------- | --------- | -------- |
| Bundle publication and nine read-limit refusals, 10 cases            | 148.213 s | 37.983 s |
| Retained-manifest publication and seven read-limit refusals, 8 cases | 53.214 s  | 29.594 s |

These single comparisons reduced the elapsed intervals by 74.4% and 44.4%.
The [raw observations](benchmarks/ci-bundle-fixtures-2026-12-29.json) retain every
selected case and its reported duration. Most of the
benefit appears in later refusal cases, which no longer repeat source publication.
Each process still prepares its source and verifies real physical images, SQL
receipts and saved bytes. These measurements are not a complete CI
run or a measurement of another Node release.

## Fixture ownership

Each suite constructs the common source once using the existing production
registration and payload publication calls. A `VACUUM INTO` snapshot records its
committed database state independently of WAL files. The fixture copies its saved
payloads and image bytes into a private template directory.

Later cases copy the template into fresh working directories. Copies use separate
files, rather than hard links. Each case opens its own database and repeats normal
migration admission. Metadata is cloned as well. File corruption, SQL changes,
symlinks, interrupted writes and failed commits remain local to their case.
Validation databases allocated during template preparation are closed before
case execution. Suite cleanup removes the template.

Every existing assertion and test case remains. The optimized setup ends before
the operation under test, so each case still invokes bundle or retained-manifest
publication, loading or refusal itself. The tests for saving the prerequisite
payloads remain in their own suites.

## Verification

Both complete suites passed all 195 existing cases with V8 coverage and two
workers. Vitest reported 557.19 seconds for that run. This is an optimized-only
verification run, not a comparison with the CI host.

An initial combined run exceeded the 60-second setup hook during cold bundle
preparation. That preparation now runs in its own `beforeAll` hook with a
120-second budget. Each case retains the existing 60-second setup and 30-second
operation limits. The complete rerun passed without retries.

The documentation and security checks passed all 59 cases. Type checking, lint,
repository formatting, local links and anchors, and corpus retention also passed.
The 11 historical benchmark files retain their original bytes after relocation.
Full CI timing and the 15-minute workflow target remain unverified.

## Repeat the comparison

Run the same selection from each revision with other workloads idle.

```sh
mkdir -p tmp/receipt-checks
NODE_OPTIONS=--v8-pool-size=4 UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 \
  RAYON_NUM_THREADS=1 TMPDIR="$PWD/tmp/receipt-checks" \
  node node_modules/vitest/vitest.mjs run \
  --config vitest.source.config.ts --maxWorkers=1 --coverage \
  --coverage.thresholds.lines=0 --coverage.thresholds.functions=0 \
  --coverage.thresholds.branches=0 --coverage.thresholds.statements=0 \
  --reporter=json --outputFile=tmp/bundle-timing.json \
  packages/kozane/src/lib/server/recovery-bundle.test.ts \
  --testNamePattern 'publishes only after|refuses .*MaxBytes below|refuses maxBytes below'
```

For the retained-manifest comparison, select
`packages/kozane/src/lib/server/retained-recovery-asset-payload.test.ts` and use
`publishes canonical per-run|enforces independent .*MaxBytes|enforces independent maxBytes`.
The focused command disables global thresholds for its partial coverage report.
Full CI continues to enforce the aggregate coverage gate and
complete test inventories.

Read the interval from the report after the process finishes.

```sh
node --input-type=module -e 'import fs from "node:fs"; const report = JSON.parse(fs.readFileSync("tmp/bundle-timing.json")); const suite = report.testResults.find(suite => suite.name.endsWith("/recovery-bundle.test.ts")); console.log(suite.endTime - report.startTime);'
```
