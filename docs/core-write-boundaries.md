# Move shared writes to recorded actions

`composeWrite` is removed from `@kozane/core/database`. It only opened a write
transaction and did not record action history. Choose the replacement according
to the work that must commit together.

| Work                                                         | Supported boundary                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Shared resource writes with reference resolution             | `composeActionsV8` with a service registry, registered readers and trusted capture |
| Sequential recorded roots with caller-owned host bookkeeping | `withActionRecordingTransaction` and `session.record`                              |
| Device-local metadata or adapter transaction work            | `withTx`                                                                           |
| Consistent reads                                             | `withReadTx`                                                                       |

## Compose shared writes

Use `composeActionsV8` from `@kozane/core/actions` with
`createServiceActionRegistryV8`. Supply fresh bindings and the canonical capture
hooks owned by your host. Registered readers resolve references through the
composition's read facade. Dispatch named children with full targets and inputs.
The callback does not receive a raw transaction handle.

For example, given a configured registry, reader named `partition`, fresh binding
provider and trusted capture hooks, record a card creation through the dispatcher.

```ts
await composeActionsV8({
  db,
  id: rootId,
  schemaVersion,
  registry,
  bindings,
  value: context,
  readers,
  ...capture,
  operation: async (actions) => {
    const partition = await actions.read("partition", { namespaceId });
    return actions.dispatch(["card"], "cards.create", {
      args: { namespaceId },
      body: { partitionId: partition.id, content: "Recorded card" },
    });
  },
});
```

See [action composition](action-composition.md) for reader registration, finalized
inputs, failure handling and replay. Managed CLI and HTTP callers use their
existing captured host adapters. Portable integrations supply their own trusted
capture and recovery host.

## Keep a caller-owned outer commit

Use `withActionRecordingTransaction` from `@kozane/core/actions` when a host must
record several roots and commit local bookkeeping with them. The callback owns
`session.db` for trusted preflight and local work between awaited roots. Dispatch
shared mutations through `session.record` with fresh bindings and canonical
persistence hooks for each root.

```ts
await withActionRecordingTransaction(db, async (session) => {
  await session.record(firstRootOptions);
  await session.record(secondRootOptions);
  await finishLocalBookkeeping(session.db);
});
```

Each root has its own savepoint. An uncaught failure or failed outer commit rolls
back the recorded roots and local bookkeeping. Await roots sequentially and keep
orchestration SQL outside active roots. See
[recording sessions](action-execution-scopes.md#record-roots-inside-one-transaction)
for ownership, cleanup failures and lifetime rules.

## Preserve local and filesystem boundaries

`withTx` remains the explicit adapter transaction boundary for local metadata
and other trusted transaction work. It does not provide action capture.
Replacing a shared-write callback with `withTx` alone does not migrate it to the
supported action boundary. Enrolled workspaces still require owning handlers for
shared mutations.

Image maintenance keeps its writer locks, upload pins, retained manifests and
deletion-request checks. Shared deletion records its local completion before
publication and performs cleanup after commit. Do not move filesystem work into
serialized action inputs or repeat file operations during shared replay.

The unused server `withImageDeletion` wrapper is also removed. Managed deletion
continues through captured card and namespace actions. Keep reference capture
and local completion in the owning transaction, then run cleanup after commit.

Existing transaction-bound record and service exports and standalone inventory
repair remain tracked under
[CL-03](action-stamping-cleanup-tasks.md#remove-compatibility-and-duplicate-paths).
