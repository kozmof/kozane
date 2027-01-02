# Workspace archive performance

Workspace archive export now batches history and run-context reads while
reconstructing each run's prior state. The change follows the
[checkpoint and archive capture improvements](history-capture-performance.md)
in `f3eee5d9`.

## Measurements

The baseline is `f3eee5d9`. Measurements were collected on 2026-12-26 using Node
26.13.1 on Linux. The baseline, an intermediate resolver change and the complete
change ran in separate processes, in that order. Each workload has five samples.
The runs use one Vitest worker, one libuv worker and one Tokio worker. The worker
has a 768 MiB old-space limit and requests garbage collection before each sample.

The following values are medians for complete workspace archive capture,
including content construction and hashing.

| Roots | Before     | Resolver only | Complete change | Statements before → resolver → complete |
| ----- | ---------- | ------------- | --------------- | --------------------------------------- |
| 10    | 711.69 ms  | 367.34 ms     | 294.20 ms       | 862 → 430 → 313                         |
| 30    | 4989.41 ms | 958.68 ms     | 663.62 ms       | 5862 → 990 → 613                        |

The complete change reduced median capture time by about 59% at 10 roots and
87% at 30 roots. Most of the improvement came from batching root reads within
each selection resolution. Batching the archive's root and context reads
produced the additional reduction shown in the final column.

Median read transaction time fell from 677.10 to 266.61 ms at 10 roots and from
4915.77 to 597.44 ms at 30 roots. That timing starts inside the owning callback
and ends after read commit and cleanup. It excludes acquisition wait. Complete
capture time and read time are independent medians.

The unchanged checkpoint and supplied-baseline archive controls used 141 and 161
statements throughout. Their optimized-run medians were about 3–5% higher than
the baseline medians. These measurements establish gains for workspace archive
export rather than those control paths. Every raw sample is retained in the
[observations](benchmarks/workspace-archives-2026-12-26.json).

The source records every root through production capture. The first creates one
namespace and later roots rename it. Each durable version-1 context retains its
prior ordered selection. Original sequences start above JavaScript's safe
integer range. Each workload's content hashes and byte lengths agree across all
samples and all three variants.

Fixture creation and migration are outside the timed samples. Source history
grows between the 10- and 30-root workloads. Samples reuse that source without
writes. Only `Date.now` is fixed for reproducible metadata. Elapsed time and CPU
measurements use real clocks. Statement counts exclude driver-owned begin and
commit statements.

These local core measurements do not establish browser, CLI, physical file
publication or complete CI runtime. Larger histories and roots with more complex
actions still need measurement.

## Implementation

Selection resolution still reads and verifies workspace or recovery authority
and the trusted baseline on each call. Nonempty selections then load distinct
roots together with a fresh schema and record-context observation.
Selected execution order, complete counts, root epoch and root schema checks
remain in place.

Workspace export reads roots in groups using the existing 200-row chunk size.
Within each group, context queries name at most 2,000 execution-set IDs. Contexts
are matched by ID. Missing, duplicate, unexpected or wrongly typed observations
are refused. Identity and digest verification still run for every context.
Version-1 selections and version-2 explicit baselines retain their existing
interpretation.

The exporter retains original sequence order and all requested runs, including
unselected branches. Each version-1 resolution reads live authority again. Parsed
roots and admission results remain confined to that call. Content hashing still
follows successful read completion.

Each prior selection is still reconstructed separately. The change reduces
statement overhead without eliminating repeated parsing and projection work.
Groups can retain more raw and decoded data than the earlier per-root reads.
The limits count roots and parameters rather than bytes. A single root can hold
many actions and execution sets. Peak memory remains unmeasured.

## Verification

The broad native and Node WASM runs each passed 336 checks across five suites.
The native run collected V8 coverage. Expanded mixed-context recovery export
assertions also passed in focused reruns. Repository type checks, lint and
formatting checks also passed.

New cases cover multiple-root resolution, fresh admission after a temporary schema
object appears in the same transaction, and missing or malformed context data on
a later run. Recovery export also checks mixed version-1 and version-2 contexts,
unchanged archived prior states and repeated-root runs in applied order. Existing
branch export and exact content checks remain part of validation.

The benchmark verifies one owning read transaction per sample and refuses writer
access. It checks selected executions, complete originals, archive roots, run
inventory, source counters and namespace text. Browser and full CI verification
remain separate gates.

## Reproduce

Run the same benchmark and sample count on both revisions with other workloads
idle. It loads production source through the repository's Vitest aliases.

```sh
KOZANE_BENCHMARK_ROOTS=10,30 KOZANE_BENCHMARK_WORKSPACE_ROOT_LIMIT=30 KOZANE_BENCHMARK_SAMPLES=5 KOZANE_BENCHMARK_OUTPUT=tmp/performance/workspace-archives.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-history-capture.config.ts --reporter=verbose
```

For the intermediate variant, apply only the changes to
`packages/core/src/actions/workspace-selection.ts`. Preparation commits each
source root and can take longer than the measured reads. Test cleanup removes
temporary databases.
