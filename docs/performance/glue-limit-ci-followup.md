# Glue limit CI follow-up

The reported failure is the 2,000-card glue integration case exceeding its
60-second test budget in the four-worker WASM gate. No functional failure was
reproduced locally. This follow-up gives that one integration case a 120-second
budget and retains WASM JSON reports for further performance work.

## Local evidence

The baseline is `758aabc2`. Measurements use Node 26.13.1 and the installed
SQLite WASM adapter without coverage, matching the WASM gate's test mode. A run
selecting the single case took 19.05s. A diagnostic run of four independent copies
with four workers took 30.41–30.62s per copy. These are local results and do not
reproduce the CI runner's 60-second timeout.

A separate instrumented run measured the following phases. The instrumentation
also counted calls through the SQLite WASM executor.

| Phase                                                | Elapsed |
| ---------------------------------------------------- | ------- |
| Seed 2,000 cards and initialize captured workspace   | 5.31s   |
| Initial state snapshot                               | 0.12s   |
| Oversized additive refusal and unchanged-state check | 3.06s   |
| Valid glue and alignment with history capture        | 9.29s   |
| Result assertions                                    | 0.01s   |
| Materialization verification                         | 1.41s   |

The successful operation records 6,003 effects. Publication advances the context
and inserts each effect separately, producing 12,006 executor calls for those
statements. Preparing those two statements once changed the complete local case
from 19.05s to 18.79s. That single measurement did not establish a useful gain, so
the experiment was discarded.

## Test change

The case still seeds and updates all 2,000 cards. It checks that expansion past
the service limit refuses atomically, verifies all members and timestamps, and
checks the three executions and complete materialization. An added assertion
requires all 6,003 effects to be recorded. The dataset and assertions were not
reduced. The longer budget applies only to this integration case. Other test
budgets and gate worker counts remain unchanged.

The four-copy contention harness is a local diagnostic run with a test-name
filter. It does not substitute for the fixed capture gate. The gate continues to
require its complete inventory without failed, skipped or empty suites.

## CI runtime

The user reported a failed workflow taking about 40 minutes. The supplied job
times show that this one case is not the only runtime concern.

| Work                              | Reported duration |
| --------------------------------- | ----------------- |
| Longest Node 24 source job        | 30m 56s           |
| Longest `node` source job         | 29m 26s           |
| Mean of eight Node 24 source jobs | 23m 43s           |
| Mean of eight `node` source jobs  | 20m 51s           |
| WASM on Node 24                   | 26m 04s           |
| WASM on `node`                    | 20m 17s           |
| Longest browser capture job       | 15m 51s           |

These are job wall times. They include setup and can include idle worker tails.
Their means are not lower bounds on the test workload. The table lacks queue
intervals, per-suite costs and worker CPU measurements, so it cannot identify a
complete scheduling fix. The failed run also does not establish the duration of
a complete passing workflow. The 15-minute target remains open.

WASM gate reports were previously written to a temporary directory and deleted
on exit, including when Vitest failed. CI now retains the JSON report as
`capture-wasm-24` or `capture-wasm-node` for three days. Inspect its per-suite and
assertion timings alongside the existing source-shard reports to find the largest
remaining workloads. Missing reports do not substitute for passing tests.

## Verification

Focused verification passed all 156 cases in the complete glue, capture and
publication suites on SQLite WASM. The same 156 cases passed on native with V8
coverage. All 13 capture-gate and verification-plan checks passed, including
failure propagation, retained reports and stale-output removal. Full CI remains
pending.

## Repeat the checks

Run the full glue, capture and publication suites using the WASM adapter.

```sh
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts --maxWorkers=4 \
  packages/kozane/src/cli/lib/card-glue-action.test.ts \
  packages/kozane/src/db/api/action-history-writer.test.ts \
  packages/kozane/src/db/api/action-history-capture.test.ts
```

Run the complete fixed gate and retain its report locally.

```sh
KOZANE_CAPTURE_REPORT_DIRECTORY=tmp/capture-gates pnpm test:capture:wasm
```

A report from a nonzero runner exit remains diagnostic evidence. The original
failure status is preserved. A zero exit still requires the complete passing
inventory. Each invocation removes the previous report first so a failure before
JSON generation cannot leave stale evidence.
