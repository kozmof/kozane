# Production operation performance

Receipt verification, restoration and inventory repair now use fewer database
statements. Image installation prepares bounded source bytes before its final
write transaction. These changes follow the [history-read and projection improvements](action-history-performance.md)
in `08bfa68c`.

## Measurements

The baseline is `08bfa68c`. The optimized results use the changes accompanying
this report. Measurements use Node 26.13.1 on Linux with one libuv worker and one
Tokio worker. Fixture preparation and migration are outside the timed samples.
Each run includes CPU time, statement counts and correctness checks.

The following medians use three samples per workload, collected on 2026-12-21.
Each captured-edit sample commits another root. Each restoration and repair
sample starts with an independent database.

| Workload                           | Before     | After      | Adapter statements before → after |
| ---------------------------------- | ---------- | ---------- | --------------------------------- |
| Captured edit, 10–12 prior roots   | 218.70 ms  | 187.12 ms  | 601 → 480                         |
| Captured edit, 100–102 prior roots | 411.35 ms  | 278.53 ms  | 601 → 480                         |
| Restore 1,000 cards                | 315.04 ms  | 141.16 ms  | 1023 → 30                         |
| Restore 10,000 cards               | 3093.79 ms | 1322.10 ms | 10023 → 89                        |
| Repair 100 overlapping inventories | 104.86 ms  | 98.83 ms   | 1521 → 1422                       |
| Check 1,000 clean inventories      | 110.05 ms  | 55.30 ms   | 1021 → 22                         |

Both inventory workloads have eight cards per inventory. The overlapping case
requires placement writes, which account for most of its remaining statements.
Statement counts exclude driver-owned transaction begin and commit statements.
The smaller timing changes have overlapping sample ranges.

## Receipt verification

History receipts combine five table reads into one statement. Workspace receipts
read live column metadata together, then combine table and baseline-owner reads.
Each verification boundary still observes the database again.

A transaction-scoped cache reuses only the pure encoding of identical observed
row bytes. It stores up to 4,096 entries and 4 MiB of string data. Changed bytes
are decoded and validated again. Cache hits require exact equality with bytes just
read from the database. Receipt batching alone reduced statement count without a
clear runtime gain. The bounded encoding cache produced the reported improvement.

The cache budget excludes object overhead and does not bound total transaction
memory. Large-history peak memory still needs measurement.

## Restoration and inventory repair

Restoration uses multi-row inserts in dependency order. Each batch has at most
200 rows and 2,000 parameters. The parameter budget counts the actual expressions,
including the three parameters needed for a nonzero REAL value. Exact integer,
REAL, text and blob encoding and final read-back verification remain in place.

Inventory repair reads stored-card footprints once and groups them by inventory.
It keeps the existing inventory order, repair algorithm, slot-clearing sequence
and glue cleanup. Empty inventories and inventories in other namespaces remain
part of the workspace-wide repair.
In this batch, repair holds all stored-card footprints while planning. The
[inventory repair follow-up](inventory-repair-performance.md) measures that
memory cost and introduces grouped reads for larger workspaces.

## Image publication

On a new committed destination reservation, installation reads up to 8 MiB of
source bytes before reacquiring the destination writer lock. Larger images use
the existing reads inside the transaction. Retries keep their lazy reads.
Temporary-file creation, sync, linking, exact file checks, owner checks and final
retention stay under the writer lock.

The complete ten-image installation fixture had these three-sample medians.

| Measurement                     | Before     | After      |
| ------------------------------- | ---------- | ---------- |
| Total installation              | 2056.31 ms | 2095.01 ms |
| Longest destination write phase | 64.04 ms   | 56.46 ms   |

The optimized run included a 336 ms write-phase outlier. These samples do not
establish an overall installation speedup.

A separate comparison on 2026-12-26 isolates source preparation from bundle
loading. It alternates the order of both strategies over five pairs. Each sample
publishes eight 1 MiB files under an already committed reservation, using the same
production publisher, owner checks and retention code.

| Measurement              | Source reads inside transaction | Source reads prepared first |
| ------------------------ | ------------------------------- | --------------------------- |
| Total publication median | 90.51 ms                        | 87.58 ms                    |
| Writer median            | 89.70 ms                        | 72.34 ms                    |

Writer timing starts after transaction acquisition and ends after commit and
cleanup. Preparation is included in total time. The measured benefit is shorter
writer occupancy. Total publication sample ranges overlap.

See the [raw observations](benchmarks/production-operations-2026-12-26.json) for
every sample, including the outlier. Browser, other Node versions, large-history
memory and complete CI runtime need separate measurement.

## Verification

Focused checks passed 678 distinct native tests across 14 suites and 559 tests
across 11 Node WASM suites. The broad native run collected V8 coverage. Corrected
fixture assertions and the added adapter-index check passed in focused reruns.
The cases cover live receipt changes, large integer adapter results, exact
multi-batch restoration and rollback after a later batch fails.

Image checks cover a second writer during preparation, corruption of prepared
bytes, owner release before publication, failed reservation and final commits,
interrupted file work, cleanup serialization and explicit retries. Browser and
full CI verification remain separate gates.

## Reproduce

Build core before running the standalone benchmarks. Use the same scripts and
sample counts on both revisions and keep other workloads idle. Copy the new
scripts into a baseline checkout when comparing against `08bfa68c`.

```sh
pnpm build:core
UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 node --expose-gc --v8-pool-size=1 --import tsx scripts/benchmark-action-history.ts --roots=10,100 --samples=3 --output=tmp/performance/history.json
UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 node --expose-gc --v8-pool-size=1 --import tsx scripts/benchmark-recovery-operations.ts --samples=3 --output=tmp/performance/operations.json
KOZANE_BENCHMARK_SAMPLES=3 KOZANE_BENCHMARK_OUTPUT=tmp/performance/images.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-recovery-images.config.ts
KOZANE_BENCHMARK_SAMPLES=5 KOZANE_BENCHMARK_OUTPUT=tmp/performance/publication.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 node --expose-gc --v8-pool-size=1 --import tsx scripts/benchmark-image-publication.ts
```

The image integration benchmark uses the existing canonical recovery fixture and
excludes fixture creation and destination staging. The paired publisher benchmark
uses the current publisher for both strategies, passing prepared bytes only in
the prepared case. Each benchmark removes its own temporary files and databases.
