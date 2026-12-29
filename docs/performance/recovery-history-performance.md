# Recovery history performance

Recovered workspaces now load selected history roots together during verification.
The change extends the [ordinary workspace history improvement](action-history-performance.md)
to recovery epochs. Captured writes keep their verification before and after
handlers and publication.

## Measurements

The baseline is `a9b6fba6`. The optimized results use the changes accompanying
this report. Measurements were collected on 2026-12-26 using Node 26.13.1 on Linux.
Both runs use one Vitest worker, one libuv worker and one Tokio worker. Each
workload has five samples. All baseline workloads ran before the optimized run.
The worker has a 768 MiB old-space limit and requests garbage collection before
each sample.

| Workload                                   | Before     | After     | Time reduction | Adapter statements before → after |
| ------------------------------------------ | ---------- | --------- | -------------- | --------------------------------- |
| Verify recovery, 10 selected roots         | 121.29 ms  | 31.72 ms  | 73.8%          | 150 → 42                          |
| Capture edit, 10–14 prior selected roots   | 428.42 ms  | 200.30 ms | 53.2%          | 663–759 → 435                     |
| Verify recovery, 100 selected roots        | 1029.72 ms | 77.89 ms  | 92.4%          | 1230 → 42                         |
| Capture edit, 100–104 prior selected roots | 2347.80 ms | 340.89 ms | 85.5%          | 2823–2919 → 435                   |

The fixture stages a canonical shared-only recovery bundle, restores its history,
installs its materialization and activates the receiving epoch. The initial
selection contains only a baseline, while archived roots remain retained. Each
new root updates one card through production capture. Every captured-edit sample
commits another root.

Fixture construction, migration, staging, activation and preparation of the
selected history are outside the timed samples. Verification checks the returned
root count and applied order. After each workload pair, the benchmark checks the
final card text, complete selection and empty capture scope. Statement counts
exclude driver-owned transaction begin and commit statements. CPU time and every
sample are retained in the [raw observations](benchmarks/recovery-history-2026-12-26.json).

These measurements cover core verification and captured writes. They do not
establish HTTP, CLI, physical image installation, browser or complete CI runtime.
Other Node versions and larger histories need separate measurement.

## Implementation

Verification validates all materialization positions and identities, then uses
the existing internal bulk reader for their roots. That reader deduplicates root
IDs, checks live schema and record context, and parses every original action,
execution set and effect for those roots. Its queries use the existing parameter
limits.

The verifier selects each effect set in applied order, including interleaved runs
of the same root. It still checks root epoch and schema, the original selection
prefix and exact agreement between the reconstructed projection and live shared
rows. Empty selections skip the bulk read.

The calls share the owning transaction snapshot. Each verification reads live
authority again. No admission or root data is reused across verification calls.
The measured statement counts stay constant between 10 and 100 roots. Larger
histories and roots with many execution sets require additional query batches.

All selected history is still parsed and reconstructed. The implementation keeps
parsed roots and a batch of raw rows in memory. It does not impose a total memory
bound, and large-history peak memory remains unmeasured.

## Verification

The focused native and Node WASM runs each passed 151 checks across the recovery,
history-reader and capture suites. The native run collected V8 coverage. Repository
and benchmark type checks, lint and repository formatting checks also passed.

The added integration case preserves nonlexical applied order across two new
roots and a later run of the first root. It checks that a second verification in
the same transaction refuses a newly created temporary schema object, succeeds
after that object is removed and leaves retained state unchanged. The next
checkpoint preserves the same applied order.

Browser and full CI verification remain separate gates.

## Reproduce

Run the same benchmark and sample count on both revisions with other workloads
idle. The benchmark loads production source through the repository's Vitest
aliases. Rebuilding core is unnecessary for this benchmark.

```sh
KOZANE_BENCHMARK_ROOTS=10,100 KOZANE_BENCHMARK_SAMPLES=5 KOZANE_BENCHMARK_OUTPUT=tmp/performance/recovery-history.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-recovery-history.config.ts --reporter=verbose
```

Copy the new benchmark files and configuration into the baseline checkout before
running. Preparation records every selected root through production capture and
can take much longer than the measured reads. The benchmark removes its own
temporary databases through test cleanup.
