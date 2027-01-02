# Projection replay performance

History reconstruction now copies each changed table once across all selected
effect sets. Previously, each effect set copied the table again. This reduces
copying for sparse edits and histories that add rows to the same table.

## Implementation

The internal projection API accepts ordered groups through `applyGroups`.
Ordinals restart for each group. Every effect still checks its table, complete
key, operation and before and after images. The result becomes available only
after every group succeeds. Earlier projections and branches remain independent,
including after an invalid later group or an interrupted iterator.

Shared recovery reconstruction uses this path. Workspace and recovery
materialization still load and validate history and compare reconstructed rows
with live tables at their existing verification boundaries. This change removes
repeated table copies without introducing admission or materialization caches.

Bulk history reads group effects and executions as they arrive and release raw
records after parsing each root. This reduces duplicate reference arrays and the
overlap between raw records and parsed roots. Parsed history remains retained,
and a single root can contain many effects. These changes impose no total memory
bound. Peak heap and native memory require separate measurement.

## Compare replay strategies

Run the benchmark with an idle machine.

```sh
node --expose-gc --import tsx scripts/benchmark-projection-replay.ts
```

The benchmark compares sequential `apply` calls with one `applyGroups` call in
the same source revision. Both use the same schema, baseline and effects. It
checks matching final rows and unchanged baseline sizes. Fixture construction,
correctness checks and requested garbage collection are outside the timed
intervals. Five pairs alternate execution order. Each timed interval includes
only projection replay.

The sparse workload applies 500 single-row updates to a 10,000-row table. The
growing workload inserts 3,000 rows into an initially empty table. These are
pure-code measurements. They do not establish complete captured-write, HTTP,
browser or CI performance.

Measurements collected on 2026-12-29 use Node 26.13.1 on Linux. No other build,
test or benchmark ran alongside the final comparison. Median replay times over
five samples were as follows.

| Workload                                 | Sequential apply | Grouped replay |
| ---------------------------------------- | ---------------- | -------------- |
| 500 sparse updates, 10,000 baseline rows | 299.95 ms        | 5.76 ms        |
| 3,000 inserts, empty baseline            | 238.35 ms        | 20.25 ms       |

The [raw observations](benchmarks/projection-replay-2026-12-29.json) retain every
sample and the runtime metadata. This comparison isolates the cost of retaining
intermediate immutable states. Both strategies use the current implementation.
It is not a comparison between complete application revisions.

## Client changes

Open inventories group their cards in one pass rather than scanning every card
for each inventory. Inventory fallback labels use an ID index. Card and frame
drags use a card index, and edge-scroll animation runs only during card or
inventory dragging.

Committed domain edits refresh snapshot, tags, map and warp-directory datasets.
Warp edits refresh snapshot and warp-directory datasets. Namespace creation,
taskspace mutations, uncertain transport outcomes and external change tokens
retain complete invalidation. Snapshot validators still expire after mutations.
See the [client operation matrix](../../packages/client/src/client/operation-matrix.md)
for the refresh contract.

Cards outside the viewport remain mounted. Viewport culling needs a geometry
model that also preserves selection, scope membership and new-card placement
when card elements are absent.

## Verification

Separate focused runs passed 589 client, projection, shared-recovery and canvas
checks, 294 native history and capture checks, and 58 Node WASM projection and
history-reader checks. The counts describe separate runs and include overlap.
TypeScript and Svelte checks found no errors or warnings. Lint, client contract
coverage, core and client browser bundles, and SSR/hydration checks passed.

Component verification exposed two installed testing-library instances with
separate render registries. The source test configuration now deduplicates that
library so cleanup releases the elements created by package tests. Without that
setting, later component tests accumulated earlier rendered elements.

Real-browser frame times, full CI runtime and total history memory remain
separate measurements.
