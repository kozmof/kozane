# Save complete checkpoint payloads

The Node host can save and reopen the four payloads from a canonical recovery
checkpoint. The workflow checks the complete registered source chain and keeps
matching files for explicit retries.

Use `saveRegisteredActionHistoryCheckpointPayloads` and
`loadRegisteredActionHistoryCheckpointPayloads` in
`lib/server/action-history-checkpoint-payloads.ts`. First
[capture the checkpoint](recovery-checkpoint-capture.md#capture-from-canonical-action-history)
and [register its four descriptors](recovery-checkpoint-capture.md#register-a-complete-checkpoint).
Await the owning registration commit before starting file work.

For an activated recovery destination, use
[`captureActiveRecoveryCheckpoint`](current-recovery-materialization.md#capture-the-next-checkpoint)
with the trusted activation identity and a new checkpoint ID. Register its four
descriptors, then save its original four payloads through this workflow.

Keep the captured result for file-save retries. Registration changes the local
catalogs included in subsequent snapshots. Later captured actions can also change
the selected history. Recapturing under the same checkpoint ID can therefore
produce different content, which matching registration refuses. Retry a failed
save with the original payloads. Choose a new ID for a new snapshot.

## Supply the original payloads

Pass the captured local snapshot, shared row history, executions and originals.
Keep the expected identity and file limits under host control.

```ts
const options = {
  root,
  db,
  expected: expectedIdentity,
  limits: {
    local: localMaxBytes,
    shared: sharedMaxBytes,
    executions: executionMaxBytes,
    actions: actionMaxBytes,
  },
  createValidationDatabase,
};

const saved = await saveRegisteredActionHistoryCheckpointPayloads({
  ...options,
  input: {
    local: captured.local.snapshot,
    shared: captured.shared.payload,
    executions: captured.executions.payload,
    actions: captured.actions.payload,
  },
});
```

Each limit must be a positive safe integer. Every registered descriptor must fit
its own limit before validation databases are allocated. Payloads, limits and
identity are copied before asynchronous work. Accessor payload fields are
refused without invoking them.

The validation factory returns separate empty databases under the current
bundled schema and owns their disposal. Supplying the catalog database as the
validation destination is refused. Native and WASM validation databases are
supported. Known historical catalog descriptors remain metadata until a loader
supports their schema.

## Validate before writing files

The helper reads the four live catalog expectations from one snapshot. Identity,
selection and every retained source binding must agree. All four content hashes
are checked before SQL validation or file publication. Local rows and the shared
projection then receive isolated SQL validation with exact tagged read-back.

The workspace and existing recovery directories are bound by directory identity.
Checks refuse symlinks, replacement and redirection while allowing ordinary
sibling changes. Validation callbacks cannot redirect later publication by
changing the caller's inputs or workspace path.

Publication holds the catalog writer transaction across all four files. It
rechecks the original four-descriptor chain before and after file work. Existing
temporary data, changed published bytes or unsafe paths in any role refuse the
operation before a new prefix is written.

The existing file protocol writes canonical UTF-8 bytes to synced exclusive
temporary files and publishes them without replacing existing evidence. Files
are saved in dependency order.

| Role | Existing recovery area |
| --- | --- |
| Local snapshot | `checkpoints` |
| Shared row history | `shared-history` |
| Executions | `executions` |
| Original actions | `actions` |

The immutable result contains `checkpoints`, `files` and `changed`. Each file
entry has `path` and `changed`. The overall flag reports whether any new file
was published. Matching retries keep existing files and return `changed: false`
when the complete set was already present.

A failure preserves completed files and temporary evidence. It returns no
completion result. A failed SQL commit can leave all four immutable files on
disk while withholding success. An explicit retry verifies and reuses them.
Temporary evidence still requires review through the existing per-role payload
inspection helpers. This workflow never consumes it automatically.

## Reopen without source arrays

Load all four saved payloads using the same independently chosen identity and
limits.

```ts
const reopened = await loadRegisteredActionHistoryCheckpointPayloads(options);
const originalActions = reopened.payloads.actions.actions;
```

Loading requires every published file and refuses temporary evidence. Each read
is bounded by its registered descriptor and checked against canonical content.
SQL validation runs after the file-reading transaction completes. A final
writer transaction rechecks all four catalog expectations, directory identities,
file contents and original file identities before returning the immutable
`payloads` and `checkpoints` result.

Missing files, replaced files, new temporary evidence or changed bindings refuse
the complete result. Newer files and independently committed catalog changes
remain intact for explicit inspection or a fresh read. Reopening needs the
registered catalogs and saved files. It does not query a prototype ledger or
require the original captured arrays.

The payload formats and areas remain unchanged. Existing registered payload
loaders can read these files. The workflow changes no application rows or
checkpoint registrations and invokes no pending file-operation handlers.

Continue with [canonical checkpoint images](action-history-checkpoint-images.md)
to derive manifests from these four verified sources and protect their bytes.
Broader retained history, complete bundle publication and recovery activation
remain separate steps. A successful four-file save is not a complete bundle receipt.
