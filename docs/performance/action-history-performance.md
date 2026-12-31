# Action history performance

Projection updates now copy only tables changed by an effect set. Materialization
verification loads retained roots and their execution sets in bounded batches.
Each call checks the live schema and record context and parses every loaded root.
Capture keeps its checks before and after handlers and publication.

Later work lets consecutive writes on one connection reuse verified history. See
[operation latency](operation-latency-performance.md) for current request times.

## Local measurements

The baseline uses production code from `fb6b59fe`. The optimized measurements use
the changes accompanying this report. Both runs used Node 26.13.1 on Linux in the
same workspace, with one libuv worker and one Tokio worker. These are medians of
three samples. No build or test process ran alongside the measurements.

| Workload                             | Before     | After     | Time reduction | Adapter statements before → after |
| ------------------------------------ | ---------- | --------- | -------------- | --------------------------------- |
| Sparse projection replay, 12 tables  | 70.95 ms   | 9.12 ms   | 87.1%          | 0 → 0                             |
| Projection replay, one-table control | 9.95 ms    | 8.69 ms   | 12.6%          | 0 → 0                             |
| Materialization read, 10 roots       | 122.00 ms  | 33.19 ms  | 72.8%          | 167 → 59                          |
| Captured edit, 10–12 prior roots     | 413.81 ms  | 209.23 ms | 49.4%          | 829–877 → 601                     |
| Materialization read, 100 roots      | 1010.04 ms | 55.34 ms  | 94.5%          | 1247 → 59                         |
| Captured edit, 100–102 prior roots   | 2322.10 ms | 385.27 ms | 83.4%          | 2989–3037 → 601                   |

The projection workload has 1,000 rows per table and applies 200 single-row effect
sets to one table. The one-table control has overlapping sample ranges, so its
median difference may reflect normal variation. The database workload uses real native SQLite, production
migrations, enrollment, capture, publication and materialization verification.
Each root creates or renames one namespace through `runActionGroup`. Each captured
edit sample commits another root. Fixture creation and migration are outside the
timed samples. Statement counts cover adapter `execute` and `batch` calls and
exclude driver-owned transaction begin and commit statements. CPU time and each
sample are retained in the [raw observations](benchmarks/action-history-2026-12-21.json).

These measurements cover core operations. They do not measure HTTP handling,
managed-host filesystem checks, CLI startup, browser execution or complete CI
runtime. The sparse projection workload gives untouched tables equal row counts.
Production workspaces can have a different distribution. Retained history is
still fully read and reconstructed, so its size still affects runtime and memory.
Bulk loading holds a batch of raw records while parsing roots. Peak memory for
large histories has not been measured. Larger histories and both CI Node
configurations need further measurement.

## Verification

Focused native verification passed 438 checks across nine suites with V8
coverage. The eight portable suites passed 383 checks on Node WASM. These cover
capture, enrollment, history reading and publication, checkpoints, archives,
restoration and projection immutability. The new bulk-reader checks preserve
large sequence integers, requested order, missing-root results and child-ID
refusal. They also check parameter limits and fresh admission after context and
history changes in the same transaction.

Browser verification remains for CI because Chromium is unavailable in the local
environment. These focused runs do not replace the complete CI gates.

## Reproduce

Build the core package, then run the benchmark from the repository root. Run the
same command and sample count on both revisions and keep other workloads idle.
Copy the same benchmark script into the baseline checkout before building it.

```sh
pnpm build:core
UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 node --expose-gc --v8-pool-size=1 --import tsx scripts/benchmark-action-history.ts --roots=10,100 --samples=3 --output=tmp/performance/history.json
```

The [benchmark](../../scripts/benchmark-action-history.ts) creates and removes its own
temporary database. It checks projection immutability and final values and
verifies each materialization selection. Add `1000` to `--roots` for a larger
history. Preparation commits every root through production capture, so preparing
large histories can take much longer than the measured reads.

The benchmark defaults to five samples and histories of 10 and 100 roots. It uses
the built core modules so the native adapter and readers share one core instance.
Rebuild after changing production code. Benchmark output is optional and is
written only when `--output` is supplied.
