---
"@kozane/core": minor
"kozane": patch
---

Remove `repairInventories` and `repairInventoriesInTx` from both
`records.inventory` and `records.inventoryRepair` in `@kozane/core/database`
and their application aliases. This is a breaking core API change for the 0.x package.

Dispatch `system.repair` through a captured composition. Use
`withActionRecordingTransaction` and `session.record` when repair and local
bookkeeping need a caller-owned commit. See `docs/core-write-boundaries.md`.

Keep `findInventoryConflicts`, `InventoryConflicts` and `InventoryRepair`
public through both record namespaces. The registered action uses the same
private repair kernel with unchanged batching and results. The unused DB-level
repair wrapper is removed. Remaining record transaction exports stay open under CL-03.
