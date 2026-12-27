---
"@kozane/core": minor
"kozane": patch
---

Remove `records.layer.deleteLayerCascadingInTx`,
`records.layer.reorderLayersInTx` and
`records.partition.deletePartitionCascadingInTx` from `@kozane/core/database`.
Remove `deleteLayerWithReassignInTx` and `deletePartitionWithReassignInTx`
from both `records.composite` and `records.compositeReassign`. Remove the
matching application aliases. This is a breaking core API change for the 0.x package.

Record `layers.remove`, `layers.reorder` and `partitions.remove` through
a captured composition or caller-owned recording session. Recorded removal
reassigns cards to namespace defaults and protects default layers and partitions.
Record explicit card deletion in the same composition when cards should be deleted.
See `docs/core-write-boundaries.md` for migration guidance.

Keep DB-level structural helpers, readers, `ReorderResult`, `ReorderRejection`
and `PartitionCardCount` public. The same guarded private handlers preserve
reassignment, stacking, timestamps and reorder rejection behavior. Other record
transaction exports remain open under CL-03.
