# Receipt decoding performance

The row codec now decodes validated hex directly into a byte array. The previous
decoder allocated an array of two-character strings and parsed every string as
an integer. Captured SQL TEXT uses hex to preserve exact UTF-8 bytes before driver
conversion, so a large history repeats that allocation heavily.

## Measurements

The baseline is `a01a03bb`. Measurements use Node 26.13.1 on Linux with one test
worker. Each variant runs in a separate process while other benchmarks remain
idle. The baseline loads the original row codec into the same current benchmark
and adapter code. The changed variant uses the new decoder. No database schema,
SQL statements or receipt cache limits change.

The receipt benchmark seeds fixed SQL history outside the timed samples. Each
effect contains before and after JSON with about 450 characters of TEXT,
including a combining character, NUL and an emoji. This synthetic fixture measures
receipt reading rather than materialization or replay. Every sample performs
three fresh SQL observations in one read transaction. The existing bounded receipt
cache remains active within that transaction. Each workload has five samples.

| Effects | Before median | After median | Reduction | SQL observations |
| ------- | ------------- | ------------ | --------- | ---------------- |
| 100     | 33.10 ms      | 23.14 ms     | 30%       | 3                |
| 2,000   | 634.56 ms     | 231.11 ms    | 64%       | 3                |
| 6,000   | 2,003.48 ms   | 736.04 ms    | 63%       | 3                |

All receipt fingerprints match across variants and samples. Sequence
`9007199254740993` and the effect counts remain exact. Timing includes transaction
acquisition, SQL reads and receipt processing. Fixture construction, garbage
collection, fingerprint hashing and result assertions are outside the timed
samples. CPU and heap deltas are retained in the raw results. Heap deltas are
affected by garbage collection and do not measure peak memory. RSS measurement
is unavailable in this container.

The complete 2,000-card glue integration case also improves on SQLite WASM.
It retains oversized-expansion refusal, unchanged-state checks, timestamps, all
6,003 recorded effects and materialization verification. Two separate processes
per variant measured the entire case, including its fixture and assertions.

| Complete WASM case | First run | Second run |
| ------------------ | --------- | ---------- |
| Original decoder   | 19.07 s   | 19.10 s    |
| Direct decoder     | 12.09 s   | 11.88 s    |

The mean case duration falls about 37%. These filtered runs are diagnostic
measurements. They do not substitute for the complete fixed capture gate.

A separate native capture benchmark retains 201 namespaces and ten roots. Its
five-sample results show little archive benefit from this change.

| Capture workload           | Before median | After median | SQL statements |
| -------------------------- | ------------- | ------------ | -------------- |
| Workspace checkpoint       | 153.05 ms     | 167.02 ms    | 143            |
| Supplied-baseline archives | 488.99 ms     | 484.60 ms    | 163            |
| Workspace archives         | 570.80 ms     | 561.17 ms    | 192            |

Repeating the archive comparison in reverse process order measured the
checkpoint at 154.91 ms before and 156.91 ms after. Supplied-baseline archives
measured 497.10 ms before and 473.14 ms after. Workspace archives measured
570.29 ms before and 562.10 ms after. All archive hashes and byte lengths match.
This small metadata workload does not establish a checkpoint improvement. Its
initial checkpoint measurement was about 9% slower, or 14 ms. The repeat narrowed
that difference to about 1%, or 2 ms. The large receipt and captured-write
measurements are the basis for keeping the decoder change. These local
measurements do not establish a new CI duration or meet the 15-minute workflow
target.

The [raw observations](benchmarks/receipt-decoding-2026-12-29.json) retain every
sample, CPU times, heap deltas, content descriptors and test counts. Measurements
were collected across 2026-12-28 and 2026-12-29.

## Correctness

Canonical lowercase hex validation still runs before every byte conversion.
Malformed BLOB and REAL values remain rejected. Captured TEXT still uses fatal
UTF-8 decoding and preserves a BOM, NUL, combining characters and supplementary
characters without normalization. Integer handling and exact REAL bit patterns
retain their existing representation.

The row codec tests now cover every possible byte, independent decoded buffers,
long captured TEXT and malformed long hex. Existing cases cover invalid UTF-8,
non-finite REAL values, signed zero, subnormal values, unsafe integers, accessors
and caller-owned mutable data.

All 408 cases in the seven focused suites passed on native with V8 coverage.
The same 408 cases passed on SQLite WASM without skipped tests. Row codec
coverage reached 97.05% of lines, 95.28% of branches and 100% of functions.
Core compilation, benchmark type checking, application type checking and lint
passed. Chromium startup was blocked by loopback socket permissions on both
IPv6 and IPv4. No browser tests ran locally. Browser verification and full CI
remain pending.

## Repeat the measurements

Run the receipt benchmark with one worker and retain all samples.

```sh
KOZANE_BENCHMARK_OUTPUT=tmp/receipt-results.json \
  pnpm exec vitest run --config scripts/benchmark-receipt-codec.config.ts
```

Set `KOZANE_BENCHMARK_SAMPLES` or `KOZANE_BENCHMARK_EFFECTS` to change the
sample count or comma-separated effect counts. Use the same fixture and harness
for both variants.

Run the complete glue case on SQLite WASM.

```sh
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts --maxWorkers=1 \
  packages/kozane/src/cli/lib/card-glue-action.test.ts \
  --testNamePattern='batches aligned writes at the service limit'
```

Run the wider native checkpoint and archive benchmark.

```sh
KOZANE_BENCHMARK_ROOTS=10 KOZANE_BENCHMARK_EXTRA_NAMESPACES=200 \
KOZANE_BENCHMARK_OUTPUT=tmp/receipt-archives.json \
  pnpm exec vitest run --config scripts/benchmark-history-capture.config.ts
```

The local runs bound the V8 and libuv worker pools to four and the Tokio and
Rayon pools to one. Their temporary databases use the workspace filesystem.
Select an adequately sized temporary volume when repeating these checks.
