# Recovery inspection performance

Recovery inspection and activation now validate archived roots in groups. These
checks include roots outside the applied selection. The change follows the
[active recovery history improvement](recovery-history-performance.md) in
`8f1ae48c`.

## Measurements

The baseline is `8f1ae48c`. The optimized results use the changes accompanying
this report. Measurements were collected on 2026-12-26 using Node 26.13.1 on
Linux, with one Vitest worker, one libuv worker and one Tokio worker. The worker
has a 768 MiB old-space limit and requests garbage collection before each sample.
Each workload has five samples. All baseline workloads ran before the optimized
workloads in a separate process.

The following values are elapsed-time medians. Acknowledgements verify an already
installed record and must return `changed: false`.

| Operation                       | 10 roots before → after | 100 roots before → after | Destination statements at 100 roots |
| ------------------------------- | ----------------------- | ------------------------ | ----------------------------------- |
| Inspect materialization         | 160.08 → 69.77 ms       | 1256.94 → 289.60 ms      | 1236 → 48                           |
| Acknowledge materialization     | 323.83 → 144.70 ms      | 2311.69 → 414.81 ms      | 2568 → 192                          |
| Verify activation prerequisites | 226.59 → 141.13 ms      | 1337.25 → 376.01 ms      | 1428 → 240                          |
| Inspect active progress         | 182.37 → 91.65 ms       | 1312.20 → 342.99 ms      | 1267 → 79                           |
| Acknowledge activation          | 251.58 → 161.08 ms      | 1386.27 → 429.48 ms      | 1456 → 268                          |

At 100 roots, median elapsed time fell by about 69–82% across these operations.
The raw observations retain every sample, including slower first inspections in
the baseline and the additional 205-root workload. The measured operations still
parse and hash bundle contents and perform their other authority and projection
checks.

An additional optimized workload runs all five operations over 205 roots. It
checks that the complete selection survives more than one validation group.
There is no corresponding 205-root baseline comparison.

The source records every root through production capture. The first root creates
one namespace and later roots rename it. Each run retains its independently read
before-state. Action sequences begin above JavaScript's safe integer range.
Production capture produces the checkpoint, original archive, run archive,
asset descriptors and bundle index.

Each history size uses a fresh shared-only destination. All roots and runs are
selected in their original order. Samples reuse that destination and verify
exact installation, block and activation descriptors and timestamps after each
operation. They also check the returned selection, acknowledgement status, active
phase, final namespace name and empty capture scope.

Migration, source capture, bundle creation, shared staging and initial history
restoration are outside the timed samples. Initial materialization installation,
blocking and activation are also setup for their respective acknowledgements.
Statement counts cover destination adapter calls and exclude driver-owned begin
and commit statements. The benchmark measures core operations rather than
physical image publication, CLI startup, browser execution or complete CI runtime.

See the [raw observations](benchmarks/recovery-inspection-2026-12-26.json) for each
sample, CPU time and statement count. Other Node versions and larger or more
complex roots need separate measurement.

## Implementation

Five validation paths use the existing internal bulk reader. They validate roots
in groups of at most 200 and discard each group's decoded results before moving
to the next group. An empty root list skips the bulk reader.

Every group checks live schema and record context and parses its complete roots,
including their original actions, execution sets and effects. Each owning read or
write phase repeats validation. Results are not shared across phases or calls.

Archive-root checks remain separate from applied materialization checks. A
baseline-only selection can still require validation of unselected archived
roots. Exact receipt checks, sequence checks, foreign-key checks, projection
verification and protection around host callbacks retain their existing roles.
The shared ledger verifier also uses grouped reads during restoration. Initial
restoration latency was not measured by these workloads.

Grouping can retain more decoded history than the previous per-root loop. The
200-root limit does not bound bytes, actions or execution sets within one root.
Peak memory remains unmeasured.

## Verification

The focused native and Node WASM runs each passed 154 checks across the recovery,
history-reader and capture suites. The native run collected V8 coverage.
Repository and benchmark type checks, lint and repository formatting checks also
passed.

Added cases refuse incomplete execution history on an unselected root during
materialization inspection and installation in both recovery modes. They preserve
the destination and permit a retry after the pending record is removed. Another
case checks active progress with an empty applied selection and deliberately
incomplete unselected history. Its transaction rolls back the test corruption.

Browser and full CI checks remain separate gates.

## Reproduce

Run the same benchmark and sample count on both revisions with other workloads
idle. It loads production source through the repository's Vitest aliases.

```sh
KOZANE_BENCHMARK_ROOTS=10,100 KOZANE_BENCHMARK_SAMPLES=5 KOZANE_BENCHMARK_OUTPUT=tmp/performance/recovery-inspection.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-recovery-inspection.config.ts --reporter=verbose
```

Copy the benchmark and configuration into the baseline checkout before running.
Add `205` to the root list to exercise more than one validation group. Preparation
records every root and builds canonical archives, so it can take longer than the
measured operations. Test cleanup removes temporary databases.
