---
"@kozane/core": minor
"kozane": patch
---

Remove the remaining thirty transaction-only shared record writers from
`@kozane/core/database` and their application aliases. Their aggregate aliases
bring the total to 48 qualified export removals. This is a breaking core API
change for the 0.x package.

| Record namespaces                              | Removed exports                                                                                                                          | Recorded replacement                                                                    |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `records.namespace`                            | `createNamespaceInTx`, `setDefaultNamespaceInTx`, `deleteNamespaceInTx`                                                                  | `namespaces.create`, `namespaces.setDefault`, `namespaces.remove`                       |
| `records.scope`                                | `deleteScopeFromNamespaceInTx`                                                                                                           | `scopes.remove`                                                                         |
| `records.taskspace`                            | `addTaskspaceInTx`, `updateTaskspaceNameInTx`, `deleteTaskspaceInTx`                                                                     | `taskspaces.create`, `taskspaces.createExact`, `taskspaces.rename`, `taskspaces.remove` |
| `records.glue`                                 | `dissolveOrphanGlueGroupsInTx`, `unglueCardsInTx`, `glueNamespaceCardsInTx`, `unglueNamespaceCardsInTx`                                  | `glues.create`, `glues.remove`, or the owning card or namespace deletion action         |
| `records.cardCreate`, `records.card`           | `addCardInTx`, `addCardsInTx`                                                                                                            | `cards.create`, `cards.createBatch`                                                     |
| `records.cardUpdate`, `records.card`           | `reassignPartitionCards`, `updateCardInTx`, `updateNamespaceCardPositionsInTx`, `writeCardPositionsInTx`, `reassignCardsToPartitionInTx` | `cards.update`, `cards.updatePositions`, `cards.setPartition`                           |
| `records.cardStacking`, `records.card`         | `reassignCardsToLayerInTx`, `reassignCardsStackOrderInTx`                                                                                | `cards.setLayer`, `cards.setStacking`                                                   |
| `records.inventoryRows`, `records.inventory`   | `addSquashInventoryInTx`, `deleteInventoryInTx`                                                                                          | `cards.createBatch`, `cards.squash`, `inventories.remove`                               |
| `records.inventorySlots`                       | `writePlacements`, `releaseCardsInTx`                                                                                                    | The recorded card or inventory action that owns the placement plan                      |
| `records.inventoryStow`, `records.inventory`   | `refitStoredCardInTx`, `stowCardsInTx`, `takeCardsInTx`                                                                                  | `cards.update`, `inventories.stow`, `inventories.take`                                  |
| `records.compositeCards`, `records.composite`  | `deleteNamespaceCardsInTx`                                                                                                               | `cards.remove`                                                                          |
| `records.compositeMove`, `records.composite`   | `moveCardsToNamespaceInTx`                                                                                                               | `cards.move`                                                                            |
| `records.compositeSquash`, `records.composite` | `squashNamespaceCardInTx`                                                                                                                | `cards.squash`                                                                          |

The inventory aggregate also loses `releaseCardsInTx`. Slot plans,
`reassignPartitionCards` and private transaction kernels have no supported
package subpath. Dispatch the registered replacement through a captured
composition or use `withActionRecordingTransaction` and `session.record`
for a caller-owned commit. See `docs/actions/core-write-boundaries.md`.

Keep DB-level helpers, readers and types. Keep `nextLayerZIndexInTx` as a read
helper and `updateTaskspaceLocationInTx` for local attachment bookkeeping.
The shared implementations, validation, timestamps and transaction ownership
are unchanged. Prototype test migration and full CI remain in later cleanup tasks.
