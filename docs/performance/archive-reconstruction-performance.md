# Archive reconstruction performance

Archive capture now avoids reconstructing selected runs twice while validating
the archive inventory. It still reconstructs each selected run in materialization
order and checks every unselected run against its independent baseline. This
follows the [owned row improvements](owned-row-performance.md) in `6094aff6`.

## Measurements

The baseline is `6094aff6`. Measurements were collected on 2026-12-26 with Node
26.13.1 on Linux. Each workload has seven samples. Each benchmark invocation runs
in a separate Vitest process with one worker, one libuv worker and one Tokio
worker. The worker has a 768 MiB old-space limit and requests garbage collection
before each sample. Other benchmarks remain idle during each run.

The wider fixture has 201 namespaces and 10 recorded roots. Its first root
creates the namespaces. Later roots rename one namespace while the other 200
remain unchanged. Two comparison pairs produced the following medians.
Complete capture includes content construction and hashing.

| Comparison | Workload                     | Complete capture before → after | Read transaction before → after | SQL statements |
| ---------- | ---------------------------- | ------------------------------- | ------------------------------- | -------------- |
| First      | Workspace checkpoint control | 157.01 → 166.61 ms              | 127.06 → 134.56 ms              | 141            |
| First      | Supplied-baseline archives   | 502.04 → 474.32 ms              | 231.96 → 200.63 ms              | 161            |
| First      | Workspace archives           | 594.25 → 565.87 ms              | 302.61 → 274.37 ms              | 190            |
| Repeat     | Workspace checkpoint control | 179.64 → 173.87 ms              | 144.46 → 135.15 ms              | 141            |
| Repeat     | Supplied-baseline archives   | 524.98 → 497.48 ms              | 238.65 → 202.73 ms              | 161            |
| Repeat     | Workspace archives           | 610.39 → 584.85 ms              | 310.60 → 290.03 ms              | 190            |

Workspace archive capture was about 4–5% faster in both comparisons.
Supplied-baseline archive capture was about 5–6% faster. SQL counts stayed the
same. The unchanged checkpoint control varied in both directions, which limits
the precision of these local speedup estimates.

Read timing starts inside the owning callback and ends after successful commit
and cleanup. It excludes acquisition wait. Complete capture time and read time
are independent medians. Workspace archive read time fell by about 7–9%.
Supplied-baseline archive read time fell by about 14–15%.

The original small fixture retains one namespace. It did not establish a useful
speedup. Its unchanged checkpoint control was also slower in the optimized run.

| Workload                     | Roots | Before    | After     |
| ---------------------------- | ----- | --------- | --------- |
| Workspace checkpoint control | 10    | 95.79 ms  | 104.54 ms |
| Supplied-baseline archives   | 10    | 136.24 ms | 141.81 ms |
| Workspace archives           | 10    | 169.06 ms | 171.82 ms |
| Workspace checkpoint control | 30    | 107.27 ms | 111.74 ms |
| Supplied-baseline archives   | 30    | 184.70 ms | 189.99 ms |
| Workspace archives           | 30    | 248.81 ms | 259.70 ms |

Every workload's content hashes and byte lengths match across samples and
revisions. The [raw observations](benchmarks/archive-reconstruction-2026-12-26.json)
retain all samples, CPU time, SQL counts, read timings and content descriptors
for both comparison pairs and the small fixture.

Fixture creation and migration are outside the timed samples. Each root is
recorded through production capture. Original sequences start above JavaScript's
safe integer range. Only `Date.now` is fixed for metadata. Elapsed time and CPU
counters use real clocks. Statement counts exclude driver-owned begin and commit
statements. Each sample uses one owning read transaction, refuses writer access
and checks source counters and namespace text after capture.

## Implementation

The archive selection parser already requires every selected checkpoint run to
appear once in the archive inventory with matching root and counts. Capture now
builds a set of those selected run IDs after owning the selection and reading
canonical roots.

The inventory pass still checks every run's source, root, schema, counts and
original action relationships. It reconstructs unselected runs against their
independent baselines. The selected-run pass checks each before-state against
the preceding projection and reconstructs that run in materialization order.
This retains complete validation without repeating selected-run reconstruction
in the inventory pass.

No projected after-state cache is retained. The new set contains only selected
run IDs and remains within the read callback. Database observations, admission
checks, checkpoint verification and later public content preparation retain
their existing boundaries. Content hashes still start only after successful read
commit and cleanup. Public content preparation can reconstruct the same history
again at those separate boundaries.

Validation order changes within the callback. If multiple supplied contexts are
invalid, the first reported error can change. Capture still refuses the request
before hashing. Peak memory, browser timings, larger histories and complete CI
runtime remain unmeasured for this change.

## Verification

The native and Node WASM runs each passed 415 checks across six suites covering
workspace enrollment, recovery history, archive capture, checkpoint capture,
history reads and run archive validation. The native run collected V8 coverage.
Repository type checks, lint and formatting passed. Full CI remains pending.

New cases check selected runs in an order different from the archive inventory
and refuse matching but incorrect selected before-states before hashing.
Existing cases cover unselected corrupt runs, baseline-only checkpoints,
independent branches, missing or mismatched counts, changed original parents,
input ownership and read completion failure.

## Reproduce

Run the same wider fixture on both revisions with other workloads idle. Repeat
the comparison to observe variation in the unchanged checkpoint control.

```sh
KOZANE_BENCHMARK_EXTRA_NAMESPACES=200 KOZANE_BENCHMARK_ROOTS=10 KOZANE_BENCHMARK_WORKSPACE_ROOT_LIMIT=10 KOZANE_BENCHMARK_SAMPLES=7 KOZANE_BENCHMARK_OUTPUT=tmp/performance/archive-reconstruction-wide.json UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 pnpm exec vitest run --config scripts/benchmark-history-capture.config.ts --reporter=verbose
```

For the small fixture, omit `KOZANE_BENCHMARK_EXTRA_NAMESPACES`, use
`KOZANE_BENCHMARK_ROOTS=10,30` and set the workspace root limit to `30`.
