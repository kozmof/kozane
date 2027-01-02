# Local image upload staging

Image uploads reserve their names before publishing files. Migration 0025 adds
`local_image_upload` as device-local metadata with no foreign keys to shared rows.
Each record retains its filename, byte length, SHA-256 hash and progress timestamps.

The Node host copies and validates incoming bytes before reserving a UUID filename.
It commits a pending record before creating directories or files. It then acquires
the database writer lock, writes and syncs a temporary file, and publishes it with
an exclusive hard link. Existing destination names are never overwritten.
Installation verifies the final file's identity, length and hash before marking
the record installed and returning its URL. Symlinked image directories are refused.

File verification owns a path receipt before opening the descriptor. The opened
file and final descriptor and path receipts must retain the same device, inode,
size, modification time and change time. This rejects edits, growth, truncation
and replacement observed after reading the expected bytes, including edits that
restore the modification time. Invalid lengths and hashes are refused before
file I/O. Verification closes its descriptor on success or failure and leaves
newer disk contents intact.

Read-only evidence checks also retain directory identities for the resolved
workspace, managed image directories and any archive used. They recheck those
directories and the workspace alias after reading. Replaced directories, new
symlinks or redirected aliases refuse confirmation even when file bytes and
metadata remain unchanged. Archive fallback uses the same directory receipts and
is refused if a live entry appears during its read. Intended filename, length
and hash are copied before asynchronous work.

Reservation verifies its exact generated fields after insertion triggers and
before commit. The installer rechecks that reservation before disk work. After
installation triggers finish, it verifies the final receipt, published bytes,
safe image directories and absence of a temporary file. Changed publication
retains the pending pin and current disk state without repeating installation.

Reservation, installation and error recording also preserve every manifest owner
and every other upload. Each transaction compares the current protection records
before and after its work. Refused publication rolls back triggered changes.
Separate decisions committed between phases remain intact.

The file is synced before publication. Directory entries are synced where Node
supports directory fsync. Windows skips directory fsync. Filesystem callbacks run
once and are never retried automatically.

## Transfer protection to a card reference

The application card create and update adapters complete installed upload records
in the same transaction as the card write. CLI image creation uses the same
transaction-bound adapter. Completion preserves the recorded filename, length,
hash and installation evidence. A failed statement or commit rolls back both
the card change and staging completion, leaving the pin intact.

Completion snapshots unfinished pins under the writer lock and verifies the
entire selected batch after database triggers finish. Each completed upload must
still have a card reference and other unfinished pins must stay unchanged. A newly
referenced installation introduced by a trigger also refuses completion. Failed
verification rolls back the card write and pin changes together.

Completion also preserves every manifest owner and every upload outside the
selected batch, including completed and abandoned records. Trigger-side additions,
removals or changes to those records refuse completion and roll back dependent
card writes. Only the declared batch may change.

Creation and installation timestamps retain their SQL storage class and value,
including integers outside JavaScript's safe range, exact REAL values, text and
blobs. Completion changes no timestamp values on unrelated pins.

