---
"@kozane/core": minor
"@kozane/client": patch
"kozane": patch
---

Consolidate the unreleased action contracts into contract 1 with the latest
shared taskspace lifecycle and namespace-move semantics. This breaks the
version-suffixed action API of the 0.x core package.

Use `createServiceActionRegistry`, `composeActions`, `ActionInputs`, `ActionKind`,
`SyncableActionKind`, `CompositionAccess`, `CompositionOptions` and
`LocalRecoveryHandlers` from `@kozane/core/actions`. `ActionInputs` and
`ActionKind` are also exported from `@kozane/core`. Version-suffixed factories,
types, contract maps and constants are removed. `ACTION_CONTRACT_VERSION` is 1.

Contract 1 includes shared imports, card batches, taskspace lifecycle, exact
creation, pruning and reattachment. Namespace-move IDs always use the destination
namespace and exact source name, including a single missing name. The five
filesystem action kinds remain local-only and require explicit host recovery
handlers. They cannot become ordinary roots or composition children.
Remove the `allocationPolicy` option from namespace-move record calls. Named
allocation is now the only behavior.

Persisted `contract_ver` values and version-based registry selection remain.
The removed development contracts are not replayed by the consolidated registry.
Do not relabel their actions or generated bindings. Recreate enrolled branch
development workspaces when testing the reset contract. Existing migration files,
archived history and retained compatibility producers are unchanged.
