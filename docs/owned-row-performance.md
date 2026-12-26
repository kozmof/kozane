# Owned row reuse performance

The row codec now reuses rows that it has already copied and deeply frozen.
This reduces repeated parsing while recovery and archive code checks the same
immutable data. The change follows
[workspace selection batching](workspace-selection-batch-performance.md) in
`b8472eba`.

## Measurements

The baseline is `b8472eba`. Measurements were collected on 2026-12-26 with Node
26.13.1 on Linux. Each workload has five samples. Each benchmark variant runs
in a separate Vitest process. Runs use one Vitest worker, one libuv worker and
one Tokio worker. The worker has a 768 MiB old-space limit and requests garbage collection
before each sample. Other benchmarks remain idle during each run.

A wider capture fixture creates 201 namespaces in its first root. Nine later
roots rename one namespace while the other 200 remain unchanged. Complete
capture timings include content construction and hashing.

| Workload                   | Before    | After     | Reduction | SQL statements |
| -------------------------- | --------- | --------- | --------- | -------------- |
| Workspace checkpoint       | 165.79 ms | 156.13 ms | 6%        | 141            |
| Supplied-baseline archives | 604.70 ms | 514.19 ms | 15%       | 161            |
| Workspace archives         | 689.13 ms | 594.13 ms | 14%       | 190            |

Median read transaction time fell from 133.80 to 126.93 ms for the checkpoint,
from 263.86 to 226.06 ms for supplied-baseline archives and from 345.98 to
306.43 ms for workspace archives. Read timing starts inside the owning callback
and ends after successful commit and cleanup. It excludes acquisition wait.
Complete capture time and read time are independent medians.

All SQL counts stayed the same. Every workload's content hashes and byte lengths
match across both revisions and every sample. The benchmark checks one owning
read transaction, refuses writer access and checks that source counters and
namespace text remain unchanged. Sequences begin above JavaScript's safe integer
range. Fixture creation and migration are outside the timed samples. Only
`Date.now` is fixed for metadata. Elapsed time and CPU counters use real clocks.

The original small fixture retains one namespace. It showed little change.
These runs do not establish a useful improvement for small workspace archives.

| Workload                   | Roots | Before    | After     |
| -------------------------- | ----- | --------- | --------- |
| Workspace checkpoint       | 10    | 98.08 ms  | 99.54 ms  |
| Supplied-baseline archives | 10    | 141.85 ms | 139.76 ms |
| Workspace archives         | 10    | 170.17 ms | 171.40 ms |
| Workspace checkpoint       | 30    | 118.53 ms | 113.27 ms |
| Supplied-baseline archives | 30    | 203.10 ms | 197.21 ms |
| Workspace archives         | 30    | 264.43 ms | 262.54 ms |

A separate pure-code benchmark exercises six-column rows containing all five
storage classes, unsafe integers, exact REAL bits and Unicode text. It also
applies 200 ordered updates to a table with 1,000 rows. Preparation, result
serialization and content hashing are outside its timed samples. Each workload
receives one untimed warm-up call.

| Workload                                               | Before    | After    |
| ------------------------------------------------------ | --------- | -------- |
| Parse 2,000 new rows                                   | 9.26 ms   | 10.33 ms |
| Parse 2,000 owned rows ten times                       | 95.29 ms  | 0.66 ms  |
| Compare and encode keys for 2,000 owned rows ten times | 327.81 ms | 39.18 ms |
| Apply 200 updates with one table                       | 8.73 ms   | 8.37 ms  |
| Apply 200 updates with twelve tables                   | 9.93 ms   | 8.05 ms  |

Registering new rows adds overhead. Fresh parsing was about 12% slower, an
increase of about 1 ms for 2,000 rows. Repeated parsing benefits much more than
fresh input processing. The pure-code figures describe those specific workloads
and do not predict complete application speedups.

An earlier experiment also registered every tuple. It increased fresh-row
parsing to 13.22 ms, about 43% above baseline. The final implementation registers
only complete row outputs. The
[raw observations](benchmarks/owned-row-reuse-2026-12-26.json) retain all samples,
read transaction timings, CPU timings, content descriptors and that experiment.

## Implementation

A private `WeakSet` recognizes only deeply frozen rows returned by
`parseTaggedRow` in this module instance. Parsing those exact objects returns
them directly. New inputs still receive full descriptor, column-name, tuple,
Unicode and storage-class checks and an immutable owned copy. Caller-frozen
objects, shallow frozen rows and proxies around owned rows are validated as new
inputs. The requested encoding version is checked before reuse. Standalone
tuple parsing retains its existing copy behavior.

Projection schema, key coverage, before images, database schema and live
authority checks continue at their existing boundaries. The membership set
records no admission result or database observation. It does not strongly retain
rows. Its metadata overhead and peak process memory have not been measured.
Different module instances validate each other's rows again.

The largest measured capture fixture has 201 namespaces and 10 roots. Larger
histories, card-heavy workspaces, browser execution and full CI runtime still
need separate measurements.

## Verification

The native and Node WASM runs each passed 516 checks across nine suites covering
row encoding, projections, shared recovery, retained history, workspace
enrollment, recovery history, archives, checkpoints and history reads. The native
run collected V8 coverage. Repository type checks, lint and formatting passed.
Full CI remains pending.

New tests cover deep ownership, immutable output reuse, fresh observations of
changed caller data, caller-frozen malformed rows, accessor refusal, proxy
validation and encoding-version checks. Projection tests retain complete row,
key and before-image validation for owned inputs.

## Reproduce

Run the capture harness with the same inputs on both revisions. Apply only the
benchmark changes to the baseline revision when measuring the wider fixture.

```sh
KOZANE_BENCHMARK_EXTRA_NAMESPACES=200 KOZANE_BENCHMARK_ROOTS=10 KOZANE_BENCHMARK_WORKSPACE_ROOT_LIMIT=10 KOZANE_BENCHMARK_SAMPLES=5 KOZANE_BENCHMARK_OUTPUT=tmp/performance/owned-rows-wide.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-history-capture.config.ts --reporter=verbose
```

For the small fixture, omit `KOZANE_BENCHMARK_EXTRA_NAMESPACES` and set both the
root list and workspace root limit to `10,30` and `30` respectively.

Run the pure-code harness with the same sample count on both revisions.

```sh
KOZANE_BENCHMARK_SAMPLES=5 KOZANE_BENCHMARK_OUTPUT=tmp/performance/row-codec.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-row-codec.config.ts --reporter=verbose
```
