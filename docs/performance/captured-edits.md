# Captured edits and run context storage

At 200 prior roots, the median captured edit took 367 ms, down from 441 ms.
Stored run contexts used 37,383 bytes, down from 1,534,591 bytes.

| Prior roots | Median before | Median after | Context bytes before | Context bytes after |
| ----------- | ------------- | ------------ | -------------------- | ------------------- |
| 10          | 176.20 ms     | 174.34 ms    | 9,811                | 2,323               |
| 100         | 314.47 ms     | 268.84 ms    | 412,291              | 18,883              |
| 200         | 441.32 ms     | 367.23 ms    | 1,534,591            | 37,383              |

The baseline was `a29b160b`. Both runs used Node 26.13.1 on Linux and native
SQLite. The baseline ran first in a separate process. Each sample committed one
namespace edit. The root counts and storage sizes apply before the first of five
samples. The 10-root samples overlap enough to treat timing as inconclusive.

[Raw results](benchmarks/captured-edits-2026-12-29.json) include elapsed time,
CPU time, adapter statement counts, heap usage after the operation and the
process high-water mark for resident memory in KiB. Database bytes count
allocated SQLite pages. The memory figures include fixture setup and earlier
work in the same process.

A linked [run context](../actions/action-workspace-recovery.md#capture-and-publish-a-complete-bundle)
adds one parent lookup, raising the statement count from 336 to 337 per edit.
Publication compares retained row bytes and checks newly written rows against the
expected additions. Every verification still reads current data. Full selection
hashing and history verification still grow with history. Export expands each
linked prefix for digest verification, so total hashing work can still grow
quadratically. Existing rows keep their original format.

## Reproduce

Use the same benchmark script on both revisions. Keep other workloads idle.

```sh
pnpm build:core
UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 node --expose-gc --import tsx scripts/benchmark-action-history.ts --roots=10,100,200 --samples=5 --output=tmp/captured-edits.json
```

For larger histories, set `--roots=100,500,1000`. Setup commits each edit
through production capture and can take several minutes.

## Tags and board rendering

Across five samples, median scan time for 400 files fell from 94.94 to
74.88 ms with an empty tag cache and from 41.10 to 11.91 ms with a warm cache.
The median of the largest timer gaps per cold scan fell from 19.11 to 2.53 ms.
The [tag samples](benchmarks/taskspace-tags-2026-12-29.json) use the same
baseline and runtime as the edit measurements. Each file contains a single
long line ending in a tag. Shorter lines may see smaller gains.

Run `node --import tsx scripts/benchmark-taskspace-tags.ts` after
`pnpm build:client` to compare cold and warm application caches across 400
files. The timer reports event loop gaps during each scan. It does not measure
HTTP request latency or clear the operating system file cache.

With Chromium installed, build the packed client harness and run the scrolling
benchmark. It checks card heights across a scroll and reports frame intervals
for 1,000, 5,000 and 10,000 cards.

```sh
pnpm build:client-harness
KOZANE_BENCHMARK_BOARD=1 pnpm exec playwright test --config scripts/client-package/playwright.config.ts --grep "board scroll benchmark"
```
