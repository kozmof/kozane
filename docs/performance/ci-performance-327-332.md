# CI performance between runs 327 and 332

Run 332 is slower across several kinds of work. Repeated recovery source preparation
accounts for a measured local regression. The reported Node worker exit remains
unclassified because its signal, exit code and resource record were not supplied.

## Compared revisions

The user identified run 327 as `be6988f8` and run 332 as `b30ba366`. The job durations
below come from the user's GitHub Actions log excerpts. Run 332 failed, so its job
times do not establish the duration of a complete passing run. Queue times and
per-suite CI artifacts were unavailable from this workspace. The `node` matrix
label can resolve to different Node releases between runs. The local comparison
holds Node fixed.

| Work                                                     | Run 327  | Run 332  | Change |
| -------------------------------------------------------- | -------- | -------- | ------ |
| WASM on Node 24                                          | 13m 09s  | 17m 47s  | +35.2% |
| WASM on the `node` matrix entry                          | 12m 15s  | 20m 16s  | +65.4% |
| Source on Node 24, seven matched completed jobs combined | 123m 47s | 191m 40s | +54.8% |
| Source on `node`, seven matched completed jobs combined  | 113m 20s | 174m 32s | +54.0% |
| Four browser capture jobs combined                       | 39m 28s  | 47m 03s  | +19.2% |
| Browser build                                            | 1m 36s   | 2m 36s   | +62.5% |

The source totals exclude shard 6 on Node 24 and shard 2 on `node` from both runs
because those jobs failed in run 332. They sum runner time across the remaining
jobs. They are not workflow elapsed times. Shard assignments can change between
runs, so these are comparisons of completed job groups rather than identical
per-shard workloads. Early failures may also have reduced overlapping work on the
runners. The unsharded WASM increase shows that redistribution alone cannot explain
the slowdown. The cleanup also changed capture fixtures and the test inventory.
These job totals combine changes in workload and execution cost.

## Local reproduction

The same two validation-factory refusal cases passed at both exact revisions on
Node 26.13.1 with the installed dependencies. Neither the lockfile, dependency
versions nor source-test configuration changed between the revisions. The older
snapshot used its own compiled core and tracked sources. A generated Svelte
TypeScript configuration supplied the normal local test setup.

| Covered cases, one worker                                   | Run 327 revision | Run 332 revision | With source preparation reuse |
| ----------------------------------------------------------- | ---------------- | ---------------- | ----------------------------- |
| Source and destination validation-factory refusals combined | 20.50s           | 39.72s           | 20.24s                        |
| Block-commit activation recovery alone                      | Not measured     | 38.54s           | 37.45s                        |

These are single local measurements, including fixture hooks in the reported suite
duration. They establish neither a CI speedup nor a Node 24 or Node 27 result.
The isolated activation measurement includes the initial publication in both runs.
Most of the reuse benefit appears when later cases use their independent source
copies. In the optimized refusal run, the first case took 19.80s including setup
and the second took 0.39s.

Persistent capture first appeared in `65036617`. It enlarged the canonical schema
from 217 to 261 objects and from 47,092 to 127,908 SQL tokens. Recovery validates
that schema repeatedly. A separate warm native schema-reading probe using 60
samples measured the schema-48 read and comparison at medians of 5.05ms and 1.53ms.
The schema-49 medians were 6.10ms and 3.72ms. This probe used a raw native connection
without coverage and is separate from the covered integration timings. The larger
schema adds measurable work, but those numbers do not attribute every CI increase
to schema validation.

## Fixture change

The six recovery-staging suites now prepare their shared source through production
registration and publication once per suite. They retain separate published and
unpublished templates. Each case copies the selected database and files, opens its
own source connection and creates a fresh destination. Database snapshots use
`VACUUM INTO` so they include committed data independently of WAL state. Data and
image buffers are copied too.

The one-time publication uses a 120-second setup hook. The default 30-second test
budget and existing per-case budgets remain in place. Every case still invokes
production staging, validation or activation. Source mutation, missing-file,
identity, process-death and commit-failure assertions continue to inspect the
case's own files and databases. Validation handles used only during template
publication close before case execution.

The source and destination refusal tests still reject aliased validation databases.
The worker exit remains a failure requiring diagnosis if it recurs. No retry or
error suppression admits it as a pass. Full workflow timing and the 15-minute
target require a complete CI rerun.

## Verification

The complete reported validation and activation suites passed all 41 cases with
V8 coverage and two workers on Node 26.13.1. Both worker exits were expected, and
the diagnostics recorded no pending tests or unhandled errors. The validation
factory refusal cases took 0.39s and 0.41s after the shared setup in that run.
Five additional covered cases passed across the other four staging suites. They
check source-copy isolation, complete staging, progress inspection, CLI activation
retries and capture recovery after process death. Type checking and lint passed.
The Node 27 crash remains unclassified because this environment runs a different
Node version and has no original crash signal or resource record.

## Subsequent archive-image failure

The subsequent user-reported 44-minute CI run timed out in the archive-image suite.
The [schema inspection follow-up](schema-inspection-performance.md) records the
validation-copy and production schema changes made after that failure. The earlier
measurements above remain tied to their stated revisions.

## Repeat the checks

Build each revision's core package before the schema probe. Supply the two checkout
roots to use their compiled implementations with one installed native driver.

```sh
node scripts/benchmarks/schema-inspection.benchmark.mjs /path/to/run-327 /path/to/run-332
```

The probe prepares the schema from each revision's own migrations, requires its
canonical comparison to pass, discards five warmup samples and reports the median
of the following 60 reads and comparisons. It does not validate row payloads or
represent a full recovery operation.

Run the reported suites with coverage and worker diagnostics from the checkout
under test.

```sh
KOZANE_SOURCE_DIAGNOSTICS=/tmp/staging-workers.ndjson \
  pnpm exec vitest run --config vitest.source-shard.config.ts \
  --maxWorkers=2 --coverage --reporter=default \
  --reporter=./scripts/source-worker-diagnostics.mjs \
  packages/kozane/src/lib/server/action-history-recovery-staging-validation.test.ts \
  packages/kozane/src/lib/server/action-history-recovery-staging-activation.test.ts
```

For the refusal measurement, use one worker, select only the validation suite and
add `--testNamePattern 'refuses the .* database as the validation factory result'`.
Compare repeated measurements with the same Node version, dependencies, coverage
configuration and available CPU. Retain the complete worker diagnostics when a
process exits unexpectedly.
