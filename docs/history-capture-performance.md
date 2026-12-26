# History capture performance

Checkpoint and archive capture now load roots together through the existing
internal bulk reader. The change follows the [recovery inspection improvements](recovery-inspection-performance.md)
in `5c307f81`.

## Measurements

The baseline is `5c307f81`. The optimized results use the changes accompanying
this report. Measurements were collected on 2026-12-26 using Node 26.13.1 on
Linux with one Vitest worker, one libuv worker and one Tokio worker. The worker
has a 768 MiB old-space limit and requests garbage collection before each sample.
Each workload has five samples. All baseline workloads ran before the optimized
workloads in a separate process.

The table shows independent medians for complete capture time and read transaction
time. Complete capture includes constructing and hashing the returned contents.
Read timing starts inside the owning callback and ends after commit and cleanup.
It excludes the wait to acquire the transaction.

| Workload                         | Roots | Complete time before → after | Read time before → after | Adapter statements before → after |
| -------------------------------- | ----- | ---------------------------- | ------------------------ | --------------------------------- |
| Workspace checkpoint             | 10    | 183.26 → 97.39 ms            | 176.40 → 91.95 ms        | 249 → 141                         |
| Archives with supplied baselines | 10    | 321.46 → 138.99 ms           | 289.56 → 112.09 ms       | 377 → 161                         |
| Workspace archive control        | 10    | 876.91 → 714.09 ms           | 845.56 → 677.87 ms       | 1078 → 862                        |
| Workspace checkpoint             | 100   | 1132.88 → 159.28 ms          | 1076.71 → 133.64 ms      | 1329 → 141                        |
| Archives with supplied baselines | 100   | 2279.08 → 380.15 ms          | 2059.37 → 200.11 ms      | 2537 → 161                        |

At 100 roots, complete checkpoint capture was about 86% faster and archive capture with supplied
baselines was about 83% faster. The workspace archive control improved by
about 19%. It still retrieves run contexts separately and resolves their stored
version-1 materialization prefixes. That path needs further work and measurement
at larger sizes.

Every workload preserves its own content hashes and byte lengths across all
samples and both revisions. Checkpoint capture compares four descriptors and
archive capture compares six. The two archive workloads
use different baseline IDs for runs, so their run archives have different descriptors.

The source records every root through production capture. The first creates one
namespace and later roots rename it. Original sequences start above JavaScript's
safe integer range. The archive callback receives independently observed prior states. The workspace control obtains its contexts from durable storage.

Fixture construction and migration are outside the timed samples. Source history
grows between the 10- and 100-root workloads. Samples reuse that source without
writes. Only `Date.now` is fixed to make metadata reproducible. Elapsed time and
CPU measurements use real clocks. Statement counts exclude driver-owned begin
and commit statements.

See the [raw observations](benchmarks/history-capture-2026-12-26.json) for every
sample, CPU time and content descriptor. These core operation timings do not
establish physical file publication, CLI, browser or complete CI runtime.

## Implementation

Both capture readers retain their admission checks around the selection callback.
The bulk reader makes a fresh schema and record-context observation, deduplicates
root IDs and validates complete original actions, executions and effects. Empty
selections skip the bulk read.

Selected effect sets stay in the host's materialization order. Originals are
emitted once per root and retain global integer sequence order. Root epoch and
schema checks, selected counts, original-parent checks and agreement with live
shared rows remain in place.

Archive capture still validates the broader original inventory and independent
run contexts. The nested checkpoint capture reads its selected roots again in
the same owning snapshot. Neither capture reuses root data across validation
phases. Content hashes still start after successful read commit and cleanup.

Both functions retain parsed roots and captured contents. Bulk reads also hold
raw records while parsing a batch. Total memory still grows with selected history
and peak memory remains unmeasured.

## Verification

The focused native and Node WASM runs each passed 259 checks across checkpoint,
archive, history-reader and workspace-enrollment suites. The native run collected
V8 coverage. Repository and benchmark type checks, lint and repository formatting
checks also passed. The added
case preserves interleaved runs and alternative valid run orders while emitting
each root's originals once in global sequence order.

The benchmark checks selected execution order, complete originals, unsafe
sequence integers, archive inventory and one owning read transaction per sample.
Its adapter refuses writer access. Source counters and namespace text remain
unchanged. Browser and full CI verification remain separate gates.

## Reproduce

Run the same benchmark and sample count on both revisions with other workloads
idle. It loads production source through the repository's Vitest aliases.

```sh
KOZANE_BENCHMARK_ROOTS=10,100 KOZANE_BENCHMARK_SAMPLES=5 KOZANE_BENCHMARK_OUTPUT=tmp/performance/history-capture.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-history-capture.config.ts --reporter=verbose
```

Copy the benchmark and configuration into the baseline checkout before running.
Workspace archive controls run only up to ten roots by default. Set
`KOZANE_BENCHMARK_WORKSPACE_ROOT_LIMIT` to change that limit. Preparation commits
every source root and can take longer than the measured reads. Test cleanup
removes temporary databases.
