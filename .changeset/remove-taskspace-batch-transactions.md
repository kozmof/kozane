---
"@kozane/core": minor
"kozane": patch
---

Remove seven transaction-bound exports from `@kozane/core/services`. This is a
breaking core API change for the 0.x package.

| Namespace    | Removed methods                                                                          |
| ------------ | ---------------------------------------------------------------------------------------- |
| `taskspaces` | `createInTx`, `renameInTx`, `removeInTx`, `pruneInTx`, `reattachInTx`, `createExactInTx` |
| `cardBatch`  | `createInTx`                                                                             |

Remove the application taskspace creation, rename and removal transaction aliases
and the application card batch writer. Keep taskspace DB-level methods, the four
taskspace input types and `cardBatch.CardBatchCreateInput` public. The `cardBatch`
namespace now exposes types without a runtime writer.

Dispatch the matching `taskspaces` actions and `cards.createBatch` through
`composeActionsV8` with fresh bindings and trusted capture. Use
`withActionRecordingTransaction` and `session.record` when roots and local
bookkeeping share a caller-owned outer commit. The migration guide is
`docs/core-write-boundaries.md`.

Preserve exact names, namespace visibility, shared lifecycle, batch placement
and local attachment evidence. Filesystem work belongs to the host. Card service
and record transaction exports remain for later cleanup.
