# Performance reports

Use these reports to inspect measured workloads, limits and reproduction commands.
Each report identifies its baseline and the checks that ran. Local measurements
and summed runner time do not establish complete CI elapsed time.

## CI investigations

- [Current CI bottlenecks and bundle fixture reuse](ci-bundle-fixtures.md)
- [Runs 327 and 332](ci-performance-327-332.md)
- [Glue limit case](glue-limit-ci-followup.md)
- [Open CI proposals](../plans/action-stamping-cleanup-tasks.md#ci-time-proposals)

## Runtime measurements

[Captured edits and run context storage](captured-edits.md) compares full edits
at 10, 100 and 200 roots. It also covers the tag and board benchmarks.

[Operation latency](operation-latency-performance.md) measures complete add and move requests in a
running server. [How card operations stay fast](../guides/operation-latency.md) explains the design.

[Projection replay and client updates](projection-replay-performance.md) describes
the grouped replay benchmark and current client performance changes.

| Workload                | Report                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Schema admission        | [Schema inspection](schema-inspection-performance.md)                                                                   |
| Captured row decoding   | [Receipt decoding](receipt-decoding-performance.md), [owned row reuse](owned-row-performance.md)                        |
| Repeated receipt checks | [History observation](history-observation-performance.md)                                                               |
| Capture and publication | [History capture](history-capture-performance.md), [action history](action-history-performance.md)                      |
| Recovery history        | [Active history](recovery-history-performance.md), [inspection](recovery-inspection-performance.md)                     |
| Archive reconstruction  | [Archive reconstruction](archive-reconstruction-performance.md), [workspace archives](workspace-archive-performance.md) |
| Selection batches       | [Workspace selection batches](workspace-selection-batch-performance.md)                                                 |
| Application operations  | [Production operations](production-operations-performance.md), [inventory repair](inventory-repair-performance.md)      |

The [benchmarks directory](benchmarks/) retains raw observations. Historical
artifacts are kept with their original contents when documentation moves.
