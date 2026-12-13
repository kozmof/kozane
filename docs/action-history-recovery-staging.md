# Stage a canonical recovery bundle

The Node host can stage rows, images and complete artifacts from a published
canonical bundle through one workflow. Use
`stageRegisteredActionHistoryRecoveryBundle` in
`lib/server/action-history-recovery-staging.ts` after
[bundle assembly](action-history-recovery-bundles.md).

## Choose the destination explicitly

Supply a separate destination database with the bundled migrations and an
existing destination root directory. Keep the originating bundle identity and
the receiving host identity independently trusted. Choose a mode explicitly.

| Mode          | Staged application state                                     | Receiving identity                                                                   |
| ------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `complete`    | Original local snapshot, then the selected shared projection | All fields match the originating identity                                            |
| `shared-only` | Selected shared projection without source local attachments  | Same workspace, epoch, checkpoint and schema, with an independently chosen device ID |

The existing one-time installers require an eligible empty destination for their
first stages. They refuse conflicting receipts, modes, identities and populated
independent workspaces. Later matching retries acknowledge durable stages and
preserve receiving-device edits. Use a new destination to choose another bundle
or mode.

Supply all nine source read limits from the
[registered bundle loader](recovery-bundles.md#reopen-a-complete-bundle).

```ts
const staged = await stageRegisteredActionHistoryRecoveryBundle({
  ...sourceOptions,
  destination,
  destinationRoot,
  destinationExpected,
  mode: "shared-only",
});
```

`sourceOptions` includes `db`, `root`, the originating `expected` identity,
independently retained `checkpoint`, all nine positive safe read limits and
`createValidationDatabase`. The factory owns separate empty validation databases
and their disposal. Returning either active workspace database is refused.

The Node workflow supports native or WASM database handles. Browser filesystem
access is outside this host API. The integration suite stages a shared-only
destination and validates artifacts with SQLite WASM in Node.

## Complete each durable stage

The workflow owns identities, mode, paths, limits and the factory before yielding.
It binds destination directories before inspection. An active source copy also
binds source directories and all nine source file identities, verifies matching
source bytes, and refuses conflicting or temporary destination artifacts before
row installation. Source and destination databases and root directories must be
separate.

Staging follows the existing installation boundaries.

1. In complete mode, stage the local snapshot once and then the shared projection.
2. In shared-only mode, stage the shared projection under the receiving identity.
3. Reserve destination image protection, copy or reuse matching bytes and retain
   the verified owner.
4. Retain all eight original payloads and their index in the destination.
5. Reopen and validate the complete staged bundle from destination artifacts.

The active copy checks all eight source catalogs and source and existing
destination artifact identities around each phase. Workspace replacement,
matching-byte source replacement, changed source expectations and failed final
validation withhold success. Each underlying installer retains its own SQL
constraints, exact read-back, image verification and publication checks.

The result is immutable.

| Field              | Meaning                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `bundle`           | Verified staged metadata, destination image owner, original index and all eight original contents |
| `localChanged`     | This attempt installed the complete local snapshot                                                |
| `sharedChanged`    | This attempt installed complete or shared-only shared rows                                        |
| `imagesChanged`    | Image installation changed destination files or protection                                        |
| `artifactsChanged` | Artifact retention published new files                                                            |
| `changed`          | At least one durable phase reported a change                                                      |

The returned contents describe the retained original bundle. Current destination
rows may contain later edits preserved by earlier staging receipts.

## Resume a partial attempt

Each phase commits separately. Failure preserves earlier row receipts, image
pins, final files and interruption evidence. For example, a shared-stage failure
can leave local staging complete. A later image conflict can leave both row
stages complete with pending destination image protection.

Retry with the same independent expectations after correcting the cause. The
one-time row installers acknowledge existing matching receipts without replaying
rows or overwriting later local observations. Image installation verifies actual
bytes again. Artifact retention reuses matching files and preserves temporary or
conflicting evidence for review. No phase is retried automatically.

Source bundle files, catalogs and protection remain required until a complete
destination artifact set has been retained. Neither source owners nor destination
owners are released by staging. Keep earlier pins until their other obligations
are complete.

## Revalidate a completed destination

When the expected final staged index is present, the workflow first invokes the
[staged bundle loader](staged-recovery-bundles.md#reopen-without-the-source-workspace).
It verifies committed staging metadata, all nine artifact files, isolated SQL
states, retained destination protection and physical images. A valid completed
retry returns all change flags false without reading the source database or root.
Later receiving rows and local attachments remain intact.

A failed artifact-retention commit can leave matching files beside previously
committed row and image receipts. A subsequent attempt acknowledges that set
only after fresh complete validation. A final validation failure also withholds
the staging result even when files and retained protection remain present.

An index file alone never authorizes acknowledgement. Damaged completed images
or artifacts cause refusal without falling back to row installation. Review and
repair through the existing image or artifact helpers, then revalidate. Staging
never clears interruption evidence or replaces conflicting bytes automatically.

## Keep staging separate from activation

Shared-only staging retains the originating local snapshot as an artifact but
does not install its paths, uploads, pending operations or catalog authority.
Complete staging preserves the original local data. Both modes retain archived
originals and runs as verified files. Continue with
[canonical history restoration](recovery-action-history.md) to install the sealed
ledger from those destination artifacts.

The workflow performs no pending filesystem operations and grants no epoch or
write authority. Continue with
[initial recovery bookkeeping](recovery-materialization-installation.md) after
history restoration. Workspace enrollment, production guards and recovery
activation remain separate work.
