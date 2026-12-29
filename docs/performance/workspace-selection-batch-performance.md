# Workspace selection batch performance

Workspace archive capture now resolves prior selections in groups of at most 16. Each group reads fresh authority and history once, then validates and
reconstructs every selection independently. This follows the
[workspace archive improvements](workspace-archive-performance.md) in `48b6483f`.

## Measurements

The baseline is `48b6483f`. Measurements were collected on 2026-12-26 using Node
26.13.1 on Linux. Baseline and optimized variants ran in separate processes, in
that order. Each workload has five samples. The runs use one Vitest worker, one
libuv worker and one Tokio worker. The worker has a 768 MiB old-space limit and
requests garbage collection before each sample.

These medians include complete workspace archive capture, content construction
and hashing.

| Roots | Before    | After     | SQL statements before → after |
| ----- | --------- | --------- | ----------------------------- |
| 10    | 268.86 ms | 174.17 ms | 313 → 190                     |
| 30    | 671.73 ms | 265.80 ms | 613 → 205                     |

Median capture time fell by about 35% at 10 roots and 60% at 30 roots. Median
read transaction time fell from 242.57 to 147.96 ms at 10 roots and from 608.99 to
203.31 ms at 30 roots. Read timing starts inside the owning callback and ends
after successful read commit and cleanup. It excludes acquisition wait. Complete
capture time and read time are independent medians.

The unchanged control paths retained their SQL counts and had complete-capture
medians within about 1.1% of their baseline values.

| Control                    | Roots | Before    | After     | SQL statements |
| -------------------------- | ----- | --------- | --------- | -------------- |
| Workspace checkpoint       | 10    | 98.43 ms  | 98.06 ms  | 141            |
| Supplied-baseline archives | 10    | 142.04 ms | 141.16 ms | 161            |
| Workspace checkpoint       | 30    | 113.64 ms | 112.38 ms | 141            |
| Supplied-baseline archives | 30    | 198.33 ms | 197.72 ms | 161            |

Every workload's content hashes and byte lengths match across both revisions and
all samples. The [raw observations](benchmarks/workspace-selection-batches-2026-12-26.json)
retain elapsed time, CPU time, SQL counts, read time and content descriptors.
Compare these fresh runs with each other rather than combining timings from
previous reports.

The source records every root through production capture. The first creates a
namespace and later roots rename it. Durable version-1 contexts retain each
run's prior ordered selection. Original sequences start above JavaScript's safe
integer range. Fixture creation and migration are outside the timed samples.
The source grows between the 10- and 30-root workloads. Samples reuse it without
writes. Only `Date.now` is fixed for reproducible metadata. Elapsed time and CPU
counters use real clocks. Statement counts exclude driver-owned begin and commit
statements.

## Implementation

The internal batch resolver owns all selection inputs before its first SQL
operation. It refuses more than 16 selections and rejects accessor or sparse
arrays. Each invocation reads current workspace or recovery authority and the
trusted baseline. It verifies every selection's baseline, then loads the union
of requested roots with a fresh schema and record-context observation. Every
selection retains its own ordered reconstruction and complete execution checks.
The standalone resolver uses a batch of one and still reads fresh authority on
every call. No admission result or parsed history is retained between calls.

The exporter keeps its existing 200-root groups and context queries naming at
most 2,000 execution-set IDs. Within each root group, it parses and verifies
contexts in groups of at most 16 before resolving their version-1 selections.
Version-2 contexts retain their explicit baselines. Mixed context versions keep
the original run order. Every context still receives digest and identity checks.
Payload construction and hashing follow successful read completion.

Each prior state is still reconstructed independently. The change reduces
repeated SQL reads without eliminating repeated projection work. Groups can
retain more owned selections and parsed roots at once. Count limits do not bound
bytes, and a single root can contain many actions or executions. Peak memory
was not measured. Larger histories, more complex actions, browser execution and
complete CI runtime remain separate measurements.

## Verification

The native and Node WASM runs each passed 338 checks across five suites covering
workspace enrollment, recovery history, archives, checkpoints and history reads.
The native run collected V8 coverage. Repository type checks, lint and formatting
checks passed. Full CI remains pending.

The benchmark verifies one owning read transaction per sample and refuses writer
access. It checks selected executions, complete originals, archive roots, run
inventory, source counters and namespace text. New tests cover input ownership
before SQL, repeated and distinct prefix order, invalid later selections, batch
limits, accessor rejection and fresh admission between resolver calls. Existing
mixed-version recovery export tests check archived prior states and run order.

## Reproduce

Run the same command on both revisions with other workloads idle. It loads
production source through the repository's Vitest aliases.

```sh
KOZANE_BENCHMARK_ROOTS=10,30 KOZANE_BENCHMARK_WORKSPACE_ROOT_LIMIT=30 KOZANE_BENCHMARK_SAMPLES=5 KOZANE_BENCHMARK_OUTPUT=tmp/performance/workspace-selection-batches.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-history-capture.config.ts --reporter=verbose
```

Source preparation commits each root and can take longer than the measured
reads. Test cleanup removes temporary databases.
