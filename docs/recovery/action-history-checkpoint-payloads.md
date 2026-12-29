# Save complete checkpoint payloads

The Node host can save and reopen the four payloads from a canonical recovery
checkpoint. The workflow checks the complete registered source chain and keeps
matching files for explicit retries.

Use `saveRegisteredActionHistoryCheckpointPayloads` and
`loadRegisteredActionHistoryCheckpointPayloads` in
`lib/server/action-history-checkpoint-payloads.ts`. First
[capture the checkpoint](recovery-checkpoint-capture.md#capture-from-canonical-action-history)
and keep its descriptors under host control. Prepare files before registration
to support reopening without the original arrays. Existing registered captures
can use the save workflow below directly.

For an activated recovery destination, use
[`captureActiveRecoveryCheckpoint`](current-recovery-materialization.md#capture-the-next-checkpoint)
with the trusted activation identity and a new checkpoint ID.

Keep the captured result for file-save retries. Registration changes the local
catalogs included in subsequent snapshots. Later captured actions can also change
the selected history. Recapturing under the same checkpoint ID can therefore
produce different content, which matching registration refuses. Retry a failed
save with the original payloads. Choose a new ID for a new snapshot.

## Prepare files before registration

Use `saveUnregisteredActionHistoryCheckpointPayloads` with the original payloads,
independently retained descriptors, expected identity and four file limits.
It validates hashes and isolated SQL states before publishing the same four
immutable files used by registered loaders. It writes no catalog rows.

```ts
const checkpoints = {
  local: captured.local.checkpoint,
  shared: captured.shared.checkpoint,
  executions: captured.executions.checkpoint,
  actions: captured.actions.checkpoint,
};

const prepared = await saveUnregisteredActionHistoryCheckpointPayloads({
  ...options,
  checkpoints,
  input: {
    local: captured.local.snapshot,
    shared: captured.shared.payload,
    executions: captured.executions.payload,
    actions: captured.actions.payload,
  },
});

const reopened = await registerPreparedActionHistoryCheckpointPayloads({
  ...options,
  checkpoints: prepared.checkpoints,
});
```

Preparation requires all four catalog entries for this identity to be absent.
It checks that condition before validation and under the writer lock throughout
publication. Concurrent registration refuses preparation without replacing its
catalog evidence. After registration, use the registered loader or saver.

`registerPreparedActionHistoryCheckpointPayloads` verifies the complete prepared
files against independently retained descriptors, identity and limits. After SQL
validation, it rechecks files and catalog expectations under the writer lock,
registers all four descriptors atomically and rechecks file identities before
commit. The immutable result contains `payloads`, `checkpoints` and `changed`.

Matching retries validate the files again and return `changed: false`. Matching
partial registrations can be completed without replacing earlier observations.
An identical registration committed during validation is acknowledged. Conflicting
registrations are refused and remain intact. Failed commits or changed files
roll back the new catalog writes and preserve prepared files for explicit retry.
Registration grants no installation, activation or image-retention authority.

Native registration crash tests terminate the process after all four descriptor
writes, on both sides of the final commit. Uncommitted records roll back together.
Committed records survive and matching retries return `changed: false` after
revalidation. Fresh-process retries need only the retained descriptors and limits.
They preserve prepared file identities, bytes and exact catalog observations.

Run the registration crash cases.

```sh
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/lib/server/action-history-checkpoint-payloads.test.ts -t 'resumes prepared checkpoint registration after process death' --maxWorkers=1
```

For metadata-only workflows, the existing
[four-descriptor registration API](recovery-checkpoint-capture.md#register-a-complete-checkpoint)
remains available separately from file verification.

Retain the trusted descriptors independently across restart. Once all four files
are prepared, a new process can verify and register them with
`registerPreparedActionHistoryCheckpointPayloads` without the captured arrays.
For read-only inspection before registration, use
`loadUnregisteredActionHistoryCheckpointPayloads` before registering descriptors.
Pass the independently retained descriptors, expected identity, limits and
validation factory. The loader requires all four catalog entries to be absent,
checks every file and hash, validates isolated SQL states and rechecks file and
directory identities and catalog absence before returning immutable payloads.
It does not write catalog rows or install application data.

Missing or changed files, temporary evidence and registration during validation
refuse the complete result. Incomplete prefixes remain intact for review or
retry with the original payloads. The loader never promotes temporary data or
registers a partial checkpoint. After verification, await registration and use
the registered loader on later reads.

Reopening needs no original captured arrays. Preparation does not authenticate descriptor
trust from files, reserve images or publish a complete recovery bundle.

An interrupted preparation can leave completed files and temporary evidence.
Keep the original payloads until preparation succeeds. Matching retries reuse
completed files, while temporary evidence still requires explicit review. A
failed database transaction can leave all four files prepared without catalog
registration. Recheck them before registering the retained descriptors.

Native process-death tests terminate preparation after temporary creation, write,
file sync, hard linking, publication of the local file and both sides of the
database commit. They verify unchanged source SQL state and preserved file
evidence. A completed prefix is reused with the original payloads. Temporary
evidence remains blocked from automatic reuse, including matching hard links.
Complete prepared files are verified and registered from a fresh process using
retained descriptors alone.

Run the publication crash cases.

```sh
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/lib/server/action-history-checkpoint-payloads.test.ts -t 'preserves prepared checkpoint evidence after process death' --maxWorkers=1
```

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

| Role               | Existing recovery area |
| ------------------ | ---------------------- |
| Local snapshot     | `checkpoints`          |
| Shared row history | `shared-history`       |
| Executions         | `executions`           |
| Original actions   | `actions`              |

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
