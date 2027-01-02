---
"@kozane/core": minor
"kozane": patch
---

Remove `inventories.repair` and `inventories.repairInTx` from
`@kozane/core/services` and remove the matching application aliases. This is a
breaking core API change for the 0.x package.

Dispatch `system.repair` with `{ args: {}, body: { target: "inventories" } }`
through the captured service registry. Use `composeActionsV8` for repair children
and imports that must repair in the same transaction. The managed CLI already
uses its enrolled capture host for repair.

Use `withActionRecordingTransaction` and `session.record` when repair must share
a caller-owned outer commit with other roots and local bookkeeping. Supply the
matching registry contract version, fresh bindings and trusted capture hooks.

Keep action-frame admission, failure latching, complete repair results and card
timestamps unchanged. The `system.repair` handler calls the shared kernel
directly. The migration guide is `docs/actions/core-write-boundaries.md`.
