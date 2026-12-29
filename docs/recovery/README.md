# Recovery guides

Use these guides to capture, retain, inspect and restore workspace data. Start
with [workspace recovery](../actions/action-workspace-recovery.md) for the action
ledger lifecycle and [recovery bundles](recovery-bundles.md) for saved files.

## Capture a checkpoint

[Local snapshots](local-recovery-snapshots.md) and
[shared projections](shared-recovery-projections.md) define the row formats.
[Checkpoint capture](recovery-checkpoint-capture.md) combines the local and shared
view. [Canonical history capture](action-history-archives.md) retains original
actions and independently selected runs.

| Material         | Descriptor and inspection                               | Saved payload                                                         |
| ---------------- | ------------------------------------------------------- | --------------------------------------------------------------------- |
| Local state      | [Local snapshots](local-recovery-snapshots.md)          | [Local payloads](local-recovery-payloads.md)                          |
| Shared history   | [Shared projections](shared-recovery-projections.md)    | [Shared payloads](shared-recovery-payloads.md)                        |
| Executions       | [Execution checkpoints](shared-recovery-executions.md)  | [Execution payloads](shared-recovery-execution-payloads.md)           |
| Original actions | [Action checkpoints](shared-recovery-actions.md)        | [Action payloads](shared-recovery-action-payloads.md)                 |
| Retained history | [Retained history](shared-recovery-retained-history.md) | [Retained payloads](shared-recovery-retained-payloads.md)             |
| Archived actions | [Action archives](shared-recovery-action-archives.md)   | [Action archive payloads](shared-recovery-action-archive-payloads.md) |
| Archived runs    | [Run archives](shared-recovery-run-archives.md)         | [Run archive payloads](shared-recovery-run-archive-payloads.md)       |

## Retain image requirements

[Checkpoint image capture](action-history-checkpoint-images.md) derives current
requirements. [Archived image capture](action-history-archive-images.md) includes
unselected runs and original inputs. Use [checkpoint image ownership](recovery-checkpoint-images.md)
when retaining or releasing physical files.

| Image requirements | Descriptor                                                           | Saved payload                                                  |
| ------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------- |
| Current checkpoint | [Asset checkpoints](recovery-asset-checkpoints.md)                   | [Asset payloads](recovery-asset-payloads.md)                   |
| Retained history   | [Retained asset checkpoints](retained-recovery-asset-checkpoints.md) | [Retained asset payloads](retained-recovery-asset-payloads.md) |
| Archived runs      | [Run asset checkpoints](run-archive-asset-checkpoints.md)            | [Run asset payloads](run-archive-asset-payloads.md)            |

## Save and stage a bundle

[Bundle indexes](recovery-bundle-indexes.md) describe the independently bound
sources. [Bundle files](recovery-bundles.md) cover publication and reopening.
[Canonical bundle capture](action-history-recovery-bundles.md) assembles the
sources from recorded history. [Checkpoint payload publication](action-history-checkpoint-payloads.md)
saves its component files.

Use [canonical staging](action-history-recovery-staging.md) and
[staged bundles](staged-recovery-bundles.md) to prepare a receiving workspace.
[Image installation](recovery-image-installation.md) and
[file operation inspection](recovery-file-operation-inspection.md) cover physical evidence.

## Install and activate

Choose [complete installation](shared-recovery-installation.md) or
[shared-only installation](shared-only-recovery-installation.md) for the receiving
identity. [Local installation](local-recovery-installation.md) restores local rows
when the selected mode permits it.

[Canonical history restoration](recovery-action-history.md),
[current materialization](current-recovery-materialization.md),
[materialization bookkeeping](recovery-materialization-installation.md),
[write blocking](recovery-write-block.md) and
[epoch activation](recovery-epoch-activation.md) describe the guarded activation steps.
