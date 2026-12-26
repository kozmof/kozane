---
"@kozane/core": minor
"kozane": patch
---

Remove nineteen transaction-bound exports from `@kozane/core/services` and their
application aliases. This is a breaking core API change for the 0.x package.

| Namespace     | Removed methods                                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scopes`      | `createInTx`, `renameInTx`, `removeInTx`, `removeWorkspaceInTx`, `addMembersInTx`, `removeMembersInTx`, `createAreaInTx`, `updateAreaInTx`, `removeAreaInTx` |
| `warps`       | `createInTx`, `updateInTx`, `removeInTx`                                                                                                                     |
| `inventories` | `createInTx`, `updateInTx`, `removeInTx`, `stowInTx`, `takeInTx`                                                                                             |
| `glues`       | `createInTx`, `removeInTx`                                                                                                                                   |

Dispatch the matching registered action kinds through `composeActionsV8` with
fresh bindings and trusted capture. Use `withActionRecordingTransaction` and
`session.record` when several roots and local bookkeeping share a caller-owned
outer commit. The migration guide is `docs/core-write-boundaries.md`.

The handlers are internal to the registry. DB-level service methods and input
types retain their existing API. Preserve configured geometry, scope lifecycle
and membership, inventory placement and glue cleanup inside the recorded action.
Card, card batch, taskspace and record transaction exports remain for later cleanup.
