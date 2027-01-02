# Capture broader archives from canonical history

`captureActionHistoryArchives` captures broader originals and independent run
contexts alongside the current recovery checkpoint. All six payloads come from
one consistent source read. Import the helper from `@kozane/core/recovery`.

Supply the expected host identity and a trusted selection reader.

```ts
import { captureActionHistoryArchives } from "@kozane/core/recovery";

const captured = await captureActionHistoryArchives(db, expectedIdentity, async (tx) => ({
  checkpoint: await readBaselineAndMaterialization(tx),
  originals: await readArchiveOriginalInventory(tx),
  runs: await readRequiredRunContexts(tx),
}));
```

The three reader functions in this example belong to the host. Read mutable
selection metadata through the supplied facade. Independently retained baseline
artifacts must already be verified and protected. The helper never derives
baseline authority or retention policy from transported payloads.

## Establish the complete requested inventory

The reader returns an `ActionHistoryArchivesSelection` with three fields.

| Field        | Required contents                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------- |
| `checkpoint` | The existing `ActionHistoryCheckpointSelection` with the current baseline and ordered selected sets |
| `originals`  | Ordered `rootIds` and all `actionIds` for those roots, including every current checkpoint root      |
| `runs`       | Ordered run entries with `id`, `rootId`, `source`, `baseline`, `effectCount` and `executionCount`   |

Each run baseline has `id` and a complete `projection`. Supply its exact
before-state independently of the row effects being loaded. Counts must come
from trusted completed records. Execution counts remain positive for runs with
no row effects. Allowed sources are `origin`, `rebase` and `authoritative`.
The recorded source must match the host's expectation.

Include every run selected by the current checkpoint with matching root and
counts. Include any additional runs required by the host's retention policy.
The helper exports this explicit inventory. It does not infer that the inventory
covers every completed run in the database. A declared root may have no selected
archive runs while retaining its complete originals.

Original action IDs must follow exact global first-record sequence order.
Root IDs follow their positions in that inventory. Missing, extra, duplicate
or reordered action records cause failure. The canonical reader loads complete
originals for every declared root, including children skipped by later runs.
Inputs, provider maps, provenance and sequence strings remain exact. Unknown
action kinds and positive contract versions remain data.

## Validate the captured contexts

The source requires the bundled canonical schema, complete migration history,
no temporary objects and a clear record context. Admission runs before the
reader and again after its result is copied. Every declared root must belong
to the expected epoch and schema. Its recorded device may differ from the
checkpoint device. Pending or malformed history on any declared root refuses
capture, including roots outside the current materialization.

Each requested run must belong to its declared root and match its source and
counts. Its full effects must reconstruct from the supplied before-state.
Every selected run's before-state must also equal the corresponding prefix of
current materialization. The current checkpoint must reconstruct all live shared
rows exactly. Extra archived runs are never applied to the live projection.

All archived executions retain their original identity, kind, contract and
parent relation. Root inputs and complete provider maps remain exact. Actual
child inputs can differ from originals. The existing recovery formats cannot
represent changed actual parents, so capture refuses that case before hashing.

Hashing begins after read commit and adapter cleanup succeed. The helper owns
every selection, baseline and source record before asynchronous work can change
the caller's objects. Read failures return no capture result or content hashes.

The helper checks tagged reconstruction without allocating SQL validation
databases. Use `validateSharedRecoveryRunArchive` with an independent validation
factory to check every archived before and after state under SQL constraints.
The [saved run workflow](shared-recovery-run-archive-payloads.md) also performs
this validation before file publication.

## Retain the results

`CapturedActionHistoryArchives` contains the existing `local`, `shared`,
`executions` and `actions` results plus `actionArchive` and `runArchive`. Each
archive has an immutable `payload` and `checkpoint`. Existing payload and
descriptor versions remain unchanged. Baseline-only current checkpoints may
have nonempty archives. A completely empty archive is also supported.

Register the four current descriptors through
[complete checkpoint registration](recovery-checkpoint-capture.md#register-a-complete-checkpoint).
Then register the action archive and run archive through their existing
`rememberSharedRecoveryActionArchiveCheckpoint` and
`rememberSharedRecoveryRunArchiveCheckpoint` helpers. Each registration has its
own commit unless the host uses the existing transaction variants. Await the
owning commits before saving files.

Continue with [saved action archives](shared-recovery-action-archive-payloads.md)
and [saved run archives](shared-recovery-run-archive-payloads.md). Preserve the
trusted descriptors independently of transported contents. Capture performs no
registration, image reservation, file publication or row installation.

The [current checkpoint image producer](action-history-checkpoint-images.md)
covers current selected effects and originals. Use the
[archive image producer](action-history-archive-images.md) to derive both
current and broader manifests from all six verified sources and an image
catalog, then protect the complete requirements through the existing Node
workflow. Continue with
[complete bundle assembly](action-history-recovery-bundles.md) after preparing
image requirements and registering the eight descriptors. Then use
[canonical staging](action-history-recovery-staging.md) and
[epoch activation](recovery-epoch-activation.md) in the receiving workspace.
