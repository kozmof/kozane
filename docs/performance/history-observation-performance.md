# History observation performance

Captured writes now compare freshly observed history bytes without sorting and
serializing a complete canonical receipt at every handler boundary. Each boundary
still reads the history tables and the exact first-record sequence again.

## Measurements

The benchmark compares both strategies in the same source revision. The canonical
strategy uses the existing receipt reader and JSON equality. The observation
strategy validates and retains an initial snapshot, then compares each fresh SQL
result against its exact bytes. This compares the receipt work used by capture.
It does not compare complete application revisions.

Each sample includes one initial observation and five comparisons in one read
transaction. Both strategies perform six SQL observations. Snapshot creation and
transaction acquisition are timed. Fixture construction, migration and requested
garbage collection are outside the timed interval. Five sample pairs alternate
strategy order, with other builds and tests idle.

Measurements use Node 26.13.1 on Linux with one Vitest worker. The fixture includes
TEXT with NUL, combining and supplementary characters. It retains the exact
sequence `9007199254740993`. The source starts from `680b63c2` with the changes
accompanying this report.

| Effects | Canonical receipt median | Exact observation median | Reduction |
| ------- | ------------------------ | ------------------------ | --------- |
| 100     | 43.13 ms                 | 39.79 ms                 | 8%        |
| 2,000   | 567.52 ms                | 219.53 ms                | 61%       |
| 6,000   | 1,895.06 ms              | 613.43 ms                | 68%       |

The [raw observations](benchmarks/history-observation-2026-12-29.json) retain every
sample, CPU time and SQL observation count. These measurements cover receipt
verification. They do not establish complete captured-write, browser or CI gains.

## Correctness and memory

The private snapshot records exact captured row bytes by table and multiplicity.
Initial decoding still validates the row encoding. A later comparison accepts
only freshly read identical bytes, independently of row order. Changed bytes,
missing or additional rows and changes to duplicate counts fail comparison.
The snapshot belongs to its owning transaction attempt. It does not reuse an
admission decision or replace the publication writer's canonical receipts.

History loading releases captured SQL records as their decoded rows take over.
It releases each execution-set group while parsing and constructs each attributed
effect object once. Parsed roots and receipt snapshots still grow with history.
These changes reduce temporary allocations without imposing a total memory bound.
Peak heap and native memory remain unmeasured.

## Board updates

Pointer events update movement thresholds immediately. Rendering and hit testing
use the latest pointer once per animation frame. Mouse release flushes a pending
move before persistence, and unmount cancels pending frames. Image cards request
lazy loading and asynchronous decoding. Cards outside the viewport remain mounted.

Focused native capture/history and board/materialization suites passed. The four
portable history suites passed 123 checks on SQLite WASM. Regression cases cover
changed and restored history in one transaction, reordered observations, exact
text, duplicate counts, invalid UTF-8, short drags and pending-frame cleanup.
Core compilation, Svelte checking, lint, formatting, browser bundles and client
SSR/hydration checks passed. Real-browser frame times and full CI remain separate
measurements.

## Reproduce

Run the comparison with other workloads idle.

```sh
NODE_OPTIONS=--v8-pool-size=4 UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 \
RAYON_NUM_THREADS=1 TMPDIR="$PWD/tmp" KOZANE_BENCHMARK_SAMPLES=5 \
KOZANE_BENCHMARK_OUTPUT=tmp/history-observation-results.json \
node node_modules/vitest/vitest.mjs run \
  --config scripts/benchmark-history-observation.config.ts --maxWorkers=1
```

Set `KOZANE_BENCHMARK_EFFECTS` to change the comma-separated effect counts.
