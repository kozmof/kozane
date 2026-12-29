# Schema inspection performance

Recovery checks repeatedly inspect the full schema. Reusing immutable SQL token
values reduces that work while each inspection still reads the database.

The follow-up starts at `3370eadb`. The user reported a failed CI run taking
44 minutes. Both Node matrix entries timed out in the first archive-image case
at its 60-second limit. The later `ENOTEMPTY` error is consistent with the timed-out
operation continuing to create files during teardown. A local timed-out run also
produced that pair of errors.

## Changes

The archive-image suite now creates independent validation databases from a
pristine migrated template. Each validation still uses its own database and runs
production validation. The source fixture, eight published files, image retention,
cleanup, missing-byte retry and failed-commit assertions remain in the tests.
The 60-second case budgets remain unchanged.

Production schema inspection now shares frozen SQL token arrays. It serializes
those arrays once while they remain cached. Every observation still makes the
same five database queries and reads current column, foreign-key and index data.
Comparison uses the reused SQL representation with the current metadata.
Caller-owned manifests use the existing comparison path, including after a shallow
freeze. Public SQL normalization still returns independent mutable arrays.

Only token arrays created by the parser qualify for reuse during recursive
freezing. Each contains strings produced by the parser. The bounded SQL cache and
weak references let unused observations and token values be collected. Database
validation results are not reused between inspections.

## Local measurements

These single-process measurements use Node 26.13.1 and the installed dependencies.
The compiled baseline core matches `3370eadb`. Each schema probe discards five
warmup samples, measures 60 inspections and requires every comparison to match
the canonical schema. Both revisions have 261 objects and 127,908 SQL tokens.

| Driver        | Operation           | Baseline median | Updated median |
| ------------- | ------------------- | --------------- | -------------- |
| Native libsql | Schema read         | 6.16ms          | 4.94ms         |
| Native libsql | Schema comparison   | 3.65ms          | 0.41ms         |
| Native libsql | Read and comparison | 10.08ms         | 5.37ms         |
| SQLite WASM   | Schema read         | 5.15ms          | 3.87ms         |
| SQLite WASM   | Schema comparison   | 3.73ms          | 0.44ms         |
| SQLite WASM   | Read and comparison | 8.90ms          | 4.34ms         |

The combined medians fell about 47% on native libsql and 51% on SQLite WASM.
These are schema-operation measurements, not full recovery or workflow timings.

The archive-image integration case was measured separately with one worker and
V8 coverage. Its fixture work remains included.

| Change                               | First archive-image case |
| ------------------------------------ | ------------------------ |
| Baseline                             | 38.70s                   |
| Independent validation copies        | 27.29s                   |
| Validation copies and schema changes | 24.60s                   |

The combined change reduced that local case by about 36%. A complete run of all
three archive-image cases passed in 69.73s of reported suite time. Individual cases
took 23.86s, 22.92s and 22.95s. These local measurements do not establish CI runtime
or the 15-minute workflow target. The reported 44-minute CI run failed and can
have stopped other tests early.

## Verification

The schema suite checks fresh metadata changes while all SQL definitions stay
unchanged. It also checks caller mutations after a shallow freeze and changed
caller-owned expectations. Existing checks cover schema defects, normalization,
cache eviction, the five-query bound and read failures.

Correctness checks passed 74 native cases with V8 coverage and 195 SQLite WASM
cases. They cover schema comparisons, local validation, installation and rollback.
Core compilation, application type checking, lint, formatting, release-package
consistency and generated schema and migration checks passed.

Local contention checks initially encountered an IPC interruption and exhausted
the 1 GiB temporary volume. Those runs are failures. Subsequent checks use a
dedicated workspace scratch directory so that local disk space does not limit
validation copies. A repeat with two coverage workers passed all three archive cases alongside the
block-commit activation recovery case. The archive cases took 31.21s, 31.32s and
28.79s. Worker diagnostics recorded a passing run with no unfinished tests or
unhandled errors. The cleanup task list records the broader verification.

## Repeat the measurements

Build both revisions' core packages. Pass their checkout roots to the probe to
compare the same schema using one Node process and driver.

```sh
node scripts/benchmarks/schema-inspection.benchmark.mjs /path/to/baseline /path/to/updated
node scripts/benchmarks/schema-inspection.benchmark.mjs --wasm /path/to/baseline /path/to/updated
```

Use the same Node version and dependencies, and keep other CPU work idle during
measurements. The probe reports read, comparison and combined medians. Its raw
schema measurements exclude row validation, file publication and coverage.

Run all archive-image assertions with coverage.

```sh
pnpm exec vitest run --config vitest.source-shard.config.ts --maxWorkers=1 --coverage \
  packages/kozane/src/lib/server/action-history-archive-images.test.ts
```
