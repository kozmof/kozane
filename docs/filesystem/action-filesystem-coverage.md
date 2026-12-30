# Filesystem write coverage

Taskspace changes commit local intent before touching disk. Image installation
and recovery publication retain their own reservations before creating files.
Use this inventory to review new filesystem writers alongside mandatory action
guards.

The [writer inventory](action-filesystem-writers.json) records every application
module with filesystem mutation capabilities, file opens, atomic writes or
imports of taskspace mutation helpers. The
[source audit](../../packages/kozane/src/action-filesystem-routing.test.ts) compares
it with application sources during CI. It detects named aliases, namespace calls,
file handle writes and indirect taskspace mutation imports. Computed access and
dynamic imports require review. File opens are included even in readers because
their flags determine whether they can write.

The inventory records capabilities rather than proving transaction ordering.
The integration checks below verify the durable boundaries and failure behavior.
Review new calls within an existing inventoried module against the same rules.

| Boundary      | Affected files and durable evidence                                                                                                                                                                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| taskspace     | Taskspace contents, directory claims, moves, removals and marker corrections. `local_file_operation` commits IDs, paths, path kinds and intent before disk work. Successful verification confirms the original receipt.                                               |
| images        | Immutable image bytes and retained archives. Upload reservations, manifest owners and deletion requests serialize installation and cleanup. Failed publication preserves earlier pins and file evidence.                                                              |
| recovery      | Immutable recovery payloads. Catalog and owner reservations protect required images. Synced temporary files publish through exclusive links. Interrupted temporary and final files remain available for inspection.                                                   |
| readers       | File signatures, bounded recovery expectations, image discovery and pending-operation inspection. Reviewed opens use read flags. These modules publish no filesystem changes.                                                                                         |
| configuration | Workspace configuration, API keys and the final layout configuration update. Atomic replacement persists settings. Directory moves have separate taskspace journal records before the configuration update.                                                           |
| database      | Database backups, explicit file replacement and disposable validation databases. SQLite supplies transaction recovery. Backup and replacement code checks destinations and synchronizes installed files. These operations do not represent taskspace content changes. |
| export        | Explicit JSON and static-site output. The caller chooses the destination. Output has no authority to change the source workspace or replay taskspace operations.                                                                                                      |
| runtime       | Server state, startup locks and authentication state. Exclusive creation and identity checks govern lifecycle cleanup. These files do not describe shared application data.                                                                                           |
| cache         | Tag and treemap caches. Atomic replacement publishes derived data that readers may discard and rebuild.                                                                                                                                                               |
| primitive     | The atomic-write helper creates, syncs and renames a temporary file. Each importing application module appears separately in the inventory with its owning boundary.                                                                                                  |

## Taskspace evidence

File creation records the empty content hash. Saves record the intended UTF-8
hash and supplied file signature. Renames record the source and destination.
Directory operations record marker identity and all planned locations, including
temporary layout locations. Claims record the intended marker hashes before
creating a directory or marker. Follow the
[local operation contract](local-file-operations.md) for explicit recovery and
abandonment.

Namespace correction during `taskspace scan --reattach` uses a `taskspace.file`
intent with operation `rewrite-marker`. Its path identifies `.taskspace.json`.
The intent records the old and intended SHA-256 hashes. The host preserves other
marker fields, checks the attachment and original file before writing, then
verifies the final bytes and receipt before confirmation. This trusted operation
does not make hidden files editable through the file service.

A failed confirmation leaves the changed marker and pending intent. Explicit
file recovery confirms matching current bytes without rewriting the file.
Changed bytes, a different attachment or unsafe paths block confirmation. A
failed disk callback retains its error for review. The original shared
reattachment remains committed if a later marker correction fails.

The host queue serializes this process's taskspace operations. External writers
can still race a final filesystem rename because Node has no conditional rename
against a file identity. Hash and identity checks detect observed changes.
Recovery never overwrites later bytes to force the recorded outcome.

## Verification

The [file journal checks](../../packages/kozane/src/lib/server/taskspace-service/file-operation.test.ts)
cover all five public file mutations, failed intent and confirmation commits,
changed attachments and pending evidence. The
[directory journal checks](../../packages/kozane/src/lib/server/taskspace-service/directory-operation.test.ts)
cover moves, removal, partial deletion and replaced markers. The
[marker checks](../../packages/kozane/src/lib/server/taskspace-service/marker.test.ts)
verify committed hashes before writing, failed publication, recovery without
disk replay, newer bytes and unsafe markers. CLI reattachment checks exercise
the real scan entry point.

## Production assets and cleanup

Default startup reserves baseline image identities in the same transaction that
blocks writes. Validation and activation retain those exact identities. Captured
service roots reserve and retain effect-set images with shared rows, complete
history and upload completion. Invocation-only, intermediate, removed and
unselected images remain protected. Pending transfers and recovery owners keep
their separate durable reservations. Follow the [manifest contract](../actions/action-asset-manifests.md)
for handoff and explicit release.

Cleanup holds the image database writer lock while reading live references,
uploads and every pending or retained owner. It rechecks each zero-byte deletion
request before changing targets and before acknowledgment. Newer targets,
symlinks and observed inode, size, modification-time or change-time differences
preserve the target and pending request. Recorded upload and manifest hashes
remain immutable after completion, abandonment or release. Cleanup checks those
hashes before deleting a known filename, including when a writer resets its
modification time.

Abandoned temporary cleanup also checks the observed file and parent identities
immediately before unlinking. An entry appearing during deletion prevents request
acknowledgment. Directory synchronization makes successful removals durable.
External writers can race the final unlink because Node has no conditional unlink
against file identity. These checks preserve observed changes and do not claim
an atomic compare-and-delete operation against arbitrary external processes.
Explicit memory-session controls keep maintenance from deleting persistent files.

The [cleanup suite](../../packages/kozane/src/lib/server/image-cleanup.test.ts) covers
newer live and archived bytes, replaced requests, symlinks, changed immutable
bytes and temporary-file replacement. The
[production crash suite](../../packages/kozane/src/lib/server/managed-image-crash.test.ts)
uses acknowledged boundaries to kill real managed services at reservation,
before file creation, after linking and installation, and before and after card
commit. It verifies exact protection after reopen and subsequent cleanup.
Separate interruption suites cover
[deletion acknowledgment](../../packages/kozane/src/lib/server/image-crash.test.ts),
[archive publication](../../packages/kozane/src/lib/server/image-crash-archive.test.ts),
[imports](../../packages/kozane/src/lib/server/image-crash-import.test.ts) and
[initialization](../../packages/kozane/src/lib/server/image-crash-initialization.test.ts).
These checks run alongside the existing manifest, upload, handoff and filesystem
source audits. Browser runtime verification remains in CI.
