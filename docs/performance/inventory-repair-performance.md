# Inventory repair performance

Inventory repair now reads card footprints in groups. Large workspaces can release
earlier groups before planning later inventories. The change follows the
[production operation improvements](production-operations-performance.md) in
`5d604e46`.

## Measurements

The baseline is `5d604e46`. The optimized results use the changes accompanying
this report. Measurements were collected on 2026-12-26 using Node 26.13.1 on
Linux. Both runs use one libuv worker, one Tokio worker and one V8 worker.
Each workload has five samples with independent databases. Fixture preparation,
migration, query-plan inspection and correctness checks are outside the timed
repair. All baseline samples ran before the optimized samples.

| Inventories | Cards per inventory | Canvas cards | Median before | Median after | Sampled heap growth before → after |
| ----------- | ------------------- | ------------ | ------------- | ------------ | ---------------------------------- |
| 1,000       | 8                   | 0            | 54.04 ms      | 58.06 ms     | 12.45 → 28.40 MiB                  |
| 10,000      | 8                   | 0            | 500.13 ms     | 491.45 ms    | 63.35 → 34.82 MiB                  |
| 100         | 800                 | 0            | 483.46 ms     | 448.25 ms    | 94.61 → 30.85 MiB                  |
| 1           | 10,000              | 0            | 61.75 ms      | 62.59 ms     | 15.04 → 14.62 MiB                  |
| 10,000      | 0                   | 0            | 21.46 ms      | 25.72 ms     | 21.63 → 18.41 MiB                  |
| 2           | 8                   | 100,000      | 8.07 ms       | 5.69 ms      | 0.74 → 0.78 MiB                    |

Both 80,000-card workloads reduced sampled heap growth. Their largest footprint
query returned 1,600 cards instead of 80,000. Adapter statements increased from
22 to 71 because the repair used 50 footprint queries. The 100-inventory workload
also reduced median elapsed time by about 7%. The 10,000-inventory timing ranges
overlap.

The smaller 8,000-card workload used more sampled heap and took about 4 ms longer.
The empty-inventory workload also took about 4 ms longer. This change primarily
reduces memory pressure in larger workspaces. It does not establish a universal
runtime or memory improvement.

Memory observations use V8's used heap after adapter queries and at a 2 ms timer.
Garbage collection runs before each sample and remains automatic during repair.
The observations include allocations that have not yet been collected. They
exclude native allocations and can miss peaks between observations. RSS is
unavailable in the measurement container.

See the [raw observations](benchmarks/inventory-repair-2026-12-26.json) for every
sample, CPU time, statement count and count-query plan. These local operation
measurements do not establish complete CI runtime.

## Implementation

Repair first clears incomplete inventory placements in its existing transaction.
It then reads inventory IDs and card counts together. SQLite uses the existing
`card_inventory_slot` covering index for each count.

Nonempty inventories are grouped in their existing read order. A group contains
at most 200 inventory IDs and normally at most 2,000 cards. Footprint queries use
those IDs and retain the existing bounded text prefix. Empty inventories need no
footprint read.

An inventory with more than 2,000 cards stays together because its repair plan
needs all its cards. The target therefore does not impose a hard card or byte
limit. The complete inventory-ID list, returned changes and glue cleanup can
still grow with workspace size. Conflict inspection remains unchanged.

Placement planning, slot clearing, glue cleanup and returned ordering retain
their existing behavior. All groups share the same transaction. A failure in a
later group rolls back earlier repairs.

## Verification

The focused native and Node WASM runs each passed 57 checks across the inventory
and captured-repair suites. Added cases cover repairs across 205 populated
inventories, rollback and retry after a later inventory refuses a write, and an
inventory larger than the read target followed by another inventory needing repair.
Type checks, lint and repository formatting checks also passed.

Every benchmark sample verifies that footprint queries read every stored card,
repair returns no changes for its clean fixture, card counts are unchanged and
conflict inspection finds no conflicts. Browser and full CI checks remain
separate gates.

## Reproduce

Build core and run the benchmark with an idle machine.

```sh
pnpm build:core
UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 node --expose-gc --v8-pool-size=1 --import tsx scripts/benchmark-inventory-repair.ts --samples=5 --output=tmp/performance/inventory.json
```

For the baseline, use the same benchmark script and database observer with the
inventory repair implementation from `5d604e46`. Rebuild core before each run.
The benchmark removes its own temporary databases.
