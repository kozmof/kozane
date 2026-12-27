---
"@kozane/core": minor
"kozane": patch
---

Remove eight transaction-bound exports from the `cards` namespace in
`@kozane/core/services` and their application aliases. This is a breaking core
API change for the 0.x package.

| Removed method        | Recorded action kind    |
| --------------------- | ----------------------- |
| `updatePositionsInTx` | `cards.updatePositions` |
| `moveInTx`            | `cards.move`            |
| `setLayerInTx`        | `cards.setLayer`        |
| `setPartitionInTx`    | `cards.setPartition`    |
| `setStackingInTx`     | `cards.setStacking`     |
| `removeInTx`          | `cards.remove`          |
| `removeOneInTx`       | `cards.removeOne`       |
| `squashInTx`          | `cards.squash`          |

Dispatch these kinds through `composeActionsV8` with fresh bindings and trusted
capture. Use `withActionRecordingTransaction` and `session.record` when roots and
local bookkeeping share a caller-owned outer commit. The migration guide is
`docs/core-write-boundaries.md`.

Keep the ten DB-level card methods and ten card input types public. The
registered handlers retain validation, placement, namespace moves, deletion and
split results. Managed deletion retains image capture, queue publication and
cleanup after commit. Creation and editing retain local upload completion.
Their `createInTx` and `updateInTx` exports remain for later cleanup alongside
transaction-bound record exports.