Database completion and pin-name queries run on native SQLite and Node WASM. The
[fixed capture gate](../testing/verification.md#run-the-capture-gates) requires
upload migration, completion and manifest protection tests on every adapter.
Completion tests cover both signed 64-bit timestamp limits, reference and pin
rollback, changed references after triggers and imported pin sets larger than
one query batch.

Completed records retain metadata while live card references protect the bytes.
Pending and installed records pin files even when no card refers to them, until an
installed record [expires](#interrupted-uploads). The
collector and queued deletion worker acquire the same writer lock before reading
references and pins and keep it through their filesystem work. They leave pinned
files and deletion requests alone. Lock contention may refuse a cleanup attempt.
Maintenance contains that failure and a later invocation can try again.

A failed prepared transaction start can leave an active statement in the local
libsql connection. The Node adapter reconnects that idle connection after a
transient start failure and restores required pragmas. It reports the original
failure without entering or retrying the application callback.

## Interrupted uploads

A filesystem failure preserves its pending record and attempts to retain the error.
Temporary files or published bytes remain available for review. If installation
finished but its confirmation failed, the pending record and verified file remain.
CLI card creation releases its upload after a failed card write. It keeps the file for
normal cleanup.

Error recording matches the original pending intent and never overwrites an
existing error. It verifies its final receipt after database triggers finish.
Failed recording preserves the current pin and reports both failures. Separately
committed errors remain intact.

An installed upload that no card uses expires 24 hours after its installation.
Maintenance then abandons its record with a reason and releases its pin. Pending
uploads have no automatic expiry, because their installation is uncertain. List
them and preview recovery with the full filename printed by `doctor` or
authenticated startup.

```sh
kozane image uploads
kozane image recover <filename>
kozane image recover <filename> --apply
```

Recovery requires matching published bytes, an absent temporary file and no
recorded filesystem error. Unsafe paths, symlinks, unreadable or changed files
and unrepresentable timestamps block confirmation. Applying rechecks evidence
under the installer and cleanup writer lock. Contention may refuse a concurrent
command without entering its callback. Recovery never changes files or shared rows.

A pending record becomes installed after confirmation. If a card already refers
to that image, recovery completes only that upload's bookkeeping in the same
transaction. An unreferenced installation keeps its pin for a day. Repeating confirmation
is idempotent. Historical completed records need no new filesystem work.
Abandoned uploads cannot be recovered. Create an image card from a verified URL
to complete its installed pin with the card transaction.

```sh
kozane card add "kozane-image:/api/images/<filename>"
```

Before committing recovery, the host rechecks published bytes, absence of a
temporary file and card-reference presence after database triggers finish. The
final receipt must match the intended state, filename, length, hash, timestamps
and retained evidence. A changed receipt or reference rolls back database changes
and preserves the earlier pin. Changed disk bytes, temporary files and symlinks
remain available for review without repeating installation.

Recovery checks other owners and uploads across its byte reads and confirmation.
A matching installed retry rechecks its original upload record, card-reference
presence and other protection before acknowledging success.

Review blocked or unused uploads before abandoning their pin.

```sh
kozane image abandon <filename> --reason "Reviewed unused upload"
kozane image abandon <filename> --reason "Reviewed unused upload" --apply
```

The default is read-only. Applying preserves the filename, length, hash, error
and installation time and records a separate decision time and reason. Repeating
the same decision makes no changes. Another reason cannot replace it. Completed
records cannot be abandoned. Failed statements or commits retain the prior state
and pin. The shared writer lock prevents release during an active installation.
Reasons must contain valid Unicode. Abandonment also preserves every manifest
owner and every other upload record.

Abandonment verifies the final decision and retained metadata after database
triggers finish. Card-reference presence must still match the inspected state.
Changed intent, evidence, reason, decision time or references roll back the
decision and triggered database changes together. Files stay unchanged and the
earlier pin remains in place.

Abandonment changes no files or card references and does not run cleanup. Live
references still protect abandoned files. Normal maintenance can collect
unreferenced published files and abandoned regular temporary files after 24 hours.
A queued deletion may remove both after references and pins are gone. Untracked
temporary names are left alone. Evidence and decision records remain.

Cleanup checks the managed image, archive and deletion-request directories before
filesystem changes. Symlinked directory components refuse cleanup. The collector
archives only regular files and never replaces an existing retained entry. It
syncs the file, publishes an exclusive hard link and syncs the archive directory
where supported before removing the live entry. An existing hard link to the same
file can finish an interrupted archive. Other entries preserve both paths for
manual review, including separate files with identical bytes.

Deletion requests are empty regular files synced before the card transaction
commits. Their directory is also synced where supported. A failed database commit
can leave a request, but live references and active pins still protect the image.
The worker keeps requests until removals and supported directory syncs finish.
It rechecks the request and observed target identities before unlinking and
acknowledgment. Newer targets and bytes that differ from recorded upload or
manifest hashes preserve their request. Replaced, nonempty or unsafe request
entries remain available for review. See the
[cleanup contract](action-filesystem-coverage.md#production-assets-and-cleanup)
for the external filesystem race limit.

Native subprocess tests stop workers with `SIGKILL` at upload reservation,
temporary creation, writes and syncs, publication, card commits, archiving and
deletion-request boundaries. Fresh processes reopen the database and run cleanup.
Pending pins and committed references still protect their images. Interrupted
archives and committed deletion requests can finish without reinstalling bytes.
Competing processes refuse cleanup while upload or card writers remain paused.
These tests keep the operating system running and do not simulate a power loss.

Captured action tests also stop workers after the handler, retained-owner
publication and staging release, and immediately before and after commit. Fresh
processes reconstruct captured history and verify retained bytes. Intermediate,
deleted and invocation-only images remain protected after the last card
disappears and staging protection is released. Interrupted database actions can
run again using the existing files. File identities and modification times
remain unchanged.

`image uploads --all` includes completed and abandoned records. Startup and
`doctor` report at most five unfinished filenames and their published and
temporary file observations. They never confirm, abandon or retry upload work.
`doctor --fix` also leaves upload records unchanged.

Shared capture, projection validation and restoration exclude upload records.
JSON exports retain all states, including errors and abandoned records. Older
supported dumps import with an empty upload table when it is absent. Imports
validate filenames and metadata and never install files. Image bytes still need
a separate backup. Memory sessions keep their database ephemeral and skip
persistent image cleanup.

Upload staging does not infer history or transfer references. The separate
[manifest ledger](../actions/asset-manifest-retention.md) protects registered owners alongside
upload pins. Normal service startup establishes enrollment. Production capture
registers baseline and effect-set manifests through the
[managed host](../actions/action-workspace-enrollment.md#normal-application-startup).
Low-level embeddings remain responsible for their own capture and retention.
