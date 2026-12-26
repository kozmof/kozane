---
"@kozane/core": minor
"kozane": patch
---

Remove eleven transaction-bound exports from `@kozane/core/services` and their
application aliases. This is a breaking core API change for the 0.x package.

| Namespace    | Removed methods                                            |
| ------------ | ---------------------------------------------------------- |
| `namespaces` | `createInTx`, `renameInTx`, `removeInTx`, `setDefaultInTx` |
| `layers`     | `createInTx`, `renameInTx`, `removeInTx`, `reorderInTx`    |
| `partitions` | `createInTx`, `renameInTx`, `removeInTx`                   |

Dispatch the matching registered action kinds through `composeActionsV8` with
fresh bindings and trusted capture. Use `withActionRecordingTransaction` and
`session.record` when several roots and local bookkeeping share a caller-owned
outer commit. The migration guide is `docs/core-write-boundaries.md`.

Keep namespace defaults, deletion reassignment, layer order, validation and
failure latching unchanged. The handlers are internal to the registry. DB-level
methods, namespace readers and input types retain their existing API. Other
service families and transaction-bound record exports remain for later cleanup.
