# Action stamping implementation history

This is the implementation snapshot through commit `955c2c30`. Use the
[active completion checklist](../../plans/action-stamping-tasks.md) for phases 1–5 and the PR
checkpoint, then the [later sync checklist](../../plans/action-sync-tasks.md) for phases 6–9.

Earlier status statements below describe the work at the time they were written.
Later entries can supersede them. The original checklist is retained as evidence,
with completed work labeled and each original open requirement linked to its
current completion task. This document has no active checkboxes.

## Implementation notes

Phases 1–3 are in progress. See the [write inventory](action-stamping-write-inventory.md).
Schema 40 now provides [durable history storage](../../actions/action-history-storage.md) with
publication and immutability constraints. Default capture remains disabled. Production
enrollment and baseline activation remain pending.
An internal origin writer now publishes trusted capture receipts into this
storage in the owning transaction. It validates execution attribution and exact
shared reconstruction, preserves originals and earlier history, and rechecks SQL
receipts after local publication. Persistent activation and enrollment remain pending.
Internal later-set publication now retains independent rebase and authoritative
executions from a completed origin. It preserves original inputs, bindings and
sequences while recording changed or skipped children, and verifies replay
savepoint rollback, failed commits and local publication receipts.
Public opt-in capture hooks now collect SQL effects automatically within the
owning transaction. Temporary guards cover all shared tables, preserve handler
entry order and exact intermediate images, and publish through the durable
writers after removing capture objects. Workspace enrollment, persistent guards
and default application routing remain pending. The Node image adapter now
connects canonical capture to retained effect-set manifests in the same
transaction. Real repair and composition tests cover required, intermediate and
input-only images, file refusal and failed commits. Baseline image activation
remains separate work. The public canonical reader now loads originals and all
completed origin, rebase and authoritative sets in one snapshot. It verifies
record structure and within-set image chains, preserves exact sequences and
feeds packed replay without the prototype ledger. Trusted baseline selection
and recovery installation remain host responsibilities. The public
canonical checkpoint bridge now combines local rows, selected effects, actual
executions and all required originals under one read snapshot. It verifies exact
live reconstruction before hashing and preserves the existing payload formats.
The four checkpoint descriptors can now register atomically with exact catalog
and canonical-row receipts. Matching retries preserve opaque metadata, partial
chains can be completed, and conflicting contents, trigger interference and
failed commits roll back all new registrations. Host baseline authority and
activation remain pending. The Node host can now validate and save
the four registered checkpoint payloads together, retain immutable files after
interruption or a failed commit, and reopen them without source arrays. Image
requirements can now be derived from all four verified sources and an immutable
catalog, including skipped originals, transient effects and active local pins.
The existing Node workflow saves the asset payload and commits protection before
byte verification. Missing-byte and failed-commit retries retain pending pins
after prior transfer release and cleanup. Baseline authority and activation
remain separate work.
Canonical archive capture now combines those four current sources with broader
originals and explicitly requested run contexts under one read snapshot. It
preserves unselected roots and skipped inputs, checks independent run baselines,
counts and provenance, and hashes after successful read cleanup. Archive
registration, file retention and broader manifest assembly use separate steps.
The archive image producer now derives current and broader requirements from
all six verified sources. It preserves per-run coverage and all archived inputs,
omits unrelated catalog entries and feeds the existing eight-file image workflow.
Native checks reopen the saved sources, commit broader protection before transfer
release and preserve pending pins through cleanup, missing bytes and failed commits.
The complete Node assembly workflow now saves all eight registered canonical
payloads, publishes their index and reopens the full bundle before success. It
owns inputs and limits eagerly, validates every SQL endpoint before file work,
tracks source and directory identities and preserves interruption evidence and
prior image owners for explicit retries. Workspace enrollment and activation
remain pending.
The destination staging coordinator now connects complete or shared-only rows,
protected image installation and artifact retention under an explicit receiving
identity. It verifies the completed destination before success, preserves earlier
durable stages and later edits on retry, and revalidates complete artifact sets
without the source workspace.
Canonical history restoration now installs archived originals and sealed runs
from those destination artifacts. It validates complete origins and independent
SQL endpoints, preserves exact sequence integers and effect attribution, and
rolls back ledger and sequence changes together. Matching retries preserve later
history and receiving edits. The Node host rechecks all nine files, retained
destination protection and physical image bytes under the writer lock.
Schema 41 now persists immutable initial materialization bookkeeping after exact
projection and restored-history verification. The Node host rechecks destination
artifacts and images before commit. Matching retries preserve later receiving
edits, and the record stays outside portable snapshots and JSON exports.
Activation preflight now verifies that record with the exact restored ledger,
sequence head, current shared rows and destination artifacts and images. It
protects every managed row and sequence through host verification without
granting write authority. Schema 42 now provides opt-in persistent recovery write
blocking for shared and history rows, including captured no-op handler entry.
Verified blocks preserve local observations and survive connections and restarts.
Schema 43 now tracks transaction-owned nested handlers and history publication
without granting authority. See [capture scope ownership](../../actions/action-capture-scope.md)
and [initial recovery bookkeeping](../../recovery/recovery-materialization-installation.md).
Schema 44 now activates verified recovery epochs for canonical captured writes.
Persistent guards admit handler and publication phases, protect authority through
capture and retain later work on matching retries. Direct writes stay blocked.
Default capture routing, general epoch transitions and mutable sync selections
remain pending. See [recovery epoch activation](../../recovery/recovery-epoch-activation.md).
Schema 45 now retains dense applied-history ordering for activated recovery.
Activation seeds the initial selection and canonical capture appends each
completed run atomically. A public reader verifies the initial prefix, authority
and exact live reconstruction for subsequent checkpoint capture in one snapshot.
Repeated roots retain every applied run in order. Reconciliation and general
epoch transitions remain pending. See
[current recovery materialization](../../recovery/current-recovery-materialization.md).
Native process-death checks now cover activated canonical capture through image
ownership, staging release, completed capture and both sides of commit. Fresh
connections verify exact rollback or durable publication, ordered history,
sequence counters, image bytes and cleanup contention with the source offline.
`captureActiveRecoveryCheckpoint` now binds subsequent checkpoint identity to the
trusted activation and reads its current selection and four formats in one
snapshot without caller-supplied arrays or callbacks.
Successive checkpoint integration now verifies registration, file-save refusal,
retry with original payloads and reopening after later captured writes. Native
and WASM SQL validation preserve active authority and earlier saved checkpoints.
The Node host can now prepare all four validated checkpoint files before catalog
registration. It refuses existing or concurrent registration and preserves
completed files after interrupted publication transactions. A fresh process can
register independently retained descriptors and reopen without captured arrays.
An unregistered loader now verifies all four prepared files before registration.
It refuses incomplete prefixes, temporary evidence and concurrent registration
without changing catalog rows, and rechecks exact file identities after SQL validation.
Native process-death checks now cover prepared checkpoint temporary files,
publication and both sides of commit. They preserve exact SQL state and retained
evidence, reuse completed prefixes and verify descriptor-only restart after all
four files are complete.
Prepared checkpoint registration now joins final file checks and all four
descriptor writes under one writer transaction. Matching retries revalidate
files, matching concurrent registrations are acknowledged and failed commits or
changed files preserve the prior catalog state.
Native registration process-death checks now verify both sides of the final
commit. Restart either registers the original prepared checkpoint or acknowledges
all four committed records, then preserves exact observations on another retry.
The Node host can now derive canonical image requirements directly from four
saved, registered checkpoint files and a trusted image catalog. It verifies the
complete source chain without captured arrays, reads no image bytes and preserves
existing catalog and image ownership while deriving requirements.
The Node host can now derive, register and save a current checkpoint image
manifest through one explicit workflow. It bounds the output before registration,
retains original source catalogs and file identities across phases, preserves
earlier protection on refusal and supports matching retries without captured arrays.
Native image-manifest process-death checks now cover registration, temporary
files, publication and both commits. They preserve prior protection and exact
source state, retain temporary evidence and resume completed files from trusted
metadata alone without captured arrays or image-byte reads.
The Node host can now save the manifest and commit checkpoint image protection
through one explicit reservation workflow. It binds source and manifest evidence
through the final check, preserves prior owners and keeps missing bytes retryable
behind pending protection until separate byte verification succeeds.
The combined retention workflow now continues from durable reservation through
physical byte verification and final source checks. It keeps prior owners and
pending protection after missing bytes or failed commits, rechecks bytes on
matching retries and can complete after restart without captured arrays.
Native process-death checks now cover pending reservation, physical image reads
and retained-owner publication. They verify writer exclusion while paused,
durable owner states across both commits and matching restart without changing
prior protection or prepared artifacts.
The Node host can now coordinate staged history restoration, bookkeeping, write
blocking and activation through one resumable destination workflow. It retains
the nine artifact identities across separately committed phases and preserves
later captured work when acknowledging an already active destination.
Native process-death checks cover both sides of all four activation workflow
commits. They observe committed progress through fresh connections, verify writer
exclusion before commit and resume from destination artifacts with the source
offline, preserving earlier observations, image protection and file identities.
Portable activation progress inspection now verifies staging, restored history,
initial bookkeeping, write blocking and activation through one read snapshot
without writes or validation database allocation. It refuses inconsistent
committed prefixes and returns current materialization after later captured work.
The Node host can now inspect those phases directly from nine bounded destination
artifacts and retained image bytes, without source access, writers or validation
database allocation. It binds file and directory identities, accepts verified
archives only while live paths stay absent and preserves all interruption evidence.
Fresh native workers now inspect each committed activation prefix while its
writer is paused and after process termination. Concurrent activation can finish
while an inspector reads images from an earlier WAL snapshot. Repeated inspection
preserves SQL observations and artifacts, including after later captured work.
The CLI now exposes read-only staged recovery inspection with an independently
retained version 1 expectations file and all nine explicit read limits. It opens
the persistent workspace database, verifies destination artifacts and images and
reports a compact phase summary without migrations or captured payload output.
The CLI can now activate a staged destination through an explicit `--apply`
command using the same independently trusted expectations. It binds workspace,
database and input identities around each transaction, validates in isolated
temporary databases and preserves committed phases across retries and process death.
The CLI can now inspect retained canonical roots and their selected runs using
the same trusted recovery expectations. It verifies progress and history in one
read snapshot, preserves exact sequence strings and omits action inputs and row
contents. Retained history is distinct from current selection and does not grant
automatic retry or hub outcome authority.
Portable origin inspection now matches an independently retained invocation,
complete binding map and capture stamp in one read snapshot. It refuses request
mismatches and effect-set identity collisions, preserves original history after
later runs and reports absence only when both identities are unused. It grants
no automatic retry or hub outcome authority.
The CLI now matches those independently retained origin requests against the
same verified recovery snapshot. It binds a separate bounded version 1 request
file, reports compact matching or absent metadata without payload contents and
refuses request mismatches or observed file replacement.
Native process checks now match independently retained finalized requests while
capture writers are paused and after termination. They distinguish absent
uncommitted history from a committed origin whose caller lost its reply, retain
request file identities through retries and verify that a resumed writer can
commit after another process observes absence. Fresh core and CLI inspection
preserves SQL sequences, image protection and files.
The Node host can now discover image descriptors from a completed canonical
capture without a supplied catalog. It reads only required existing live or
archived files under the writer lock and uses the existing atomic image publisher.
Released name identities remain enforced, no-op capture avoids image reads and
failed discovery or retention preserves prior SQL and ownership. Default routing
and initial baseline image authority remain pending.
Portable recording sessions now join sequential roots and trusted host preflight
under one outer transaction. Independent root savepoints preserve handled rollback
while boundary failures, overlapping calls and outstanding work prevent commit.
The Node repair runner can join a recording session so origin preflight, repair,
canonical history and retained image ownership share the same commit.
Version 1 client envelopes and sync classifications have compile-time coverage.
Versioned registry selection, complete routing checks, replay-safe allocation
bindings, import timestamp resolution and the tagged row codec are implemented
and unit-tested. Production application routing, system envelopes, persistence
and write-path integration remain pending. The persistent capture, unconstrained
projection and lossless installation prototype passes on libsql and Node WASM.
Browser verification is assigned to CI and remains required before activation.
Skipped-insert upserts have been removed. Direct layer, partition and scope
service writes now use adapter transactions and expose
transaction-bound variants. An opt-in execution scope now provides handler-entry
ordering, scoped bindings, ownership checks and a failure latch shared by core
transaction-bound services. Caught child, SQL and pre-SQL service failures abort
the root after outstanding work settles. Production action attribution and
application routing remain pending. The opt-in
`system.compose` implementation now records direct child envelopes and IDs,
provides registered readers and sequential dispatch, and replays without the
recording callback. Existing `composeWrite` callers still need migration. Capture
guards remain disabled.

The live `layer move` command now uses a registered read helper and a version 3
composition child for `layers.reorder`. It preserves CLI reference resolution
and output, captures the full resolved ID list, and replays without repeating
name or default-namespace lookup. Native and Node WASM tests cover rollback,
request and hook ownership, and changed replay state. The strict capture gate
requires the suite on every adapter, including browser execution in CI. Ordinary
workspaces use an in-memory group. Production capture routing remains pending.

Live scope deletion and membership commands now use a registered reader and
version 3 composition children. They record full IDs, preserve namespace checks
and CLI output, and replay without resolving short references again. Tests cover
workspace deletion cascades, retained local attachments, no-op capture and atomic
rollback after SQL, capture and commit failures. The portable suite runs on native
and Node WASM and is required in the browser CI capture gate. Scope and layer
commands share action setup. Production capture routing remains pending.

Live warp deletion and inventory rename and deletion commands now use registered
readers and version 3 children. They preserve namespace selection, reference
resolution, ordering and CLI output. Inventory deletion releases stored cards
without changing their positions or exact timestamps. Native and Node WASM tests
cover changed replay state, name limits, no-op renames, local evidence, request
and hook ownership, and SQL, capture and commit rollback. The portable suite is
required in browser CI. Production capture routing remains pending.

Live inventory put and take commands now use registered readers and version 3
storage children. They derive the namespace from the selected cards, preserve
CLI refusals and placement output, and record full IDs and explicit clamped
coordinates. Native and Node WASM tests cover displaced cards, glue cleanup,
exact timestamps, no-op storage, owned inputs and hooks, ambiguous replay
references, retained local metadata and atomic SQL, capture and commit rollback.
The portable suite is required in browser CI. Production capture routing remains
pending.

Live card layer and partition commands now use a registered reader and version 3
assignment children. They record full card, namespace and target IDs while
preserving name matching, output ordering, stacking rules and CLI refusals.
Native and Node WASM tests cover exact timestamps, retained storage, glue and
attachments, no-op capture, owned references and hooks, changed replay targets,
and SQL, capture and deferred commit rollback. Scope, inventory transfer and
assignment helpers now share card-array copying. The portable assignment suite
is required in browser CI. Production capture routing remains pending.

Live card move and edit commands now use registered readers and version 3
children. Moves record concrete positions after relative offset resolution and
workspace clamping. Text edits retain service validation, normalization, recorded
clocks and inventory refits. Native and Node WASM tests cover exact unchanged
timestamps, no-op capture, changed replay state, owned fields, context and hooks,
clock refusal, and SQL, capture and deferred commit rollback. The portable suite
is required in browser CI. Production capture and managed-image retention
routing remain pending.

Live warp and inventory add commands now use a registered namespace reader and
version 3 creation children. Entity IDs are recorded in generated bindings and
reused during replay after baseline restoration. Default CLI action bindings now
use UUIDv7 from the same pinned package version as core, preserving warp numbers
and inventory listing order. Native and Node WASM tests cover selection, owned
inputs, context and hooks, local evidence, exact entity ID replay, allocation
refusal, SQL, capture and deferred commit rollback, and ordering alongside legacy
record writes under a fixed clock. The portable creation suite is required in
browser CI. Production capture routing remains pending.

Live card glue and unglue commands now use registered readers and version 3
children. Additive expansion preserves workspace index order. List alignment
reads after the glue child and records a second child with concrete positions.
Replay reuses recorded membership, group identity and positions after references
or current group state change. Native and Node WASM tests cover orphan cleanup,
pinned widths, owned inputs, context, metrics and hooks, exact timestamps, local
attachments, allocation refusal and atomic SQL, capture and commit rollback.
They also verify the existing 2,000-card limit and bounded aligned writes. The
portable glue suite is required in browser CI. Production capture routing
remains pending.

Live layer add, rename and delete and partition add and delete now use a
registered reader and version 3 children. Creation binds generated IDs, and
existing targets are recorded as full IDs. Name validation, duplicate-name
wording, default deletion refusals, card reassignment and output remain intact.
Native and Node WASM tests cover replay after changed references and defaults,
exact timestamps, local metadata, owned inputs and hooks, and SQL, capture and
deferred commit rollback. The portable suite is required in browser CI.
Production capture routing remains pending.

Live card namespace moves now use a registered reader and a version 3 child
with full card and namespace IDs. Multiple missing destination partition or
layer names receive distinct name-based ID bindings and stable creation order.
Single-name creation
retains the historical paths in contracts 1, 2 and 3. Native and Node WASM tests
verify exact historical names, layer positions after reversed reads, changed reference prefixes,
storage release, glue cleanup, taskspace ownership, exact timestamps, local
metadata and rollback with fresh retries. The portable suite is required in
browser CI. Production capture routing remains pending.

Live namespace creation and default selection now use version 3 children.
Creation binds the namespace, default partition and default layer identities
atomically. Default selection resolves references through a registered reader
and records the full ID. Native and Node WASM tests cover replay after changed
defaults and ambiguous prefixes, unchanged timestamps and local metadata,
validation, owned inputs and hooks, and rollback with fresh retries after
allocation, SQL, capture and deferred commit failures. Browser execution is
required in CI. Production capture routing and managed-image history
integration remain pending.

Live scope creation now records a version 3 child with a generated scope ID.
It stays workspace-wide and works without namespaces. Native and Node WASM
tests cover name validation and uniqueness, exact duplicate-name wording,
identity replay after defaults change, owned inputs and hooks, exact timestamps,
retained local metadata and rollback with fresh retries. Capture conflicts and
SQL failures keep their own errors. The existing portable scope suite remains
required in browser CI. Production capture routing remains pending.

Live single-card database creation now uses a registered reference reader and a
version 3 child. It records full targets, the generated card ID and one clock
for both creation timestamps. Native and Node WASM tests cover changed defaults
and reference prefixes, namespace and scope checks, exact existing timestamps,
retained local metadata, owned inputs and hooks, and rollback with fresh
retries after SQL, membership, capture, commit and allocation failures. Browser
execution is required in CI. Image upload and cleanup keep their existing host
workflow. Creation and text edits complete referenced local uploads atomically
through an owned host callback before capture publication. Replay leaves local
upload records unchanged. SQL, callback, publication and commit failures roll
back both shared changes and local completion. Production capture and
managed-image history integration remain pending.

Live CLI card squash now records one version 4 `cards.createBatch` child after
the shared creation reader resolves full targets. Parsed fragments and coordinates
are recorded, with generated inventory and card IDs and one timestamp across
insert chunks. Splitting, namespace inventory numbering, layout, scope membership
and output stay in place. Contracts 1, 2 and 3 reject the new intent. Version 4
initially supports schema 39 without changing the database schema or export
format. Native and Node WASM tests cover replay under reversed reads, changed
defaults and names, nested composition, exact retained metadata, owned requests,
validation and rollback after allocation, SQL, capture and commit failures.
Packed consumers check the public API on both adapters. Browser execution remains
assigned to CI, and production capture routing remains pending.

Live CLI card deletion now uses a registered workspace-wide reader and one
version 3 `cards.remove` child with full namespace and card IDs in caller order.
It retains duplicate, namespace and size refusals, glue cleanup, scope cascades,
exact timestamps and local metadata. Owned host callbacks capture image references
and queue requests before capture publication. Cleanup runs after commit and
checks remaining references and retained protection. Failed capture or commit
can leave safe pending requests while shared deletion rolls back. Shared replay
does not run local image work. Native and Node WASM tests cover replay after
ambiguous prefixes and changed defaults, reversed reads, owned inputs and hooks,
and rollback with fresh attempts. Native filesystem tests cover last-reference
and archived image cleanup, retained manifests, memory mode and queue failures.
Browser execution remains assigned to CI. Production capture and managed-image
history integration remain pending.

Live CLI namespace deletion now resolves its target through the registered
namespace reader and records one version 3 `namespaces.remove` child. Cascades,
surviving cross-namespace glue, global scopes, unplaced taskspaces, exact card
timestamps and local attachments remain intact. Default replacement uses the
lowest current surviving namespace ID, and the final namespace can be deleted.
Owned host callbacks capture images across all partitions and queue cleanup
before capture publication. Cleanup runs after commit while shared replay leaves
local images and requests unchanged. Native and Node WASM tests cover changed
names, ambiguous prefixes, reversed reads, current-default replacement, owned
inputs and callbacks, and rollback with fresh retries after SQL, local work,
capture, allocation and deferred commit failures. Native host tests cover
foreign references, archives, retained protection, queue failures and memory
mode. Browser execution remains assigned to CI. Production capture and
managed-image history integration remain pending.

Live taskspace scan cleanup now records one version 5 `taskspaces.prune` root
per missing shared record. Its closed envelope contains only the full taskspace
ID. It preserves unplaced cleanup without namespaces, already-absent no-ops,
card-link clearing, local attachments, exact timestamps and per-record partial
progress. Replay does not repeat filesystem discovery. Version 5 initially
supports schema 39 and keeps contracts 1–4 unchanged. Native and Node WASM tests
cover exact rows, local authorities, replay, nested composition, owned requests
and hooks, compatibility and SQL, capture and commit rollback with fresh
attempts. Packed consumers check the public API on libsql and WASM. CLI tests
cover retained local files, observations, card timestamps, partial failure and
reattachment. Browser execution remains assigned to CI. Production capture and
the remaining scan observation and creation integration remain pending.

Live taskspace scan reattachment now records one version 6
`taskspaces.reattach` root per discovered orphan. The envelope contains the full
marker identity, exact name and selected namespace or explicit null. One bound
creation clock supplies both shared timestamps without allocating entity IDs.
An owned host callback updates local attachment metadata in the same transaction
before capture publication. Shared replay leaves destination attachments untouched
and refuses a missing selected namespace without choosing a fallback. Native and
Node WASM tests cover exact rows, epoch zero, compatibility, nested replay, owned
requests and callbacks, and SQL, clock, local work, capture and commit rollback.
Packed consumers check the public version 6 API on both drivers. CLI tests cover
unplaced markers without namespaces, exact names, retained files, per-orphan
rollback, continued scanning and namespace marker rewrites. Browser execution
remains assigned to CI. Production capture remains pending.

Live HTTP layer creation, rename, removal and reordering now use prepared
version 3 roots through the application service adapters. Preparation owns full
route IDs, original bodies, context, bindings and capture hooks. Creation binds
the layer ID. Existing duplicate-name errors, default deletion refusals, card
reassignment, stacking replies and full-order validation remain intact. SQL,
capture, allocation and deferred commit failures roll back with fresh attempts.
Native and Node WASM tests cover shared replay, no-change update effects, exact
timestamps and local authorities. Native endpoint tests exercise actual captured
requests and unchanged replies and errors. Browser execution remains assigned
to CI. Production capture and durable history remain pending.

Live HTTP partition creation, rename and removal now use prepared version 3
roots through the application adapters. Layer and partition roots share input,
context, binding and capture-hook ownership. Creation binds the partition ID,
and removal preserves current-default card reassignment with exact retained
fields. Native and Node WASM checks cover shared replay, changed defaults,
local authorities, no-change updates, getter reads and SQL, publication, commit
and allocation rollback with fresh attempts. Existing layer tests verify the
shared preparation refactor. Native endpoint tests cover actual captured
requests and unchanged replies and errors. Browser execution remains assigned
to CI. Production capture and durable history remain pending.

Live HTTP warp creation, position updates and removal now use prepared version 3
roots through the application adapters. Warp, layer and partition roots share
input, context, binding and capture-hook ownership. Creation binds the warp ID.
Validation, configured clamping, whole-pixel rounding, complete row replies,
namespace checks and marker ordering remain intact. Native and Node WASM tests
cover original inputs, destination-context replay, exact retained rows, local
authorities, no-change updates, getter reads and SQL, publication, commit and
allocation rollback with fresh attempts. Existing layer and partition suites
verify the preparation refactor. Native endpoint tests cover actual captured
requests and unchanged replies and HTTP errors. Browser execution remains
assigned to CI. Production capture and durable history remain pending.

Live HTTP inventory creation, updates, removal, stowing and taking now use
prepared version 3 roots through the shared service boundary. Creation binds
the inventory ID. Original nested arrays, context, route IDs and capture hooks
are owned before entry. Existing name and position validation, slot planning,
displaced placements, glue cleanup, card release and replies remain intact.
Native and Node WASM tests cover full-ID replay, destination limits, no-change
history, exact retained timestamps and local authorities, getter reads and SQL,
publication, commit and allocation rollback with fresh attempts. Existing resource
and storage suites verify the shared preparation change. Native endpoint tests
cover actual captured requests and HTTP compatibility. Browser execution remains
assigned to CI. Production capture and durable history remain pending.

Live HTTP glue creation and removal now use prepared version 3 roots through
the shared service boundary. The original card selection and order, namespace,
context, bindings and capture hooks are owned before entry. Creation binds the
new group ID. Existing membership replacement, surviving groups, orphan cleanup,
stored-card refusals and cleared-card replies remain intact. Native and Node WASM
tests cover exact retained card fields and local authorities, full-ID replay,
getter reads, no-effect removal history and SQL, publication, commit and allocation
rollback with fresh attempts. Native endpoint tests verify captured requests and
HTTP compatibility. Existing resource, grouping and storage suites verify the
shared preparation change. Browser execution remains assigned to CI. Production
capture and durable history remain pending.

Live HTTP scope creation, rename, board removal, membership changes and area
changes now use prepared version 3 roots through the shared service boundary.
Creation remains global without namespaces and binds the scope ID. Rename stays
global, board removal retains other references, and area creation binds its ID.
Original bodies, arrays, rectangles, route IDs, context and capture hooks are
owned before entry. Existing names, membership checks, area ownership, configured
limits and replies remain intact. Native and Node WASM tests cover full-ID replay,
destination clamping, no-op history, exact retained timestamps and local
authorities, getter reads and SQL, publication, commit and allocation rollback
with fresh attempts. Native endpoint tests verify captured requests and HTTP
compatibility. Existing resource and scope suites verify the shared preparation
change. Browser execution remains assigned to CI. Production capture and durable
history remain pending.

Live HTTP namespace creation now uses a prepared version 3 root through the
shared service boundary. It owns the original body, database, context, bindings
and capture hooks before entry and binds all three created entity IDs. Duplicate
names, initial partition and layer defaults, existing namespace default selection
and complete replies remain intact. Native and Node WASM tests cover creation
without namespaces, exact retained shared rows and local authorities, getter
reads, full-ID replay, missing bindings, identity collisions and SQL, allocation,
publication and deferred commit rollback with fresh attempts. Native endpoint
tests verify captured requests and HTTP compatibility. Existing resource, CLI
namespace, revision and refresh tests cover the shared preparation change.
Browser execution remains assigned to CI. Production capture and durable history
remain pending.

Live HTTP card position, layer, partition and front/back stacking writes now use
prepared version 3 roots through the shared service boundary. Original arrays,
nested positions, route IDs, context, bindings and capture hooks are owned before
entry. Canvas clamping, rounding, relative stacking, current destination bounds,
namespace and target checks, stored-card behavior and replies remain intact.
These writes allocate no entity IDs or clocks. Native and Node WASM tests cover exact
retained card fields, historical timestamps and local authorities, full-ID replay,
destination context and stacks, getter reads, no-op history and SQL, later-batch,
publication and deferred commit rollback with fresh attempts. Native endpoint
tests verify captured requests and HTTP compatibility. Existing resource, card
record and CLI assignment and position suites cover the shared preparation
change. Browser execution remains assigned to CI. Production capture and durable
history remain pending.

Live HTTP card namespace moves now use a prepared version 3 root through the
shared service boundary. Source and destination IDs, original card arrays,
context, bindings and capture hooks are owned before entry. Missing partition
and layer names receive stable bound IDs while single-name paths retain their
legacy behavior. Exact historical names, current destination stacking, storage
release, glue cleanup, taskspace ownership, scope memberships, retained card
fields and replies remain intact. Native and Node WASM tests cover full-ID
replay, reversed reads, matching targets, changed allocation layouts, local
authorities, getter reads and SQL, allocation, later-batch, publication and
deferred commit rollback with fresh attempts. Native endpoint tests verify
captured requests and HTTP compatibility. Existing resource and CLI namespace
move suites cover the shared preparation change. Browser execution remains
assigned to CI. Production capture and durable history remain pending.

Live HTTP card splitting now uses a prepared version 3 squash root through the
shared service boundary. It owns the original body, namespace, context, bindings
and capture hooks before entry. The inventory and piece IDs and one nonzero
creation clock are bound. Inherited fields and scopes, stored pieces, layout,
current inventory numbering, stacking, glue cleanup, source deletion and complete
replies remain intact. Native and Node WASM tests cover exact retained rows and
local authorities, bound replay, destination context and rows, owned inputs and
hooks, getter reads, invalid clocks and SQL, allocation, clock, later-batch,
publication and deferred commit rollback with fresh attempts. Native endpoint
tests verify captured requests, identities, the shared clock and HTTP
compatibility. Existing resource and composite suites cover the shared
preparation change. Browser execution remains assigned to CI. Production capture
and durable history remain pending.

Live HTTP card creation now uses a prepared version 3 root through the shared
service boundary. It owns routing, original input, context, bindings, capture
hooks and local completion before entry. Creation binds the card ID and one
nonzero shared clock while preserving normalization, configured positions,
default and explicit layers, stacking, scopes, automatic storage and complete
replies. Upload pins complete in the same transaction before capture publication.
Shared replay leaves destination upload bookkeeping untouched. Native and Node
WASM tests cover exact retained rows and local authorities, opaque pin timestamps,
completion ordering, bound replay, owned inputs and callbacks, getter reads and
SQL, allocation, clock, local work, publication and deferred commit rollback with
fresh attempts. Native endpoint tests verify captured requests, storage, real pin
completion and HTTP compatibility. Existing resource, CLI creation and upload
completion suites cover the shared preparation change. Browser execution remains
assigned to CI. Production capture, durable history and managed-image history
integration remain pending.

Live HTTP card updates now use a prepared version 3 root through the shared
service boundary. Full namespace and card IDs, original input, context, bindings,
capture hooks and local completion are owned before entry. Text requests bind
one nonzero clock, unchanged normalized text retains its timestamp, and field
edits preserve both historical timestamps without clocks. Existing position and
width handling, layer restacking, explicit stacking overrides, inventory refits
and complete replies remain intact. Upload completion runs before capture
publication while shared replay leaves destination pins untouched. Native and
Node WASM tests cover exact shared rows and local authorities, owned inputs and
callbacks, getter reads, no-change effects, no-effect layer history, bound replay
and SQL, clock, local work, publication and deferred commit rollback with fresh
attempts. Native endpoint tests verify captured requests, refit replies, real pin
completion and HTTP compatibility. Existing resource, CLI card change and upload
completion suites cover the shared preparation change. Browser execution remains
assigned to CI. Production capture, durable history and managed-image history
integration remain pending.

HTTP card deletion now uses prepared version 3 roots for both endpoints. See
[HTTP card deletions](../../actions/action-composition.md#http-card-deletions) for the shared
boundary, host image work and verification. Production capture remains pending.

Outer namespace administration services now use prepared version 3 roots. See
[namespace administration services](../../actions/action-composition.md#namespace-administration-services)
for retained behavior and verification. Production capture remains pending.

Database-only taskspace service adapters now use prepared version 3 roots. See
[database-only taskspace services](../../actions/action-composition.md#database-only-taskspace-services)
for retained behavior and host workflow boundaries. Production capture remains
pending.

HTTP taskspace deletion now uses a prepared shared root when its directory is
kept or missing. See [HTTP taskspace removal with retained directories](../../actions/action-composition.md#http-taskspace-removal-with-retained-directories)
for host checks, retained attachments and verification. Managed directory deletion
and production capture attribution remain separate.

Compatibility HTTP taskspace rename now uses a prepared shared root when its
directory is kept or its normalized label is unchanged. See
[HTTP taskspace labels with retained directories](../../actions/action-composition.md#http-taskspace-labels-with-retained-directories)
for the atomic reply, retained observations and replay boundary. Managed directory
moves and production capture attribution remain separate.

Live managed HTTP taskspace deletion now confirms through a prepared shared root
after its journaled disk work. See [HTTP managed taskspace deletion](../../actions/action-composition.md#http-managed-taskspace-deletion)
for the atomic confirmation and recovery boundary. Remaining reviewed recovery writes and
production capture attribution remain pending.

Reviewed recovery of completed managed directory removal now confirms through a
prepared shared root. See [reviewed taskspace removal recovery](../../actions/action-composition.md#reviewed-taskspace-removal-recovery)
for receipt checks, read-only retries and concurrent confirmation. Other recovery
writes and production capture attribution remain pending.

Live managed HTTP taskspace rename now confirms through a prepared shared root
after its journaled directory move. See [HTTP managed taskspace rename](../../actions/action-composition.md#http-managed-taskspace-rename)
for bound clocks, atomic local publication and the recovery boundary. Completed
moves also support reviewed recovery. Production capture attribution remains pending.

Reviewed recovery of completed managed directory renames now uses a prepared
shared root with one bound clock. See [reviewed taskspace move recovery](../../actions/action-composition.md#reviewed-taskspace-move-recovery)
for atomic path confirmation, retained evidence and idempotent retries. Layout
recovery remains local-only. Creation uses the boundaries described below.
Production capture attribution remains pending.

HTTP taskspace creation now commits shared identity and pending claim intent
through a prepared root before disk work. Failed directory claims use guarded
compensation. See [HTTP taskspace creation and claim compensation](../../actions/action-composition.md#http-taskspace-creation-and-claim-compensation)
for ordering, retained evidence and verification. Production capture attribution
remains pending.

CLI taskspace creation now uses a version 7 exact-name root with explicit nullable
scope selection and verified local intent before disk work. See
[CLI taskspace creation with exact names](../../actions/action-composition.md#cli-taskspace-creation-with-exact-names)
for replay, compensation and verification. Production capture remains pending.
Compatibility claim calls without creation options now use the same exact-name
root and guarded compensation. The claim API has no raw shared write fallback.

CLI JSON import now uses one version 3 shared root with atomic host-local
replacement. See [CLI JSON import](../../actions/action-composition.md#cli-json-import) for
timestamp bindings, replay, retained CLI behavior and verification. Production
capture and managed-image history integration remain pending.

Workspace initialization and temporary-memory startup now seed their initial
namespace through one version 3 composition with bound identities and default
selection. See [workspace namespace seeding](../../actions/action-composition.md#workspace-namespace-seeding)
for admission, rollback, replay and host checks. Restartable initialization and
production baseline activation remain pending.

Connection setup now enables and verifies foreign keys and recursive triggers in
the Node host, WASM parity adapter and restoration worker. Opt-in action scopes
repeat setup before handlers and verify again after completion. Libsql and Node
WASM tests cover recycled connections, entry refusal and rollback when settings
change. Browser runtime verification remains pending.

Opt-in replay transactions now isolate each root with a savepoint and a fresh
execution scope. Compositions can use the same session. Failed roots roll back
before later roots enter. Savepoint boundary failures, overlapping calls and
unfinished roots abort the outer transaction even when caught. Production
reconciliation, outcome handling and failure classification remain pending.

Guarded action handles now bind generated IDs in the namespace, partition, layer,
scope, scope-area, warp, inventory, glue and card record helpers. Single and batch
card creation bind their shared timestamps. Text updates bind clocks while
preserving unchanged-text timestamps. Taskspace record creation and label edits
also bind IDs and clocks. Raw SQL allocations and production action routing still
need integration before activation.

Stacking, squash, layer and partition removal, board scope removal and namespace
administration now reuse caller-owned transactions through `InTx` variants. Their
service failures share the active root latch. Squash binds inventory and piece
IDs and timestamps to the source card and segment roles. Production stamping
remains pending.

The opt-in service registry now installs real handlers for every declared
syncable database kind and `system.compose`. Version 1 supports schemas 19–39.
Versions 2 and 3 support schemas 20–39 and require explicit host recovery
registrations for the five local-only file kinds. Version 3 registers
`system.import` and supports imports as composition children. Version 4 adds
`cards.createBatch` on schema 39 with the same recovery requirements. Production
capture routing, durable recovery and persistence remain pending.
Version 5 adds workspace-wide `taskspaces.prune` on schema 39 while retaining
the earlier contracts and the same five file recovery registrations.
Version 6 adds discovered shared identity reattachment on schema 39 with the same
recovery requirements and earlier contracts unchanged.

Version 7 adds exact-name creation with explicit nullable scope selection on schema 39. Earlier contracts remain unchanged.

The public `@kozane/core/actions` entry now exposes opt-in version 3–7 service
execution, binding providers, composition and replay sessions. Portable capture
tests use the same scope and provider ownership through the public entry. Packed
libsql and Node WASM consumers cover imports, batch creation, explicit repair,
replay and failed publication. This entry does not install production capture tables or activate
guards. Production CLI capture routing remains pending.

`system.repair` now accepts the explicit `inventories` target and runs the real
workspace-wide repair service in its action transaction. Replay can resolve
changed rows or a no-op while preserving the original request and timestamps.
Live CLI inventory repair and the separate post-import repair now use version 3
`system.repair` roots through the shared CLI action setup. Each root records the
explicit workspace-wide inventory target, including no-op execution, without
entity, child or clock bindings. Ordinary calls use in-memory groups. Repair
retains timestamps, local metadata and CLI output. Post-import repair still runs
after the legacy import commits. Failed repair preserves imported rows and the
backup. Native and Node WASM tests cover global repair, legacy half placements,
reversed-read replay, exact signed 64-bit timestamps, owned routing and hooks,
and SQL, capture and commit rollback with fresh retries. Browser execution is
required in CI. Production capture, persistent history and managed-image retention
remain pending.

An opt-in standalone repair runner now connects that action to required trusted
capture hooks and atomic image ownership. It shares import's publication guard,
binds the workspace directory, drains pending publication before rollback and
preserves exact local protection. Native tests cover actual repair, no-op
execution, unchanged card timestamps, all 17 protected local tables and image,
SQL, publication and commit failures with fresh retries. Production CLI capture
routing remains pending.

Standalone repair now has native process verification at six acknowledged
boundaries through commit. Reopened databases preserve exact schema, rows, local
authorities and signed 64-bit card timestamps. Tests verify fresh-process retries,
one completed capture and retained image owner, persistent guards, integrity,
cleanup contention and unchanged queued files. Durable outcome lookup remains
pending.

An internal Node import staging helper now protects existing incoming image files
before shared execution. It owns the input and selected catalog, commits a
reservation bound to the action ID and shared input, then verifies bytes under
the image writer lock. Failed verification preserves pending protection and
matching retries resume after database reopen. Native filesystem tests cover
cleanup, unsafe files, changed reservations and workspace root replacement.
An internal transaction-bound publication helper now retains the complete
captured manifest before releasing the staged owner. It rechecks bytes after
release and preserves staging protection when import history or its commit rolls
back. Native tests cover real version 3 imports, replaced images, empty imports,
reopen, cleanup and restoration. CLI image-staging integration and production publication remain
pending. See
[import image staging](../../actions/action-asset-manifests.md#stage-existing-import-images).

The internal JSON staging bridge now joins dump preparation to verified incoming
image protection under an explicit shared-only policy. It reports shared and
ignored local counts separately and omits transported local payloads from the
staged result. Native integration tests execute that shared action and image
handoff while preserving all 14 local tables and three destination authorities
through success and rollback. Historical SQL values remain opaque. CLI image-staging integration
remains pending.

An opt-in staged JSON runner now connects that result to the public version 3
service boundary and trusted capture hooks. It verifies the staging owner before
handler entry and requires one awaited image handoff in the declared completion
transaction. It binds the workspace directory across the attempt, settles pending
publication before rollback and preserves exact owner and upload evidence.
Native tests cover text-only and image imports, replaced images, preparation,
publication and commit refusal, unsafe local values and fresh retries. CLI image-staging integration
and production activation remain pending.

Image staging now discovers current local identities when no catalog is supplied.
It holds the image writer lock from descriptor reads through reservation commit,
then performs normal retained verification. Incomplete discovery publishes no
partial owner. Later failures preserve the committed pending manifest, and retries
reuse its recorded hashes. Native tests cover descriptor and directory changes,
cleanup contention, exact existing protection, failed commits, archives and JSON
execution without a supplied catalog. CLI image-staging integration remains pending.

The staged JSON runner now accepts an explicit inventory repair request. It
records import and repair as ordered version 3 composition children and commits
their rows, history and image handoff together. Native tests cover actual
overlapping placements, unchanged placements without the option, exact local
metadata, child-entry and SQL failures, publication and commit rollback, original
protection across children and fresh retries. CLI image-staging integration remains pending.
Native process tests now terminate this flow at eleven acknowledged boundaries.
Fresh connections verify exact durable rows and schema, large local observations,
guards, integrity, image identity, cleanup contention and fresh-process resumption.
Committed attempts retain one complete group and refuse reuse of released staging.

The real service registry now requires its owning live action handle and binding
provider. Guarded ORM writes refuse implicit generated values, primary-key
assignments, conflict clauses, insert-select and runtime update generators.
Captured timestamps are copied before query construction. Persistent SQL guards
and raw SQL allocation coverage remain pending.

A test-only fixture now connects persistent capture on all 12 shared application tables
to real service actions and execution hooks. It verifies group-wide effect order,
parent and child attribution, no-op executions, finalized compositions, cascades
and exact reconstruction across successive groups. Failed commits, replay roots
and capture validation roll back application rows and history together. Local
libsql commits use the driver's exec path to avoid a retained lock after deferred
constraint failures. Production capture tables and activation remain gated on
browser verification and the remaining write coverage.

An internal restoration planner now derives an acyclic load order and refuses
omitted parents or excluded tables that reference restored rows. A test-only
validator loads complete application projections into isolated databases with
mutating triggers suppressed. Constraints, the inventory pair invariant, foreign
keys and exact codec read-back are checked on libsql and Node WASM. Production
epoch validation and installation remain pending.

The capture fixture now has a test-only restore mode and persisted materialization
selection. It validates selected history in an isolated database, atomically
replaces populated rows and selection, and preserves all origin history. Guards
stay installed while capture and mutating triggers are suppressed. Libsql and
Node WASM tests cover continued recording, failed validation, partial installation
and read-back rollback. Production restoration still requires epoch and local
metadata integration.

Prototype restoration now binds complete captured history across image staging
and refuses validation callbacks that change live state. After marker cleanup,
it rechecks exact target rows and selection positions while preserving history,
schema, guards, migration records and capture sequence values. Opaque receipts
preserve all portable local tables and destination authorities without decoding
timestamps or observations. Native and Node WASM tests cover trigger changes
during deletion, loading, selection and cleanup, retained unselected history,
clean retries and local edits committed during image reads. Production
restoration and browser verification remain pending.

Shared recovery and prototype projection validation now refuse temporary schema
objects and require complete bundled migration history before loading rows or
removing triggers. Timestamp checks reject unsafe integers and unsupported storage
classes without numeric driver conversion. Failed preflight preserves persistent
validation evidence. Prototype restoration also refuses its live database as
the validation factory result before opening a nested transaction. Native and
Node WASM checks cover both validators in the fixed capture gate. Production
activation and browser verification remain pending.

Local recovery now applies the same temporary-schema and complete-history checks
before isolated validation. Snapshot capture refuses temporary objects before
calling the checkpoint reader, rechecks local schema after it returns and reads
rows explicitly from the main database. Reader-side schema changes roll back
without returning a partial snapshot. Native and Node WASM tests verify retained
evidence, exact local values and clean retries. The fixed capture gates now
require local capture and validation suites. Production activation and browser
verification remain pending.

Provisional SQL capture now preserves opposite infinity signs in opaque
metadata comparisons. Shared staging refuses sign changes during receipt
publication, rolls back its rows and record, and preserves the original local
observation for a clean retry. Final row decoding and recovery payloads still
require finite REAL values. Native and Node WASM checks cover both provisional
bits and the complete staging refusal and retry.

Taskspace records now expose transaction-bound database creation, label edits,
location updates and deletion. Label edits preserve local observations, and
location updates preserve both shared timestamps. CLI scans use the location
API. Creation and label clocks use scoped bindings, and caught record failures
abort their root. Migration 0020 now moves paths and observations to
`taskspace_local` without a foreign key to shared rows. Readers join metadata
only for present taskspaces, while local recovery readers retain absent rows.
Shared capture, validation and replacement exclude that table. JSON version 26
exports local rows separately, including absent taskspaces, and retains local file
operations. Imports of versions
7 through 9 split their inline values without changing the original dump.
Application lifecycle callers still use the version 1 local-only handlers.

The retained taskspace, upload, manifest and checkpoint cohorts cover migrations
20–39, through `0039_shared_only_recovery_installation`. Twenty-five cohorts retain
ninety-four databases. Packed core and client checks pass eleven current-schema
view outcomes and 237 earlier-schema envelope outcomes. The migration-39 producer
pins source revision `28a7436`. All older cohorts remain unchanged. Browser execution of
these cohorts remains pending.

Contract version 2 now registers database-only taskspace creation, label changes
and removal on schemas 20–39. These shared services reject local metadata inputs,
validate namespace visibility and return shared fields only. Version 1 retains
its local-only lifecycle meanings. Version 2 compositions can record and replay
shared taskspace children while the five file methods remain local-only.
Application lifecycle routing and durable filesystem recovery remain pending.

The board's taskspace rename now uses a dedicated label endpoint backed by one
version 3 `taskspaces.rename` root. The prepared operation owns database routing,
original input, context, bindings, capture hooks and reply reader before the
taskspace queue. It records full IDs and one clock without entity or child ID
bindings. Shared replay uses that clock and leaves destination attachments
unchanged. Native and Node WASM tests verify visibility, normalization, no-op
labels, Unix epoch clocks, exact local metadata, unrelated historical rows and
SQL, reply, capture, clock and deferred commit rollback with fresh attempts.
The portable suite is required in browser CI. Native endpoint tests also verify
queued recording ownership and atomic reply-read rollback with captured history.
Ordinary requests use in-memory groups. The endpoint preserves directory paths,
marker bytes and local observation timestamps, including while an editor file
remains open. Response assembly shares
the label transaction and reads only identity and attachment fields. Local
observations retain their exact SQL storage class and value, including integers
outside JavaScript's safe range. Database context, routing and label input are
captured before waiting for other taskspace work. A failed reply read rolls back
the label change. The old combined endpoint retains its directory behavior for
earlier clients. Its rename and removal paths now preserve exact local observation
values without decoding them. Nesting checks read only identities and paths,
including when other taskspaces have shared timestamps outside JavaScript's safe
range. Both operations capture database context and routing before waiting for
the queue. Failed publication preserves the observation and completed disk work
for explicit recovery without repeating filesystem callbacks. Production action
persistence remains pending.

Migration 0021 now journals taskspace directory claims before disk work. Creation
publishes the local attachment and confirmation together, preserves pending
evidence after interruption and reports it through `doctor` without retrying
callbacks. Shared restoration preserves the journal, and JSON exports include
records for absent shared identities. Startup now reports pending claims without
changing them. `taskspace recover` previews and explicitly confirms a verified
attachment without retrying filesystem work. Migration 0022 now journals the five file
mutations, retaining affected paths and intended content hashes before disk work.
`doctor` and startup inspect pending file work without retrying callbacks. File
mutations leave shared rows unchanged, and shared restoration preserves their
local evidence. All five host file mutations now capture database context,
routing and request fields before waiting in the taskspace queue. Attachment
resolution stays inside the queue so preceding directory moves are visible.
Queued save intent retains the original content hash and read signature.
Migration 0023 journals managed-directory deletion and legacy
combined rename. Their shared changes, attachment updates and journal
confirmation commit together. Completed disk changes and pending evidence survive
a failed final transaction. CLI layout journals now include temporary paths and
leave interrupted work for inspection. Migration 0024 retains explicit abandonment
decisions, including their reasons and timestamps, without changing files or shared
rows. Explicit recovery now confirms completed directory moves, layout changes and
removals after verifying the original taskspace snapshot and disk evidence. It commits
database changes and confirmation together without repeating filesystem work.
File recovery now explicitly confirms matching outcomes for all five file methods
after binding the requested path to the current attachment. Confirmation changes
only tracking and never repeats filesystem callbacks. Recorded filesystem errors
still require manual review. Claim, file and directory recovery now bind each
apply call to journal evidence captured before waiting for the taskspace queue.
Changed identity, intent, creation time or pending error prevents disk inspection
and publication. A confirmed receipt reset to pending is refused. Identical
concurrent confirmations stay idempotent, including
claims whose first confirmation clears the reviewed error. See
[local filesystem operation records](../../filesystem/local-file-operations.md).

Internal image-manifest builders now collect requirements from tagged baselines,
original invocations and full before and after images. They verify required byte
lengths and hashes and reject conflicting bytes under one name. Native and WASM
capture tests cover intermediate and deleted images. The capture prototype now
persists baseline rows and manifests, attaches manifests atomically to completed
effect sets, and verifies selected bytes before restoration. It refuses history
changes during asset preparation. Production manifest attachment and protection
for retained history remain pending. See
[image manifests for retained action data](../../actions/action-asset-manifests.md).

Migration 0025 now reserves local image upload names and byte metadata before disk
publication. Installation verifies synced bytes and retains interrupted evidence.
Application card create and update commit staging completion with the reference.
Cleanup checks live references and unfinished pins under the same writer lock.
JSON version 15 retains upload records without installing files. Image commands
now preview and explicitly recover verified installation or abandon a reviewed
pin while preserving evidence. Both operations verify the final receipt and
card-reference presence after database triggers. Recovery also rechecks published
bytes and temporary-file absence. Changed publication preserves the prior pin
and current disk state without repeating installation. Live reservation,
installation and error recording now verify their final receipts after triggers.
Card completion verifies the whole selected batch and other unfinished pins,
preserving creation and installation timestamps by SQL storage class and value.
Changed publication rolls back card writes and pin changes together. Startup and
doctor inspect unfinished records without retrying work. Production history
manifests and transfer pins remain pending. See
[local image upload staging](../../filesystem/image-upload-staging.md).

Upload completion and active or abandoned pin-name queries now work on native and
Node WASM adapters. Positional query reads preserve exact SQL metadata and clock
values across driver row formats. Tests cover reference and pin rollback, changed
references after triggers and both signed 64-bit timestamp limits. Every fixed
capture gate now requires the upload migration, completion and manifest protection
suites. Browser runtime verification remains pending.

Upload completion now confines protection changes to its declared batch. Every
manifest owner and every other upload must retain its exact SQL state, including
completed history and abandonment decisions. Completion-trigger changes to those
records roll back with dependent card writes. Native and Node WASM checks cover
opaque timestamps across all protection states and selected batches larger than
one thousand uploads.

Reservation, installation, error recording, recovery and abandonment now preserve
all protection outside their own upload. Recovery binds these checks across byte
reads and rechecks matching installed retries before acknowledging success.
Separate owner decisions committed after installation rollback remain intact when
error recording begins. Native host tests verify refused publication, retained
disk evidence and opaque unrelated timestamps. Abandonment reasons reject
malformed Unicode before recording a decision.

Image cleanup now preserves archive collisions and refuses symlinked managed
directories. It archives regular files through synced exclusive hard links and
can finish an interrupted link without replacing retained bytes. Deletion
requests are synced before card commits and checked by file identity before
acknowledgment. Unsafe or replaced requests remain available for review. Process
restart tests now terminate native workers at upload reservation, file creation,
write, sync, publication, card commit, archive and deletion-request boundaries.
Fresh processes reopen the database and run cleanup without losing pending pins
or committed references. Competing processes refuse cleanup while upload or card
writers remain paused. Production action-commit crash verification remains pending.

Native prototype tests now terminate captured actions after the handler, retained
owner publication and staging release, and immediately before and after commit.
History, row effects, upload completion and ownership roll back together before
commit. Committed history reopens without replaying the handler and retains every
required image after live references and staging protection disappear. Tests cover
an invocation-only abandoned upload, competing cleanup, exact persisted records
and unchanged file identities. Production action routing and its crash matrix
remain pending.

Migration 0026 adds a durable local manifest ledger. Pending and retained owners
protect registered baseline, effect-set, pending-work, transfer and recovery images
from cleanup. The host verifies live or archived bytes under the image writer lock
before publication and preserves reservations after failed commits. Explicit
release leaves other owners and live references protected. JSON version 16 retains
owner records and release decisions. Production workflow registration remains
pending. See [local manifest retention](../../actions/asset-manifest-retention.md).

Manifest reservations, retention and releases now verify their complete persisted
receipts after database triggers. Changed identities, manifests, states, timestamps
or decisions roll back dependent writes and preserve prior protection. Host
retention binds owner metadata across byte verification, rechecks live or archived
bytes after publication and verifies the final receipt after the last read. Native
and Node WASM tests cover database receipt changes, and host tests preserve
reservations and newer disk bytes after refused publication.

Host image verification now compares path and descriptor identity, size and
nanosecond modification and change times before and after reading. Observed edits,
growth, truncation and replacement are refused even when the buffered bytes match
the expected hash. Native tests cover live and archived files, short reads,
descriptor closure and import rollback when the final read changes after staging
release. Restoring expected bytes permits a fresh retry.

Image evidence now retains one resolved workspace and managed directory identities
across live, temporary and archive observations. Directory replacement, symlinks,
redirected workspace aliases and live entries appearing during archive reads
refuse publication. Intent metadata is copied before yielding. Native tests
preserve unchanged file metadata and newer paths while verifying complete import
and ownership rollback, retained staging and explicit retries.

Manifest publication also preserves every other owner and upload record. Changes
made by triggers or during host byte reads refuse publication and roll back the
dependent transaction. Comparisons keep unrelated SQL values opaque, including
unsafe integer timestamps, adjacent REAL values, text and blobs. Native and Node
WASM checks cover all owner and upload states, plus changes to other protection
records during reservation, retention and release.

The capture prototype now publishes local baseline and effect-set ownership in
the same transaction as captured history. Node integration tests verify actual
files before transferring staging protection. Intermediate, deleted and
invocation-only images survive cleanup, including after history is deselected.
Upload completion rolls back with failed history publication. Native and WASM
tests verify atomic owner publication and staging preservation after publication
and commit failures. This remains a prototype integration rather than production
action routing.

Baseline and action publication now recheck captured state after the ownership
callback. Tagged receipts preserve history, execution metadata, selection,
epochs, migration state, guards, shared rows and sequence values. Schema and
connection checks refuse temporary shadows and disabled flags. Native and Node
WASM tests cover callback and ledger-trigger changes, earlier retained runs,
unsafe integers, adjacent REAL values and storage classes. The fixed capture
gate requires this publication suite on every adapter. Production routing and
browser verification remain pending.

An internal local recovery snapshot now captures all fourteen portable local tables and the
shared baseline and effect-set selection in one adapter read transaction. It
preserves tagged SQLite values and absent taskspace metadata, requires complete
table coverage and checks workspace, device, epoch, checkpoint and schema identity.
Native and WASM tests cover exact values and malformed input. A native concurrent
writer test verifies checkpoint consistency. Durable identity enrollment remains
pending. Bundle publication and local staging use the host workflows described below. See
[local recovery snapshots](../../recovery/local-recovery-snapshots.md).

Local snapshots now have an isolated SQL validation boundary. It rejects identity
mismatches before database allocation, refuses populated or incompatible
validation databases and compares loaded rows with the exact tagged snapshot.
Temporary rows are removed before success. Native and WASM tests cover SQL
constraints, affinity changes, changed read-back and connection flags, savepoint
cleanup failures and failed commits. One-time local staging now uses this boundary
through the host workflow described below. Workspace activation remains pending.

Local snapshot asset checks now collect pending and installed uploads and every
active manifest owner. They merge selected shared-history manifests while
checking all immutable name identities, including inactive records. Malformed
metadata and collisions refuse validation before database allocation. Node tests
verify recovery-owner protection through cleanup and byte verification, including
missing required files. Complete bundle publication and history retention remain
pending.

Local checkpoints now have versioned content descriptors with canonical UTF-8 byte
lengths and SHA-256 hashes. Capture closes its read transaction before hashing.
Descriptor verification checks identity, history selection and exact snapshot
contents before isolated SQL validation allocates a database. Native and WASM
tests cover canonical ordering, exact TEXT cells, payload changes and caller
mutation while hashing. Installation receipts remain pending.

Migration 0027 adds a durable local descriptor catalog. Registration is idempotent
for the same contents and refuses reuse of an identity with another descriptor.
The catalog survives shared restoration and is included in local snapshots and
version 26 JSON exports. Historical descriptors remain readable as metadata
without authorizing old-schema snapshot loading. Registration does not store
payload bytes, retain history or pin images. Bundle publication and one-time
installation remain pending.

Catalog-backed validation now resolves expectations from trusted local records
rather than received snapshot data. It verifies the saved descriptor before SQL
allocation and rechecks the binding after isolated validation. Missing records,
changed contents and bindings removed or replaced during preparation refuse
success. Unrelated registrations remain allowed. Installation and activation
still require their own durable boundary.

Registered local snapshot payloads can now be saved as immutable hash-named files.
The host validates the trusted catalog and SQL snapshot before disk work, writes
and syncs temporary bytes, publishes exclusively and preserves evidence after
filesystem or commit failures. Inspection is read-only and temporary data is not
retried automatically. A public `@kozane/core/recovery` entry exposes the trusted
preparation helpers. Complete bundle publication, history retention and
destination activation remain pending. See
[saved local snapshot payloads](../../recovery/local-recovery-payloads.md).

The host can now read published payloads with an explicit byte limit and trusted
identity. It verifies canonical bytes and exact SQL values, refuses temporary
evidence, and checks the file and catalog again after isolated validation.
Preparation leaves saved files unchanged and installs no local rows. One-time
installation and complete bundle retention remain pending.

Registered saved checkpoints can now reserve and verify image requirements under
a stable recovery owner. The host supplies manifests from complete retained
history, and the workflow checks their IDs against the checkpoint selection.
Pending protection commits before file verification and survives missing bytes
or failed verification commits. Cleanup and competing owner releases share its
writer lock. Retaining history records and publishing complete bundles remain
pending.

A public shared projection validator now checks complete reconstructed rows in
an isolated empty database. It preserves exact tagged values under canonical
constraints, rolls back temporary rows and business-trigger changes before
returning, and refuses cleanup or commit failures. Native and Node WASM checks
cover the preparation boundary. Complete history retention, installation and
activation remain pending. See
[shared recovery projections](../../recovery/shared-recovery-projections.md).

Shared reconstruction now applies selected effect sets against a complete
baseline in memory. A separate trusted selection supplies IDs, order and expected
effect counts. Missing, duplicate or unselected records, truncation, ordinal gaps
and mismatched full before images refuse a result. Native and Node WASM tests
cover real captured cascades without changing local paths or retained origin
history. Complete history retention remains pending.

Shared row history now has a canonical payload and content descriptor bound to
the originating checkpoint identity, selected IDs and expected counts. Hashes
cover the baseline and every intermediate effect, even when different histories
produce the same final projection. Verification checks separately retained
expectations before allocating isolated SQL validation. Complete action and
execution retention and bundle publication remain pending.

Migration 0028 now persists trusted shared-history descriptors together with the
original registered local snapshot expectation. Registration checks identity and
selected IDs, is idempotent for the same pair and refuses replacement. Both
catalog bindings are rechecked after shared hash and SQL validation. Local
snapshots and version 26 JSON exports preserve this sixth local table. Complete
history retention, bundle publication and installation remain pending.

Registered shared row-history payloads can now be saved and reopened through the
Node host. Local and shared files use the same synced, exclusive publication
protocol in separate directories. Shared operations check the original pair of
catalog expectations, preserve interrupted evidence and refuse changed files or
bindings. Reads require an explicit byte limit and isolated SQL validation.
Complete action and execution retention, bundle publication and installation
remain pending. See [saved shared payloads](../../recovery/shared-recovery-payloads.md).

Saved local and shared payloads can now reserve and verify their combined image
requirements. Core checks each manifest against the baseline and full effect
images, including intermediate and deleted references, and preserves extra host
requirements from complete invocations. The Node workflow rechecks both payload
files and catalog bindings under the image writer lock. Pending protection
commits before image reads and survives failed verification or commits. Complete
action and execution retention and bundle publication remain pending. See
[saved checkpoint images](../../recovery/recovery-checkpoint-images.md).

Core now describes canonical asset payloads bound to both original checkpoint
descriptors. The content hash covers per-record manifest associations, including
invocation-only requirements, and the combined image requirements. Verification
checks both source payload hashes and recomputes exact coverage. The Node host
can now retain these payloads through the trusted catalog workflow. See
[recovery asset checkpoints](../../recovery/recovery-asset-checkpoints.md).

Migration 0029 now retains trusted asset descriptors under immutable checkpoint
keys. Registration requires both original source bindings, and catalog-backed
verification rechecks all three records after hashing. Shared restoration keeps
the new local catalog, and local validation checks nested expectations before
SQL allocation. JSON version 26 preserves current and historical metadata.
Native and Node WASM tests cover rollback and changed bindings. Native tests also
cover competing registrations across connections. Complete action and execution
retention and complete bundle publication remain pending.

Registered asset manifests can now be saved and reopened through the Node host.
The workflow validates both saved source payloads with independent byte limits,
checks canonical manifest contents and rechecks all three catalog bindings under
the writer lock. Synced exclusive publication preserves interrupted evidence.
Reads refuse changed files and temporary entries without installing rows or
images. Complete action and execution retention and complete bundle publication remain
pending. See [saved asset manifests](../../recovery/recovery-asset-payloads.md).

The image workflow now accepts `assetMaxBytes` to load registered saved manifests.
It carries all three original bindings and files through the image writer lock,
commits pending protection before image reads and preserves earlier owners after
failed loading, verification or commits. Exact earlier host reservations remain
reusable, while changed requirements refuse replacement. Native tests cover
cleanup, archived invocation-only bytes, retained retries and competing writes.
Complete action and execution retention and bundle publication remain pending.
See [saved manifest image protection](../../recovery/recovery-checkpoint-images.md#use-registered-saved-manifests).

Core can now prepare selected scope records alongside shared row history.
Separately trusted root IDs and execution counts preserve no-op children. The
validator checks frame bindings, sequential parent and effect attribution, and
canonical content hashes bound to the original shared descriptor. Invocation
image checks include zero-effect sets. Native and Node WASM tests include real
captured scopes. Original action retention and complete bundle publication
remain pending. See [shared recovery executions](../../recovery/shared-recovery-executions.md).

Migration 0030 now retains trusted execution descriptors and their original local
bindings. Registration requires both live source catalogs and refuses identity
reuse with changed contents. Catalog-backed verification rechecks all three
records after hashing. Exact local snapshots and JSON version 26 preserve
historical and orphaned metadata. Native and Node WASM tests cover rollback and
changed bindings, and native tests cover competing registrations.

The Node host now saves and reopens registered execution payloads through synced
exclusive publication. Independent limits bound execution, shared and local
payload reads. Both saved sources undergo exact SQL validation before execution
attribution is checked. All three original catalog bindings and source bytes
are rechecked around file work. Native tests cover changed files, unsafe paths,
interrupted publication, competing writers and failed commits. See
[saved execution payloads](../../recovery/shared-recovery-execution-payloads.md).

Saved asset save/load and checkpoint image protection now accept an explicit
`executionMaxBytes` limit. They check each set's manifest against trusted saved
root and child inputs, including no-op children and zero-effect roots. All four
original catalog bindings and files remain checked through publication,
reservation and verification. Native tests cover unchanged combined manifests,
changed execution evidence, archived invocation images, cleanup handoff,
competing writers and failed commits. Complete execution history and complete
bundle publication remain pending. See
[saved execution image coverage](../../recovery/recovery-checkpoint-images.md#check-saved-execution-images).

Core can now prepare original action records beside selected executions. An
independently trusted ID selection preserves first-recorded invocations,
bindings, exact SQLite sequence strings and provenance. Verification requires
matching root inputs and full provider maps while allowing later child inputs
and used binding subsets to differ. Skipped original children remain retained
and their image requirements can be checked separately. See
[original recovery actions](../../recovery/shared-recovery-actions.md).

Migration 0031 now retains trusted original-action descriptors with exact
original local bindings. Registration requires the execution, shared and local
catalogs, and catalog-backed verification rechecks all four expectations after
hashing. Local snapshots and JSON version 26 preserve historical and orphaned
metadata without timestamp conversion. Native and Node WASM tests cover changed
bindings, shared replacement, local validation and migration rollback. Native
tests cover competing registrations and JSON import rollback.

The Node host now saves and reopens registered original-action payloads through
synced exclusive publication. Independent limits bound original, execution,
shared and local payload reads. The saved sources undergo content, attribution
and exact SQL validation. All four original catalog bindings and source files
remain checked around file work. Native tests preserve first-recorded and
skipped child inputs, exact sequence strings and provenance through reopening.
They also cover unsafe paths, large inputs, changed files, competing writers
and failed publication or commits. Complete history retention and bundle
publication remain pending. See [saved original actions](../../recovery/shared-recovery-action-payloads.md).

Saved manifest storage and image protection now accept `actionMaxBytes` with
the execution read limit. They check all first-recorded inputs against the
combined manifest, including earlier child arguments and skipped children,
while preserving per-set coverage for current executions. All five original
catalog bindings and files remain checked through publication, reservation and
verification. Native tests cover missing original-only requirements, archived
bytes, cleanup handoff, changed evidence, competing writers and failed commits.
Complete history retention and complete bundle publication remain pending. See
[original invocation image protection](../../recovery/recovery-checkpoint-images.md#check-saved-original-invocation-images).

Core now prepares origin, superseded rebase and authoritative runs for currently
selected roots. An independent inventory binds source labels and complete
per-run contexts. Selected runs must match the current materialization, while
deselected runs reconstruct independently. Content checks bind originals,
executions and shared rows. Optional isolated SQL validation checks each run's
before and after states, and per-run manifests cover all rows and actual inputs.
Additional roots and complete bundles remain pending.
See [retained recovery history](../../recovery/shared-recovery-retained-history.md).

Migration 0032 now retains trusted retained-history descriptors with the exact
original local binding and all nested source expectations. Registration requires
all four source catalogs and content verification rechecks all five original
bindings after hashing. This tenth local table survives shared replacement.
Local validation and version 26 JSON exports preserve historical and orphaned
metadata without timestamp conversion. Native and Node WASM tests cover content
changes, coherent replacement, migration and rollback. Native tests cover
competing registrations and JSON import rollback.

The Node host now saves and reopens registered retained-history payloads through
synced exclusive publication. Independent limits bound retained, original,
execution, shared and local reads. All four saved sources and both endpoints of
each retained run undergo content and exact SQL validation. All five original
catalog bindings and four source files remain checked around file work. Native
tests cover independent origin and superseded contexts, skipped executions,
changed evidence, unsafe paths, large inputs, competing writers and publication
or commit failures. Complete bundles remain pending. See
[saved retained history](../../recovery/shared-recovery-retained-payloads.md).

Core now prepares content-bound retained asset payloads with per-run manifests,
original-input requirements and the exact current asset descriptor. Verification
checks all six source payloads and requires complete baseline, effect and actual
invocation coverage in each run's own manifests. Original and selected inputs
also retain independent coverage, while the combined manifest preserves current
local requirements and host extras. See
[retained asset checkpoints](../../recovery/retained-recovery-asset-checkpoints.md).

Migration 0033 now retains trusted retained-manifest descriptors with all six
original source bindings. Registration requires matching live catalogs and
content verification rechecks all seven expectations after hashing. This
eleventh local table survives shared replacement. Local validation and version
26 JSON exports preserve historical and orphaned metadata without timestamp
conversion. Native and Node WASM tests cover changed bindings, coherent
replacement, migration and rollback. Native tests cover competing registrations
and JSON import rollback.

The Node host now saves and reopens registered retained manifests through synced
exclusive publication. Independent limits bound the manifest and all six source
payloads. All seven catalog expectations must match before file reads, and all
six saved sources undergo content and isolated SQL validation before coverage
verification. The original bindings and files remain checked around publication
and reopening. Native tests cover per-run and original image requirements,
matching-hash coverage gaps, large manifests, unsafe paths, changed evidence,
competing writers and publication or commit failures. Complete bundles remain
pending. See
[saved retained manifests](../../recovery/retained-recovery-asset-payloads.md).

The image workflow now accepts retained-history and retained-manifest read limits
with all five earlier source limits. It verifies the saved retained manifest and
all six sources, then carries all seven original catalog bindings and files
through image reservation and verification. Pending protection commits before
physical reads. Native tests cover origin and superseded images, archived bytes,
cleanup handoff, metadata and file changes, failed commits and competing writers.
The stable checkpoint owner refuses changed requirements while preserving earlier
pins. Broader roots now use the separate archive workflow described below.
Complete bundles remain pending. See
[retained-run image protection](../../recovery/recovery-checkpoint-images.md#check-saved-retained-run-images).

Core now prepares original-action archives for roots outside the current
materialization. A separately trusted root and action inventory retains complete
first-record metadata and requires every current original record to remain exact.
Verification owns records and sources before hashing and checks all three current
source payloads. Archives can be nonempty when the current checkpoint has no
actions. Native and Node WASM tests cover unselected roots, nested and skipped
children, sequence strings beyond JavaScript's safe integer range, changed
evidence and image metadata.
Broader execution and effect retention now uses the run archives described below. See
[action archives](../../recovery/shared-recovery-action-archives.md).

Migration 0034 now retains trusted action-archive descriptors with exact original
local bindings. Registration requires all four matching source catalogs.
Verification owns inputs before catalog reads and rechecks all five original
expectations after hashing. The twelfth local table survives shared replacement,
exact local snapshots and version 26 JSON exports. Native and Node WASM tests
cover changed sources, immutable registration, exact timestamp preservation,
historical and orphaned metadata, rollback and migration. Native tests also
cover competing connections and JSON import rollback.

The Node host now saves and reopens registered action archives through synced
exclusive publication. Independent limits bound the archive and all four saved
sources. Source loaders validate exact SQL states, and archive verification
preserves complete first-record inventories and every current original. All five
original catalog bindings and all four source files remain checked around
publication and reopening. Native tests cover unselected roots, nested and
skipped children, checkpoints without selected actions, unsafe paths, changed
evidence, competing writes and publication or commit failures. Complete bundles
remain pending. See
[saved archives](../../recovery/shared-recovery-action-archive-payloads.md).

Core now prepares run archives for roots outside the current materialization.
Descriptors bind the trusted original-action archive, full run inventory and
canonical contents. Verification owns all four sources before hashing, preserves
original root inputs and provider maps, and checks selected runs against current
materialization. Additional origin, rebase and authoritative runs reconstruct
independently. SQL validation checks each run's complete before and after states
and checks the current baseline when no runs are selected. Native and Node WASM
tests cover nested and skipped children, source changes, truncation, input
ownership, exact SQL states, rollback and image metadata. Saved manifests and
image protection now use the host workflows described below. Complete bundles
remain pending. See
[run archives](../../recovery/shared-recovery-run-archives.md).

Migration 0035 now retains trusted run-archive descriptors with exact original
local bindings. Registration requires matching action-archive, original-action,
execution, shared and local catalogs. Content verification owns all inputs before
catalog reads and rechecks all six original expectations after hashing. This
thirteenth local table survives shared replacement, exact local snapshots and
version 26 JSON exports. Native and Node WASM tests cover changed sources,
immutable registration, exact timestamps, historical and orphaned metadata,
migration and rollback. Native tests cover competing registrations and JSON
import rollback. Image protection now uses the broader workflow described below.

The Node host now saves and reopens registered run archives through synced
exclusive publication. Independent limits bound the run file and all five saved
sources. All six original catalog bindings and source files remain checked around
publication and reopening. Source loaders validate exact SQL values, and run
validation checks each complete before and after state. Native tests cover
additional origin, rebase and authoritative runs, nested and skipped executions,
checkpoints without selected actions, changed evidence, unsafe paths, competing
writers and publication or validation commit failures. Complete bundles remain
pending. See
[saved run archives](../../recovery/shared-recovery-run-archive-payloads.md).

Core now prepares asset checkpoints for broader run archives. Descriptors bind
the exact original run and local expectations, current asset descriptor and
canonical contents. Verification owns all seven sources before hashing, checks
every source hash and requires independent per-run row and actual input coverage.
Original-input requirements cover every archived action, including children that
never execute. The exact combined manifest preserves current local images,
pending uploads and host extras. Native and Node WASM tests cover additional
roots, nested and skipped inputs, baseline-only materializations, changed
bindings and source contents, missing coverage, conflicts and input ownership.
Trusted manifest descriptors, saved files and image protection now use the
workflows described below. Complete bundles remain pending. See
[run archive assets](../../recovery/run-archive-asset-checkpoints.md).

Migration 0036 now retains trusted broader run-manifest descriptors. Registration
requires all seven live source catalogs with exact original bindings. Verification
owns all inputs before reads and rechecks all eight original expectations after
hashing. This fourteenth local table survives shared replacement, exact local
snapshots and version 26 JSON exports. Native and Node WASM tests cover immutable
registration, changed sources, historical and orphaned metadata, exact timestamps,
migration and rollback. Native tests cover competing registrations and JSON import
rollback. Saved manifest files now use the host workflow described below.
Broader image protection now uses the workflow described below. Complete bundles
remain pending.

The Node host now saves and reopens registered broader run manifests through
synced exclusive publication. Independent byte limits bound the manifest and all
seven saved sources. All eight original catalog bindings and every source file
remain checked around publication and reopening. Source loaders validate exact
SQL values and every independent run endpoint. Manifest verification checks
per-run coverage, every first-recorded input and the exact combined requirements.
Native tests cover additional runs, never-executed inputs, empty run inventories,
checkpoints without selected actions, changed evidence, unsafe paths, competing
writers and publication or validation commit failures. Complete bundles remain
pending. See
[saved run manifests](../../recovery/run-archive-asset-payloads.md).

The image workflow now accepts explicit broader run and manifest read limits
alongside all saved source limits. It validates complete saved requirements and
carries all eight original catalog bindings and files through reservation and
verification. Pending pins commit before image byte reads. Additional run images,
nested and skipped inputs, never-executed originals and local requirements stay
protected through cleanup after earlier owners are released. Native tests cover
changed evidence, exact source bindings, unsafe or missing images, competing
writers, owner publication changes and failed commits. Earlier pending and
retained protection survives failures. Registered bundle publication now uses
the host workflow described below. Image installation now uses the destination workflow below.
Retained history installation now uses
[canonical history restoration](../../recovery/recovery-action-history.md). See
[broader run images](../../recovery/recovery-checkpoint-images.md#check-saved-broader-run-images).

Core now prepares recovery bundle indexes from all eight original payloads.
The fixed role inventory retains each exact byte length and hash beside the
trusted broader run-manifest checkpoint and combined image requirements.
Verification owns all sources before hashing, checks their actual contents and
independent coverage, and refuses mismatched identities, missing payloads, changed
requirements or rewritten expectations. Native and Node WASM tests cover closed
inventories, historical metadata, unsafe transport, input ownership and exact
source verification. Indexes remain metadata without authorizing publication or
installation. Registered bundle publication now uses the host workflow described
below. Image installation now uses the destination workflow below. Retained history
installation now uses [canonical history restoration](../../recovery/recovery-action-history.md).
See [bundle indexes](../../recovery/recovery-bundle-indexes.md).

The Node host now publishes registered bundle indexes only after validating all
eight saved payloads, independent manifest coverage and protected image bytes.
Pending pins commit before physical image reads. All eight original catalog
bindings and source files remain checked under the image writer lock around byte
verification and synced exclusive index publication. The bounded loader requires
retained protection, rechecks all contents and physical bytes, and preserves index
file identity through validation. Matching final bytes after a failed commit do
not bypass pending-owner refusal. Explicit retries preserve interruption evidence
and earlier pins. Native tests cover missing sources, changed evidence, invalid
limits, unsafe paths, publication and commit failures, cleanup handoff and
competing writes. Image installation now uses the destination workflow below.
Retained history now uses [canonical history restoration](../../recovery/recovery-action-history.md).
Default capture routing and activation remain pending.
See [published bundles](../../recovery/recovery-bundles.md).

Migration 0037 adds destination-owned local installation authority. The singleton
record cannot travel in a portable snapshot or JSON dump and SQL guards prevent
updates or deletion. Portable snapshots retain fourteen tables and JSON stays at
version 26. Shared history excludes the destination record. The core installer
checks complete migration history and canonical destination schema, requires an
empty staging database, validates local contents separately and atomically
commits exact rows with the original bundle descriptor. Matching retries preserve
later edits and conflicting checkpoints are refused. The Node wrapper validates
a published bundle before the first installation and acknowledges later retries
without reopening source files. Native and Node WASM tests cover exact values,
identity mismatches, rollback and metadata isolation. Native tests cover restart,
competing connections and published-bundle integration. Shared projection staging now
uses the boundary described below. Image installation now uses the destination
workflow below. Activation remains pending. See
[local installation](../../recovery/local-recovery-installation.md).

Migration 0038 adds a separate immutable shared installation record. Shared
staging requires the same bundle's completed local installation and twelve empty
shared tables. It verifies the selected history descriptor, reconstructs and
validates exact SQL rows separately, then commits the projection and record
together. Business triggers are restored before commit and tagged read-back
covers the shared rows, current local metadata, local installation authority and
migration history. Matching retries preserve later shared and local edits without
reopening source files. Both destination records stay outside portable snapshots,
shared projections and JSON exports. Native and Node WASM tests cover exact
values, invalid final states, rollback and metadata isolation. Native tests cover
competing connections, restart and complete published-bundle integration. Required
history now uses [canonical history restoration](../../recovery/recovery-action-history.md).
Materialization bookkeeping and activation remain pending. Image
installation now uses the destination workflow below. See [shared installation](../../recovery/shared-recovery-installation.md).

Migration 0039 adds explicit shared-only staging under a separately trusted
receiving identity. Source and destination must share workspace, epoch,
checkpoint and schema while device IDs may differ. The destination must be empty
and canonical with complete migration history. Exact shared rows and an immutable
source-bundle and receiving-identity record commit together. All fourteen
portable local tables start empty, including source paths, uploads, manifests and
pending operations. Matching retries preserve later receiving-device edits and
never reopen source files. Conflicting bundles, identities and recovery modes are
refused. Destination authority stays outside portable snapshots, shared
projections and version 26 JSON exports. Native and Node WASM tests cover exact
values, constraints, identity checks, metadata isolation and rollback. Native
tests cover competing connections, restart and complete published-bundle
integration. Image installation now uses the destination workflow below. Required
history now uses [canonical history restoration](../../recovery/recovery-action-history.md).
Activation remains pending.
See [shared-only installation](../../recovery/shared-only-recovery-installation.md).

Staged complete recovery now exposes read-only pending file-operation inspection.
The core reader requires a matching local installation, trusted host identity,
canonical schema and complete migration history. It captures exact tagged rows
and decimal-string counts in one read snapshot, with bounded ID-ordered pages.
The Node host observes claims, files and managed directories, then rereads the
same journal page before returning. Concurrent evidence changes refuse success.
No filesystem work is repeated and no operation is confirmed. Full timestamps,
opaque intent bytes, retained errors and absent taskspace metadata remain intact.
Absolute paths require an explicit host inspection policy. Native and Node WASM
tests cover exact evidence and read-only boundaries. Native tests cover disk
observations, changed evidence and competing commits. Schema and transport
versions remain unchanged. See [staged file-operation inspection](../../recovery/recovery-file-operation-inspection.md).

Destination image installation now accepts explicit complete or shared-only
staging metadata with independently trusted source and receiving identities.
It reloads the complete published bundle, commits a stable destination manifest
reservation before filesystem work and publishes exact required image bytes under
the image writer lock. Existing verified live and archived files can be reused.
Conflicting names, unsafe paths and temporary evidence refuse publication without
overwriting or deleting earlier evidence. Final verification retains destination
protection in the same transaction as its checks. Failed commits leave earlier
pending pins and reusable published bytes intact. Source protection is not
released. Native tests cover both modes, interrupted publication, rollback,
cleanup and competing writes. Schema, portable snapshot and JSON versions remain
unchanged. Required history now uses
[canonical history restoration](../../recovery/recovery-action-history.md). Bookkeeping and
activation remain pending. See
[destination images](../../recovery/recovery-image-installation.md).

Staged destinations now retain all eight bundle payloads and their index after
matching image installation. The Node host validates the complete source bundle,
then publishes exact canonical artifacts under the destination image writer lock.
The destination loader works without source catalogs or files. It checks every
bounded payload, independently trusted identities and descriptors, isolated SQL
states, retained destination images and file identities before success. Temporary
evidence, changed bytes, concurrent releases and failed commits refuse success
while preserving earlier files and protection. Shared-only retention keeps local
snapshot bytes as artifacts without installing source attachments or catalogs.
Schema and transport versions remain unchanged. Production history now uses
[canonical history restoration](../../recovery/recovery-action-history.md). Materialization
bookkeeping and activation remain pending. See [staged bundle retention](../../recovery/staged-recovery-bundles.md).

The capture prototype now exercises durable epoch transitions. Persistent guards
block record and restore writes while a transition is active, including no-op
action entry. Hook-owned migration batches commit data, schema, progress, history
and marker cleanup atomically without changing archived action history. Rebuilt
tables must retain their guards. Committed batches acknowledge retries without
repeating repair. Candidate baselines bind exact rows, images and schema to a hash
after isolated validation. Activation archives the old baseline and selection and
selects the new epoch atomically. Native and Node WASM tests cover failure and
corruption boundaries. Native file tests cover restart and competing writers.
Production epoch storage, migration integration, asset ownership and activation
remain pending. See [prototype epoch transitions](../prototypes/prototype-epoch-transitions.md).

Prototype epoch candidates now commit pending image protection before host byte
reads or isolated validation. Stable baseline owners bind the exact transition
and candidate hash. Final verification retains the owner and candidate in one
transaction. Activation requires exact retained protection under the same writer
lock as cleanup and release. Failed validation or candidate commits preserve the
earlier pin, and failed activation leaves retained protection intact. Explicit
retries preserve file evidence, registration timestamps and earlier source
owners. Native and Node WASM tests cover metadata and failure boundaries. Native
file tests cover restart, cleanup after live references disappear and competing
publication or release. Production integration remains pending. See
[prototype epoch transitions](../prototypes/prototype-epoch-transitions.md).

Persistent capture verification now uses fixed native, Node WASM and browser
commands with one shared suite inventory. The runner refuses filters and focused
tests, verifies every required suite in the test report and propagates failures.
Workspace verification always includes the WASM gate. CI runs the browser gate
after Chromium installation, and full local release preparation includes it too.
Native and Node WASM command runs pass. The current local browser attempt stops
before tests because listener creation is denied. Browser runtime verification
and production activation remain pending. See the
[capture gate commands](../prototypes/action-capture-prototype.md#run-the-checks).

Core now captures full local rows and complete selected shared history through
one consistent read boundary. A trusted host reader supplies completed history,
selection order and counts through the same read facade. The helper requires
canonical managed schema and complete migration history, reconstructs the selected
history and checks every live shared row with the tagged codec. Both existing
content descriptors are computed only after successful read completion. Native
and Node WASM tests cover exact values, stale histories, schema changes, malformed
reader results and read failures. Native concurrent-writer tests verify that
history and local rows stay at the same checkpoint. Schema and payload versions
remain unchanged. Production capture integration and browser runtime verification
remain pending. See [combined checkpoint capture](../../recovery/recovery-checkpoint-capture.md).

The capture prototype now stages initial enablement for empty, seeded and
populated canonical databases. Guard installation, provisional rows, initial
image protection and a blocking initialization transition commit together. Candidate
validation reuses the epoch protocol. Activation and initial staging-pin release
commit together while the retained baseline owner protects image bytes. Failed
validation and commits remain resumable without recapturing provisional rows or
repeating repair. Native and Node WASM tests cover identity, schema, image and
failure boundaries. Native file tests cover restart and competing writers,
cleanup and owner release. Production enrollment and browser runtime verification
remain pending. See [initial capture staging](../prototypes/prototype-capture-initialization.md).

Opt-in action scopes now reject local-only and unknown roots before opening the
transaction. Child checks run before ID allocation and persistence hooks, using
the selected registry's copied definitions. Native and Node WASM tests cover
recording and replay, named-handler child calls and caught composition failures.
Caught child errors retain the root failure and roll back earlier writes and
history. Production routing and filesystem workflow separation remain pending.
See [execution scope checks](../../actions/action-execution-scopes.md#root-boundary-and-failure-handling).

Root execution now retains the selected registry version and callable methods
before input preparation. Schema checks, eligibility and handler dispatch remain
stable across caller mutation during input copying, capture hooks and parent
execution. Native and Node WASM tests cover recording and replay savepoints,
single getter reads, original receivers, compatibility reports and provider reuse
after failed preparation. The cases remain required in browser CI. See
[root boundaries](../../actions/action-execution-scopes.md#root-boundary-and-failure-handling).

Binding providers now retain their initial recording or replay mode and their
original allocation callbacks. Caller changes cannot enable fresh allocations
during replay or substitute recorded ID and clock sources. Regression tests
reproduce both earlier failures. Native and Node WASM service tests verify source
stability across awaited SQL and full rollback after a caught unbound replay
allocation. See [allocation ownership](../../actions/action-execution-scopes.md#invocations-and-allocations).

Action scopes and recovery now share identity validation. Registry kinds, root
IDs and allocated entity and child IDs refuse blank values, NUL characters,
malformed Unicode and values longer than the existing recovery limit. Accepted
IDs remain exact. Native and Node WASM tests cover early root refusal, caught
child and service allocation failures, rollback and recovery-compatible bindings.
Schema and payload versions remain unchanged. See
[action identity checks](../../actions/action-execution-scopes.md#invocations-and-allocations).

Replay providers now copy only plain binding data without invoking getters or
serialization hooks. Accessors can no longer substitute an unchecked value
between validation and copying. Providers also enforce recovery's node and string
budgets during recording and replay. Exact-limit maps remain recoverable, existing
paths stay reusable at capacity and failed allocations preserve earlier bindings.
Native and Node WASM tests verify early malformed-replay refusal and rollback
after caught limit errors. Production integration remains pending. See
[binding transport checks](../../actions/action-execution-scopes.md#invocations-and-allocations).

Binding providers now refuse reentrant allocation of a path while its source is
running, including calls through a different allocation role. This preserves the
same value during recording and replay. Failed sources release pending paths,
and other paths remain available. Native and Node WASM tests cover rollback after
caught reentrant errors and a fresh root retry. See
[allocation source callbacks](../../actions/action-execution-scopes.md#invocations-and-allocations).

Action scopes now claim one binding provider per admitted root attempt before
opening its boundary. This prevents later roots from reusing cached IDs and
clocks. Failed handlers, completion hooks and commits keep their providers
consumed, while contract preflight rejection leaves an unused provider available.
Replay savepoints can reject reuse and continue with fresh providers, including
an explicit retry after root rollback. Native and Node WASM tests cover reuse,
concurrent admission, failed commits and fresh retries. Production integration
remains pending. See [root provider ownership](../../actions/action-execution-scopes.md#invocations-and-allocations).

Initial capture staging now supports an explicitly requested inventory repair
batch. The repair and its progress commit together under the migration marker
and writer lock, with staging protection verified in the same transaction.
Preparation refuses incomplete batches. Committed repairs acknowledge retries
without repeating work, including after preparation, activation and restart.
Native and Node WASM tests cover exact row and timestamp preservation, failure
rollback and explicit plan selection. Native file tests cover restart and
competing writes, cleanup and pin release. Production initialization remains
pending. See [initial inventory repair](../prototypes/prototype-capture-initialization.md#run-requested-inventory-repair).

Initial candidate preparation now keeps staging authority checked through the
candidate read, protection reservation and publication transactions. It refuses
source-pin releases during validation and rechecks authority after final image
callbacks and candidate metadata writes. Final publication also requires the exact
candidate, completed progress, retained baseline owner and empty context. Native
and Node WASM tests cover cancellation and metadata changes without losing earlier
pins or evidence. Native file tests cover release from another connection and
writer serialization during publication. Production initialization remains
pending. See [initial candidate validation](../prototypes/prototype-capture-initialization.md#validate-the-initial-baseline).

First epoch activation now verifies the installed metadata after its writes and
initial staging completion. Tagged read-back checks the target epoch, baseline
and archives, while final checks preserve exact retained history, candidate,
progress, owner metadata and empty context. Changes during activation or pin
release roll the entire boundary back. Native and Node WASM tests cover altered
metadata and storage classes. Native file tests reopen blocked sources and retry
their retained candidates without repeating repair or changing image bytes.
Production activation remains pending. See
[activation verification](../prototypes/prototype-epoch-transitions.md#activate-atomically).

Initial capture now has read-only phase inspection through one consistent read
snapshot. It reports repair, validation, activation or completion progress with
staging and candidate ownership metadata. Inspection refuses mismatched or
corrupt state, preserves later actions and reviewed releases, and opens no write
boundary or validation database. It does not read image files or advance work.
Native and Node WASM tests cover phases, immutability and refusal boundaries.
Native file tests verify snapshots during competing preparation and activation,
and inspection with missing image files. Production integration remains pending.
See [staged initialization inspection](../prototypes/prototype-capture-initialization.md#inspect-staged-initialization).

Native subprocess tests now interrupt initial capture on both sides of staging,
repair, candidate reservation, candidate publication and activation commits.
They also terminate during the first validation image read after reservation.
Fresh connections verify durable schema and rows, integrity, persistent write
guards and cleanup serialization. Resuming the original identity preserves exact
timestamps, local metadata, image bytes and queued deletion requests. Completed
retries preserve repair progress and retained ownership. Production initialization
and browser verification remain pending. See
[initialization boundary verification](../prototypes/prototype-capture-initialization.md#verify-the-boundaries).

## Version one

Complete phases 1–5 before shipping stamping and restoration. Keep guards opt-in
until write coverage and exact restoration checks pass. Treat the adapter
prototype in phase 2 as a gate before finalizing the log format.

### 1. Inventory writes and define action contracts

- Completed at snapshot. Inventory service, record, CLI and system write paths, including direct statements, import, repair and migrations.
- Completed at snapshot. Inventory generated IDs, ORM defaults, SQL clock expressions, business triggers and conflict modes.
- Completed at snapshot. Define the versioned core action registry and type-check coverage against client write classifications.
- Completed at snapshot. Retain each catalog registration's version once for duplicate checks, lookup and compatibility reports. Refuse invalid versions and verify that changing registration getters cannot replace an earlier contract's recording or replay handler on native and Node WASM adapters.
- Completed at snapshot. Validate registry definitions and composition readers on their retained descriptor copies. Verify one-time dynamic field reads and refusal of hidden required fields, and cover reader admission, recording and replay on native and Node WASM adapters.
- Completed at snapshot. Retain the root database and invocation before input preparation. Read the invocation source and input once, preserve matching handler inputs and persistence receipts, refuse callback-side database redirection and verify unused-provider retries after getter failures on native and Node WASM adapters.
- Completed at snapshot. Retain and validate each root's registry version and callable schema, eligibility, recording and replay methods before input preparation. Preserve the original receiver and use the same methods for all descendants. Check schema support once and report compatibility from that result. Verify registry replacement during input copying, root entry and parent execution in recording and replay savepoints, single getter reads and unused-provider retries after malformed fields or getter failures on native and Node WASM. Require the cases in the existing browser capture gate and keep production capture separate.
- Completed at snapshot. Install real transaction-bound service handlers for the declared syncable database kinds and `system.compose` in an opt-in version 1 registry.
- Completed at snapshot. Add version 2 shared taskspace lifecycle handlers for schema 20 while preserving version 1 lifecycle eligibility and recovery semantics.
- Original open requirement (continued in [P1-01](../../plans/action-stamping-tasks.md#1-inventory-writes-and-define-action-contracts)). Define complete invocation envelopes, including routing and target IDs, for every registered kind.
- Original open requirement (continued in [P1-01](../../plans/action-stamping-tasks.md#1-inventory-writes-and-define-action-contracts)). Classify each kind as `syncable` or `local-only` and define its replay or file recovery handler.
- Original open requirement (continued in [P1-02](../../plans/action-stamping-tasks.md#1-inventory-writes-and-define-action-contracts)). Define stable binding paths for entity IDs, child action IDs and clock readings. Preserve bindings when query ordering changes.
- Completed at snapshot. Bind IDs in the covered record helpers and clocks in single and batch card creation and text updates when called through opt-in action handles.
- Completed at snapshot. Bind squash inventory and piece IDs and their shared timestamp to the source card and segment roles.
- Completed at snapshot. Bind taskspace record IDs, creation timestamps and label clocks through opt-in execution handles without allocating clocks for location updates.
- Completed at snapshot. Read and validate each binding provider's initial mode once and require callable recording sources before retaining them. Verify dynamic getters and caller mutation cannot switch modes or replace recorded ID and clock sources, including across awaited service SQL on native and Node WASM adapters.
- Completed at snapshot. Own and validate imported card ID and timestamp fields before clock allocation. Refuse accessors, hidden fields and nonplain records without invoking getters, preserve unrelated card data, and verify stable SQL timestamps, bindings and original envelopes across recording and replay on native and Node WASM adapters.
- Completed at snapshot. Apply recovery identity rules when registering kinds, entering roots and allocating entity or child IDs. Verify rejected values cannot commit writes or enter binding maps, and accepted boundary values remain exact through replay and recovery parsing.
- Completed at snapshot. Require plain replay binding maps and closed data entries without getters or serialization hooks. Enforce recovery's node and string budgets while recording and replaying, preserve earlier maps on failure and verify caught limit errors roll back on native and Node WASM adapters.
- Completed at snapshot. Refuse reentrant allocation of an unfinished binding path across entity, child and clock roles. Preserve recorded values for replay, release paths after source failures and verify caught errors roll back earlier writes before a fresh root retry on native and Node WASM adapters.
- Completed at snapshot. Claim one binding provider per root attempt after preflight and before opening its boundary. Refuse sequential and concurrent reuse, retain ownership after rollback and failed commit, and verify fresh recording and replay retries on native and Node WASM adapters.
- Completed at snapshot. Persist `contract_ver` from the first execution through the internal origin writer. Dispatch the whole group through its retained compatible registry and preserve original contracts in immutable records. Keep automatic capture and workspace enrollment separate.
- Completed at snapshot. Refuse unbound replay allocations without extending original binding maps. Preserve original invocations and complete root bindings when later execution resolves child arguments differently or skips children. Verify failed-root rollback and fresh replay retries through the internal later-set writer on native and Node WASM and require the portable cases in browser CI.
- Original open requirement (continued in [P1-03](../../plans/action-stamping-tasks.md#1-inventory-writes-and-define-action-contracts)). Replace migration 0019's timestamp fallback with explicit bindings and record-mode validation. Preserve historical timestamps during restoration.
- Original open requirement (continued in [P1-04](../../plans/action-stamping-tasks.md#1-inventory-writes-and-define-action-contracts)). Verify complete envelopes, changed replay branches, import timestamp normalization and contract compatibility.

### 2. Prove capture and restoration on every adapter

- Completed at snapshot. Add fixed native, WASM and browser capture gate commands with complete suite-report checks. Require WASM checks during workspace verification and browser checks in CI and full local release preparation without treating skipped suites as runtime verification.
- Completed at snapshot. Require upload migration, upload completion and manifest receipt and protection suites in every fixed adapter gate. Keep the complete suite inventory and refusal of skipped, missing or focused tests.
- Completed at snapshot. Verify final descriptor receipts and original source bindings after insertion in all ten recovery catalogs. Refuse suppressed, deleted or changed registrations, roll back dependent writes, preserve prior catalog metadata and require portable retry and idempotency checks in every fixed capture gate.
- Original open requirement (continued in [P2-01](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Prototype persistent `BEFORE` capture with an unconstrained row projection on every supported adapter.
- Completed at snapshot. Implement the tagged row-value codec for baseline rows, primary keys and full effect images.
- Completed at snapshot. Integrate test-only capture across all application tables with real service actions, execution attribution and full projection read-back on libsql and Node WASM.
- Original open requirement (continued in [P2-02](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Verify signed 64-bit integers without JavaScript number conversion, storage classes, finite REAL bits, NULL, Unicode text, embedded NUL characters and blobs.
- Original open requirement (continued in [P2-02](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Refuse malformed encodings and unsupported baseline or stamped values without changing application data.
- Original open requirement (continued in [P2-03](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Verify capture order for nested triggers, repeated updates, FK cascades and intermediate row images under different trigger creation orders.
- Original open requirement (continued in [P2-02](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Verify projection reconstruction and lossless installation together. Refuse activation on an adapter that cannot satisfy the codec contract.
- Completed at snapshot. Add schema 40 action, effect-set, execution, effect and persistent context storage. Enforce original trees, root ownership, contiguous publication order, independent counters, one origin set, immutable completed records and append-only effects. Refuse replacement and ignored inserts, retain exact large sequences, exclude history from shared and portable local rows and JSON, and preserve it during import and destination staging. Extend existing contracts to schema 40 without changing earlier meanings. Require storage, rollback and upgrade checks in all adapter gates while leaving capture disabled. Retain a new schema 40 producer cohort without changing earlier fixtures.
- Original open requirement (continued in [P2-04](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Connect durable history storage to production capture and enrollment after the adapter gate passes.
- Completed at snapshot. Publish trusted origin capture receipts in the owning data transaction. Validate complete tagged effects, keys, execution order, parent bindings and attribution against exact shared reconstruction. Persist original roots with combined bindings, children and actual executions with their own bindings, no-effect children and no-effect roots. Preserve exact large first-record sequences, independent counters, clear context and earlier history. Recheck exact SQL receipts, shared rows, schema, migration history and connection flags after local ownership publication. Verify owned inputs, refusal and rollback, failed commits and fresh retries on native and Node WASM, and require the portable suite in browser CI. Keep persistent capture activation, enrollment and image coverage verification pending.
- Completed at snapshot. Implement internal opt-in SQL capture with root and child attribution and independent group-wide execution and effect counters. Record children with no row effects, validate exact handler intervals, and reject forged attribution even after marker restoration. Capture full before and after images across all 12 shared tables, composite keys, FK actions and business-trigger intermediates. Normalize through the tagged codec and publish origin or later history in the owning transaction after removing temporary guards. Refuse unsupported intermediate values, primary-key changes, ignored-write artifacts, changed guards, incomplete completion records and failed cleanup. Verify handler and caught SQL failure, outstanding work, local publication, replay savepoints, failed commits and fresh retries on native and Node WASM, and require the portable suite in browser CI. Keep workspace enrollment, persistent guards, explicit timestamp migration and default application routing pending.
- Completed at snapshot. Read canonical retained roots through a public consistent-snapshot boundary. Preserve exact original sequences and immutable inputs beside complete origin, rebase and authoritative executions and effects. Validate metadata, original membership, bindings, ordinals, complete images and within-set chains. Refuse pending, malformed or unsupported history without writes, reuse caller snapshots, verify packed replay from loaded original bindings and require portable tests in every adapter gate. Keep baseline authority, materialization order, enrollment and full recovery installation separate.
- Completed at snapshot. Keep origin effect sets immutable and publish independent later rebase and authoritative sets through the internal writer. Require completed origin membership, unchanged original root invocation and combined bindings, and matching original kind, contract, device, epoch and schema metadata. Retain changed child inputs and ordinals, skipped children and no-effect roots without inserting original actions or advancing first-record sequences. Verify exact retained rows, integer sequence storage, trusted local publication, replay savepoints, failed outer commits, owned inputs and fresh retries on native and Node WASM. Require the portable suite in browser CI and keep automatic capture and host authority separate.
- Completed at snapshot. Add shared connection configuration and verification, and check both flags before handlers and after completion in opt-in action scopes.
- Original open requirement (continued in [P2-01](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Verify `foreign_keys` and `recursive_triggers` on every supported adapter at runtime. Libsql and Node WASM pass. Browser execution remains pending.
- Original open requirement (continued in [P2-03](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Restrict mutating business triggers to `AFTER` execution. Refuse primary-key changes and unsupported skipped-write behavior.
- Original open requirement (continued in [P2-04](../../plans/action-stamping-tasks.md#2-prove-capture-and-restoration-on-every-adapter)). Verify unstamped raw writes fail and marker cleanup survives success, rollback and failed commit.

### 3. Route writes through stamped boundaries

- Original open requirement (continued in [P3-01](../../plans/action-stamping-tasks.md#3-route-writes-through-stamped-boundaries)). Wrap every service write in a stamped adapter transaction, including direct layer creation and rename.
- Completed at snapshot. Route initial namespace seeding for workspace initialization and temporary-memory startup through a version 3 composition. Admit recording only with an empty namespace table, bind namespace, default partition, default layer and child IDs, and record default selection with the full new ID. Preserve fixed names, output and local metadata without clocks. Verify captured structure, execution order, shared-only replay, owned input and hooks, refusal of a populated namespace table and rollback after child entry, allocation, SQL, publication and commit with fresh retries on native and Node WASM. Verify actual initialization and temporary-memory setup, cleanup after interruption or seed failure and unchanged persistent database bytes. Require the portable suite in browser CI and keep restartable initialization and production baseline activation separate.
- Completed at snapshot. Add caller-owned transaction variants for stacking, squash, layer and partition removal, board scope removal and namespace administration.
- Completed at snapshot. Add transaction-bound taskspace database APIs and separate label changes from local observations at the record API boundary.
- Completed at snapshot. Expose database-only taskspace services with namespace validation and shared responses, and verify version 2 composition replay without local metadata or filesystem access.
- Original open requirement (continued in [P3-01](../../plans/action-stamping-tasks.md#3-route-writes-through-stamped-boundaries)). Require active action groups in transaction-bound record and service methods.
- Completed at snapshot. Require matching live execution scopes for real service registry dispatch and enforce ORM write restrictions through opted-in handles.
- Completed at snapshot. Define and register the opt-in `system.repair` action for explicitly requested inventory repair.
- Completed at snapshot. Add an opt-in standalone inventory repair runner with required trusted capture hooks and atomic effect-set image retention. Share guarded publication with staged imports, verify actual repair and no-op history, preserve card timestamps and exact local evidence, reject malformed capture and publication, and roll back rows, history and ownership after image, SQL, publication or commit failure. Keep production capture and live CLI routing pending.
- Completed at snapshot. Expose portable recording sessions with one outer transaction and independent sequential root savepoints. Require fresh recording bindings, reserve admission before input preparation, drain outstanding work, refuse retained sessions and latch savepoint infrastructure failures even when caught. Preserve replay session behavior through shared orchestration and verify native, WASM, packed public consumers and browser CI gate inclusion. Add a session-bound captured repair runner that joins trusted origin preflight, actual repair, canonical history, image ownership and host-local bookkeeping without nested writer transactions. Verify root publication rollback, continuation, outer callback and commit failure and fresh retries with supplied and discovered image catalogs. Keep default CLI routing, durable replies and automatic retry separate.
- Completed at snapshot. Verify standalone captured repair across native process death at root entry, handler completion, image retention, capture completion and both sides of commit. Compare exact durable schema and rows after reopen, preserve signed 64-bit card timestamps and opaque local authorities, retain queued image files, refuse competing cleanup under the writer lock and retry in fresh processes without duplicating completed capture identities. Keep handler-reply recovery, automatic retries and live CLI routing pending.
- Completed at snapshot. Inspect canonical origin history against an independently retained invocation, complete generated bindings and trusted origin capture metadata. Own and validate expectations before SQL, read one snapshot or reuse supplied transactions, preserve exact original sequences and complete later history, and report absence only when both root and effect-set identities are unused. Refuse child IDs, changed requests, reused effect-set IDs, pending and malformed history without writes. Verify rollback after publication and commit failures, native and WASM adapters, public packed consumers and browser CI gate coverage. Keep handler replies, image verification, automatic retry and hub outcomes separate.
- Completed at snapshot. Verify matching origin inspection across native capture process death. Retain the trusted finalized request before publication, preserve its bytes and file identity through rollback and matching retry, and inspect in fresh read-only processes while writers pause at image retention, staging release, capture completion and both sides of commit. Require absence before commit and matching history after commit, refuse changed requests and bindings, and resume a paused writer after an absence observation to verify that the same attempt can commit. Preserve exact SQL, unsafe sequence integers, image owners, bytes and deletion evidence. Verify repeated CLI matching after reopening a committed destination whose caller lost its reply. Keep automatic retries and handler replies separate.
- Original open requirement (continued in [P3-02](../../plans/action-stamping-tasks.md#3-route-writes-through-stamped-boundaries)). Add stamped import and route CLI repair operations through persistent action boundaries.
- Completed at snapshot. Route live JSON import through one version 3 `system.import` root with an owned shared envelope and atomic host completion for all 14 portable local tables. Bind zero card timestamps, preserve required columns, references, path permissions, destination authority, backups, counts and separate post-import repair. Verify captured real importer execution, shared-only replay, owned input and hooks, empty imports and rollback after shared SQL, local deletion, later local insert batches, clocks, capture, publication and failed commit on native and Node WASM. Retain browser CI coverage for shared import handlers. Keep production capture, staged image handoff, managed-image history and durable outcomes separate.
- Completed at snapshot. Route live CLI inventory repair and the separate post-import repair through version 3 `system.repair` roots with the explicit workspace-wide target. Preserve results, no-op output, card timestamps and local metadata without entity, child or clock bindings. Keep post-import repair in a separate transaction after the legacy import commits and preserve imported rows and the backup after repair failure. Verify global repair, legacy half placements, exact timestamps, owned routing and hooks, reversed-read replay and SQL, capture and deferred commit rollback with fresh attempts on native and Node WASM. Require the portable suite in browser CI and retain production capture, managed-image retention and live import routing as separate work.
- Completed at snapshot. Add an internal transaction-bound shared import executor with complete table and column coverage, stable card timestamp bindings and bounded inserts. Preserve local metadata, IDs, supplied historical times and original envelopes, keep repair explicit, verify rollback and reordered replay on native and Node WASM, and require the suite in every capture gate. CLI routing remains pending.
- Completed at snapshot. Register `system.import` in contract 3 with a closed shared-table envelope and a pinned service and composition registry. Preserve versions 1 and 2, reject malformed payloads without clock allocation, verify nested replay and atomic import, edit, shared lifecycle and repair workflows, and require the suite in every adapter capture gate.
- Completed at snapshot. Add public shared-envelope preparation and a read-only CLI dump preparation bridge. Validate format versions, references and captured path permissions, separate legacy local metadata from shared SQL columns, preserve timestamp omissions and freeze owned plans. Verify public prepared-input execution on native and Node WASM while retaining the existing CLI import path.
- Completed at snapshot. Plan incoming import image requirements from the owned shared envelope. Verify prototype version 3 capture retains replaced and intermediate images, transfers staging protection atomically, rolls back byte verification, publication and commit failures, and restores verified history without running handlers or clocks on native and Node WASM.
- Completed at snapshot. Stage existing incoming import images through durable local manifest ownership bound to the root action ID and owned shared input. Commit protection before byte reads, verify files under the image writer lock, retain interrupted reservations across reopen and refuse changed metadata or workspace roots. Verify cleanup protection and explicit release without activating CLI routing.
- Completed at snapshot. Add a trusted transaction-bound import image handoff from retained staging to the complete captured effect-set manifest. Verify incoming coverage, retained staging identity, all captured bytes and final ownership after release. Exercise real version 3 imports, empty imports, reopen, cleanup, restoration and rollback after byte, trigger, publication and commit failures without activating production capture.
- Completed at snapshot. Connect supported JSON dump preparation to verified incoming image staging under an explicit shared-only policy. Separate shared and ignored local counts, exclude transported local payloads, preserve retryable reservations across reopen and verify actual version 3 execution and image handoff preserve all 14 local tables and three destination authorities through success and rollback. Keep live CLI routing pending.
- Completed at snapshot. Expose version 3 service groups, scoped bindings, composition and replay sessions through a public core action entry. Verify shared execution ownership, persistent import capture and rollback on native and Node WASM, exercise staged JSON imports through public runtime imports, and check packed declarations and both driver adapters without activating production capture.
- Completed at snapshot. Add an opt-in staged JSON import runner with required capture hooks and one awaited image handoff bound to its declared effect set and completion transaction. Own the staged request, bind the workspace directory, verify incoming bytes before handler entry and preserve exact protection across the complete root. Settle pending publication before rollback and cover missing, duplicate, misrouted, caught and unawaited calls, changed roots, byte failures and failed commits without activating live CLI routing.
- Completed at snapshot. Discover existing incoming image identities when JSON staging has no supplied catalog. Hold the image writer lock through bounded descriptor observations and complete reservation commit, preserve pending protection after verification failures and reuse original hashes across retries and reopen. Verify archive reads, file and parent replacement, same-size edits, cleanup contention, immutable-name collisions, exact existing protection and JSON capture execution without activating live CLI routing.
- Completed at snapshot. Support explicitly requested inventory repair in the staged JSON runner as ordered import and repair composition children. Verify actual overlap repair, unchanged default imports, root protection across children, exact local metadata and atomic rollback after repair entry, SQL, publication and commit failures with fresh retries. Keep production capture and live CLI routing gated.
- Completed at snapshot. Verify staged JSON import and explicit repair across native process death at reservation, retained verification, root and child execution, image handoff, capture completion and commit. Compare exact committed schema and rows after reopen, preserve large local observations and queued image files, enforce cleanup writer contention, resume with fresh bindings and refuse duplicate execution after committed staging release. Keep live CLI routing and durable outcome lookup pending.
- Completed at snapshot. Replace no-op upserts with existence checks inside serialized write transactions.
- Completed at snapshot. Implement `system.compose` with read helpers, a registered dispatcher and a serialized ordered list of direct children. The implementation is opt-in; caller migration remains pending.
- Completed at snapshot. Reserve composition input copying, path iteration and reader preparation against reentrant facade calls. Refuse nested reads and dispatches before reader or child entry, preserve independent concurrent readers after preparation and verify caught-error rollback and fresh-root retries on native and Node WASM adapters.
- Completed at snapshot. Retain each recording wrapper's checked registry and replay's checked kind, input and selected destination. Refuse registry and root-kind substitution, preserve envelopes across binding preparation and verify stable session and database routing on native and Node WASM adapters.
- Original open requirement (continued in [P3-03](../../plans/action-stamping-tasks.md#3-route-writes-through-stamped-boundaries)). Migrate composition callers that use direct SQL or need replayed control flow to dispatcher calls or named handlers.
- Completed at snapshot. Migrate live CLI layer movement to a registered read helper and one version 3 `layers.reorder` child at a stable path. Preserve name, case-folded name and short-ID resolution, existing ordering and output, request and hook ownership, and rollback. Verify replay uses recorded full IDs after names and defaults change on native and Node WASM, require browser execution in the CI capture gate, and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI scope deletion and membership changes to a registered read helper and version 3 children with resolved full IDs. Preserve namespace checks, CLI output, workspace cascades and local attachments. Verify no-op capture, immutable requests and hooks, replay after ambiguous references and changed defaults, and rollback after SQL, capture and deferred commit failure on native and Node WASM. Require the portable suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI warp deletion and inventory rename and deletion to registered read helpers and version 3 children with resolved full IDs. Preserve namespace checks, reference and output ordering, name validation and released card output. Verify exact card timestamps and positions, retained local evidence, no-op rename capture, request and hook ownership, replay after ambiguous references and changed defaults, and SQL, capture and deferred commit rollback on native and Node WASM. Require the portable suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI inventory put and take to registered readers and version 3 storage children. Preserve workspace-wide card references, selected-card namespace checks, placement output, glue cleanup, slot validation and CLI refusals. Record full IDs and explicit clamped take coordinates. Verify displaced cards, exact timestamps, no-op storage, owned arrays, options, context and hooks, ambiguous replay references, retained local metadata and SQL, capture and deferred commit rollback on native and Node WASM. Require the portable suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI card layer and partition assignment to a registered reader and version 3 children with full resolved IDs. Preserve workspace-wide card references, card-derived namespaces, layer name matching, target and output ordering, stacking rules and CLI refusals. Share card-array copying with scope and inventory transfers. Verify exact timestamps, retained storage, glue and attachments, no-op capture, owned references and hooks, replay after changed names, defaults and prefixes, and SQL, capture and deferred commit rollback on native and Node WASM. Require the portable suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI card move and text edit to registered readers and version 3 children. Record full IDs, concrete positions and text clocks. Preserve relative offsets, untouched axes, workspace bounds, text validation and normalization, exact unchanged timestamps, inventory refits and CLI output. Verify no-op capture, owned fields, context and hooks, changed replay state, clock refusal, retained local metadata and SQL, capture and deferred commit rollback on native and Node WASM. Require the portable suite in browser CI and keep production capture and managed-image retention routing separate.
- Completed at snapshot. Migrate live CLI warp and inventory creation to a registered namespace reader and version 3 children with generated entity ID bindings. Use UUIDv7 for default CLI allocations from the same pinned package version as core. Preserve namespace selection, clamping, inventory name validation, CLI output and creation order. Verify exact ID replay after changed defaults, owned inputs, context and hooks, retained local evidence, allocation refusal, SQL, capture and deferred commit rollback, fresh retries and ordering alongside legacy record writes under a fixed clock on native and Node WASM. Require the portable suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI glue and unglue to registered readers and version 3 children. Preserve additive expansion order, group IDs, orphan cleanup, pinned widths, the list grid, workspace bounds and CLI refusals. Record concrete alignment positions as a second child after glue completes. Reuse card readers through a select-only capability. Verify replay after changed references and groups, owned inputs, metrics, context and hooks, exact timestamps, local attachments, no-op unglue capture, allocation refusal, SQL, capture and deferred commit rollback, fresh retries and the 2,000-card service limit on native and Node WASM. Require the portable suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI layer add, rename and delete and partition add and delete to a registered namespace and target reader and version 3 children. Bind created entity IDs and record full existing target IDs. Preserve name validation, exact duplicate-name errors, default deletion refusals, current-default card reassignment and output. Verify owned requests and hooks, replay after changed references and defaults, exact timestamps, retained local metadata and SQL, capture and deferred commit rollback on native and Node WASM. Require the portable suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate CLI card namespace moves to a registered reader and a version 3 child with full card and namespace IDs. Give multiple missing destination partition and layer names distinct stable bindings and deterministic creation order while preserving literal single-name paths in contracts 1, 2 and 3 and exact historical names. Verify exact shared state after reversed reads, ambiguous replay references, storage release, glue cleanup, taskspace ownership, scope memberships, exact timestamps, local metadata, owned inputs and hooks, service limits and SQL, allocation, capture and deferred commit rollback with fresh retries on native and Node WASM. Require the portable suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI namespace creation and default selection to version 3 children. Bind the namespace, default partition and default layer IDs atomically. Resolve default references through a registered reader and record the full ID. Preserve stored-name validation and trimming, supplied-name output, duplicate names, existing defaults and no-op default selection. Verify replay after changed defaults, names and ambiguous prefixes, exact shared timestamps, retained local metadata, owned inputs and hooks, complete capture requirements, and SQL, allocation, capture and deferred commit rollback with fresh retries on native and Node WASM. Require the portable suite in browser CI and keep production capture routing and managed-image deletion integration separate.
- Completed at snapshot. Migrate live CLI scope creation to one version 3 child with a generated scope ID binding. Preserve workspace-wide creation without namespaces, trimmed names, blank and oversized name errors, case-sensitive uniqueness, exact duplicate-name wording and output. Verify identity replay after defaults change, name-conflict replay refusal, complete capture requirements, owned inputs and hooks, exact timestamps, retained local metadata and SQL, allocation, capture and deferred commit rollback with fresh retries on native and Node WASM. Keep capture-hook conflicts and SQL uniqueness failures separate from application name errors. Require the existing portable scope suite in browser CI and keep production capture routing separate.
- Completed at snapshot. Migrate live CLI single-card database creation to a registered reader and one version 3 child with full namespace, partition, layer and optional scope IDs. Reuse reference helpers through a select-only capability. Preserve lookup order, defaults, layer-name matching, content validation and normalization, bounds, stacking, scope membership and output. Bind the new card ID and one clock for both creation timestamps. Verify replay after changed defaults, names and prefixes, owned inputs and hooks, exact existing timestamps, retained local metadata and SQL, membership, capture, deferred commit and allocation rollback with fresh retries on native and Node WASM. Require the portable suite in browser CI and keep production capture and managed-image history integration separate.
- Completed at snapshot. Preserve atomic local image-upload completion for action-dispatched CLI card creation and text edits through an owned host callback before capture publication. Keep completion out of recorded child inputs and shared replay. Verify exact imported pin timestamps, unchanged unrelated pins, completion and shared-write rollback after SQL, local callback, capture and deferred commit failures, fresh retries and replay with unchanged destination-local bookkeeping on native and Node WASM. Retain successful image deletion after local completion and installed pin protection when creation fails.
- Completed at snapshot. Migrate CLI card squash through a version 4 batch-creation boundary while preserving splitting, inventory naming, layout, generated IDs, one shared timestamp across insert chunks, scoped membership and rollback. Keep contracts 1, 2 and 3 unchanged. Verify replay, owned requests, validation, retained exact metadata and SQL, allocation, capture and deferred commit rollback on native and Node WASM. Check packed public consumers and require the portable suite in browser CI. Keep production capture routing separate.
- Completed at snapshot. Migrate live CLI card deletion to a registered reader and one version 3 child with full namespace and card IDs in caller order. Preserve duplicate, namespace and service-limit refusals, scope cascades, glue cleanup, exact retained timestamps, local metadata and output. Keep image reference capture and queue publication in owned host callbacks before capture publication, and run cleanup only after commit. Verify shared replay leaves local image work untouched, capture-hook errors keep their identity, and SQL, local work, capture, commit and allocation failures roll back with fresh retries on native and Node WASM. Require the portable suite in browser CI and verify filesystem cleanup, retained protection and memory mode in native host tests. Keep production capture and managed-image history integration separate.
- Completed at snapshot. Migrate live CLI namespace deletion to a registered reader and one version 3 child with the full namespace ID. Preserve cascades, surviving cross-namespace glue, global scopes, unplaced taskspaces, retained local attachments, exact timestamps, current-default replacement, final-namespace deletion and output. Keep image capture and queue publication in owned host callbacks before capture publication and run cleanup after commit. Verify full-ID replay after changed references, shared-only replay, owned inputs and hooks, and SQL, local work, capture, allocation and deferred commit rollback with fresh retries on native and Node WASM. Require the portable suite in browser CI and verify partition-wide image capture, foreign references, archives, retained protection, memory mode and queue failures in native host tests. Keep production capture and managed-image history integration separate.
- Completed at snapshot. Migrate live taskspace scan cleanup to version 5 `taskspaces.prune` roots with full taskspace IDs. Preserve namespace-independent and unplaced cleanup, already-absent no-ops, foreign-key card unlinking, local metadata, files, timestamps and per-record partial progress. Keep filesystem discovery outside the shared intent and contracts 1–4 unchanged. Verify closed envelopes, supported schemas, replay, nested composition, owned requests and hooks, exact rows and SQL, capture and deferred commit rollback with fresh attempts on native and Node WASM. Check packed public consumers and require the portable suite in browser CI. Keep production capture and the remaining scan, reattachment and creation integration separate.
- Completed at snapshot. Migrate live taskspace scan reattachment to version 6 `taskspaces.reattach` roots with the discovered full ID, exact name and explicit selected namespace or null. Bind one creation clock without allocating entity IDs. Keep paths and observations in an owned host callback before capture publication in the same transaction. Preserve unplaced creation without namespaces, namespace selection, marker rewrites, per-orphan failure reporting and continued scanning. Verify shared-only replay, exact local authorities, epoch zero, nested composition, contracts 1–5 compatibility and SQL, clock, local work, capture and commit rollback with fresh attempts on native and Node WASM. Check packed public consumers and require the portable suite in browser CI. Keep production capture, scan observations and filesystem creation integration separate.
- Completed at snapshot. Enforce handler ownership, sequential child calls and refusal of parent SQL while a child is active in opted-in execution scopes.
- Completed at snapshot. Reserve child admission before caller-controlled input copying, path reads and ID allocation. Recheck scoped allocation ownership after source callbacks, roll back caught reentrant failures and verify fresh retries on native and Node WASM adapters. Require these checks in every capture gate while preserving provider-side allocations at other paths.
- Completed at snapshot. Add a root failure latch that survives caught child errors and SQL savepoints, and check it before transaction commit.
- Completed at snapshot. Integrate fresh execution scopes with root replay savepoints and check the latch before savepoint release in opt-in replay transactions.
- Completed at snapshot. Reserve replay admission before reading options and copying inputs. Retain each option once, refuse reentrant roots before savepoint creation or handler entry, roll back earlier roots despite caught errors and verify fresh-session retries and stable option getters on native and Node WASM adapters.
- Completed at snapshot. Wait for outstanding children and service work to settle before rollback and discard each failed root's execution scope.
- Original open requirement (continued in [P3-04](../../plans/action-stamping-tasks.md#3-route-writes-through-stamped-boundaries)). Separate filesystem handlers from syncable database handlers. Refuse local-only children in generic compositions and named syncable handlers.
- Completed at snapshot. Reject local-only and unknown roots before opening opt-in action boundaries, and reject children before allocating IDs or calling persistence hooks. Verify caught failures still roll back named handlers and generic compositions on native and Node WASM adapters.
- Completed at snapshot. Move taskspace paths and observations into local metadata storage before baseline capture. Preserve metadata for absent taskspaces without cascading deletion.
- Completed at snapshot. Keep shared taskspace rename independent of directory movement and local observation timestamps.
- Completed at snapshot. Assemble shared-label replies without decoding local observations. Preserve exact SQL values, capture database context and request inputs before waiting for the taskspace queue, and verify concurrent file writes and reply-read rollback.
- Completed at snapshot. Route the live taskspace label endpoint through a prepared version 3 `taskspaces.rename` root. Own routing, raw input, context, bindings, capture hooks and reply reader before the taskspace queue. Record the label clock and keep the existing attachment reply in the same transaction before publication. Preserve visibility, normalization, no-op timestamps, local metadata, file bytes and editor-write ordering. Verify shared-only replay and SQL, reply, capture, clock and deferred commit rollback with fresh attempts on native and Node WASM. Require the portable suite in browser CI and verify actual endpoint recording and queued hook ownership in native tests. Keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP layer creation, rename, removal and reordering through prepared version 3 roots with original bodies and full route IDs. Bind created layer IDs and preserve current positions, name validation, duplicate-name errors, default deletion refusals, card reassignment, stacking replies and complete-order validation. Verify shared replay, owned routing, inputs, context and hooks, no-change update effects, exact timestamps, local authorities and SQL, capture, allocation and deferred commit rollback with fresh attempts on native and Node WASM. Preserve capture-hook error identity through adapter normalization, verify actual endpoint recording and HTTP compatibility, and require the portable suite in browser CI. Keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP partition creation, rename and removal through prepared version 3 roots with original bodies and full route IDs. Share preparation with layer roots while preserving their recording requirements and error identity. Bind created partition IDs and retain name validation, duplicate-name wording, namespace checks, default deletion refusals and atomic current-default card reassignment. Verify exact retained card fields, shared replay after default changes, local authorities, no-change updates, owned requests and hooks, getter reads and SQL, card reassignment, publication, commit and allocation rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, HTTP compatibility and the existing layer suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP warp creation, position updates and removal through prepared version 3 roots with original bodies and full route IDs. Share service preparation with layer and partition roots while preserving recording requirements and capture-error identity. Bind created warp IDs and retain configured clamping, whole-pixel rounding, complete row replies, namespace checks and marker ordering. Verify exact retained shared rows and local authorities, full-ID replay with destination context, no-change updates, owned inputs, limits and hooks, getter reads and SQL, publication, commit and allocation rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, HTTP compatibility and the existing layer and partition suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP inventory creation, updates, removal, stowing and taking through prepared version 3 roots with original nested bodies and full route IDs. Share service preparation with the other resource adapters, bind created inventory IDs and preserve name and position validation, explicit and automatic slot planning, displaced placements, glue cleanup, card release and stored replies. Verify exact retained timestamps, card fields and local authorities, full-ID replay with destination context, no-change update effects and no-effect same-slot stow history, owned routing, nested inputs, limits and hooks, getter reads and SQL, publication, commit and allocation rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, HTTP compatibility and existing resource and storage suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP glue creation and removal through prepared version 3 roots with original card selections and full namespace IDs. Share service preparation with other resource adapters, bind new group IDs and preserve caller order, explicit membership replacement, surviving groups, orphan cleanup, stored-card refusals and cleared-card replies. Verify exact retained widths, positions, timestamps, other card fields and local authorities, full-ID replay, no-effect removal history, owned routing, arrays and hooks, getter reads and SQL, publication, commit and allocation rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, HTTP compatibility and existing grouping and storage suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP scope creation, rename, board removal, membership changes and area changes through prepared version 3 roots with original bodies and full route IDs. Preserve global creation without namespaces, global rename, board-local cleanup, retained card, area and taskspace references, stored-card membership, ownership checks, configured rectangle limits and replies. Bind created scope and area IDs without clocks. Verify exact retained shared rows and local authorities, full-ID replay with destination context, no-effect membership history and no-change SQL effects, owned routing, arrays, rectangles and hooks, getter reads and SQL, publication, commit and allocation rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, HTTP compatibility and existing resource and scope suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP namespace creation through a prepared version 3 root with empty routing arguments and the original body. Own database routing, context, bindings and hooks before entry. Bind namespace, default partition and default layer IDs in one transaction without clocks. Preserve duplicate names, name validation, initial structure, default namespace selection and complete replies. Verify exact retained shared rows and local authorities, owned inputs and hooks, getter reads, bound-ID replay, missing replay bindings, identity collisions and SQL, allocation, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, HTTP compatibility and existing resource, CLI namespace, revision and refresh suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP card position, layer, partition and front/back stacking writes through prepared version 3 roots with original nested bodies and full namespace IDs. Own context, arrays, bindings and hooks before entry. Preserve configured clamping, rounding, relative stacking, destination bounds, already assigned cards, per-layer front/back ordering, namespace and target checks, stored-card behavior and replies without allocating entity IDs or clocks. Verify exact retained card fields, historical timestamps and local authorities, full-ID replay with destination context and stacks, owned nested inputs and hooks, getter reads, no-effect layer and edge history, no-change position and partition effects and SQL, later-batch, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, HTTP compatibility and existing resource, card record and CLI suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP card namespace moves through one prepared version 3 root with full source and destination IDs and original card arrays. Own routing, context, bindings and hooks before entry. Preserve exact name remapping, matching target reuse, stable multiple-name allocations and legacy single-name paths, current destination stacking, storage release, glue survival and orphan cleanup, taskspace ownership, scope memberships, exact timestamps and replies. Verify full-ID replay after reversed reads, refusal of unrecorded allocation paths, owned inputs and hooks, getter reads, exact retained shared rows and local authorities and SQL, allocation, later-batch, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, HTTP compatibility and existing resource and CLI namespace move suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP card splitting through one prepared version 3 squash root with the original body and full namespace ID. Own context, bindings and hooks before entry. Bind the inventory and piece IDs and one nonzero creation clock across insert batches. Preserve inherited fields and scopes, stored pieces, layout, current inventory numbering, stacking, glue survival and orphan cleanup, source deletion, validation and complete replies. Verify exact retained shared rows, historical timestamps and local authorities, bound replay with destination context and rows, owned inputs and hooks, getter reads, invalid clocks and SQL, allocation, clock, later-batch, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, IDs, the shared clock, HTTP compatibility and existing resource and composite suites. Require the portable suite in browser CI and keep production capture and durable history separate.
- Completed at snapshot. Migrate live HTTP card creation through one prepared version 3 root with the original body and full namespace ID. Own context, bindings, capture hooks and local completion before entry. Bind the card ID and one nonzero shared clock while preserving content and position handling, default and explicit layers, current stacking, scopes, automatic storage and complete replies. Add optional owned local completion to the shared service boundary before capture publication. Complete real upload pins atomically while preserving opaque timestamps and other local authorities, and keep the callback outside shared replay. Verify exact retained shared rows, bound replay with destination context and stacking, owned inputs and callbacks, getter reads and SQL, allocation, clock, local work, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, real pin completion, HTTP compatibility and existing resource, CLI creation and upload suites. Require the portable suite in browser CI and keep production capture, durable history and managed-image history integration separate.
- Completed at snapshot. Migrate live HTTP card updates through one prepared version 3 root with original bodies and full namespace and card IDs. Own context, bindings, hooks and local completion before entry. Bind one clock for text requests while preserving timestamps for unchanged normalized text and field-only edits without clocks. Retain configured positions, width clearing, layer restacking, explicit stacking overrides, ownership checks, inventory refits and complete replies without allocating entity IDs. Complete real upload pins atomically before capture publication and leave destination bookkeeping outside shared replay. Verify exact retained shared rows, opaque pin timestamps and local authorities, owned inputs and callbacks, getter reads, no-change effects, no-effect layer history, bound replay with destination context and stacks and SQL, clock, local work, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording, refit replies, real upload completion, HTTP compatibility and existing resource, CLI card change and upload suites. Require the portable suite in browser CI and keep production capture, durable history and managed-image history integration separate.
- Completed at snapshot. Migrate HTTP single-card and batch deletion to prepared version 3 roots with owned full IDs, original input and host callbacks. Capture image references under the writer lock, queue cleanup before publication and remove files only after commit. Verify exact retained rows, scope and glue cleanup, local authorities, full-ID replay, validation and SQL, entry, completion, publication and deferred commit rollback on native and Node WASM. Verify host image retention and retries and actual endpoint recording. Require the portable suite in browser CI. Production capture, durable history and managed-image history integration remain pending.
- Completed at snapshot. Route outer namespace rename, removal and default selection through prepared version 3 roots with owned full IDs, original input, context and hooks. Preserve trimmed and duplicate names, repeated selections, current-default replacement, final-namespace deletion, cascades, glue cleanup, exact timestamps and local authorities without clocks or entity allocations. Verify outer adapters, exact retained rows, reversed-read full-ID replay, owned requests, missing targets and SQL, capture-hook, publication and deferred commit rollback with fresh attempts on native and Node WASM. Retain browser CI coverage and keep production capture, durable history and managed-image history integration separate.
- Completed at snapshot. Route database-only outer taskspace creation, rename and removal through prepared version 3 roots with owned full routing, input, context and hooks. Bind one creation ID and clock, bind label clocks including epoch zero, preserve timestamps for unchanged text, clear card references on removal and retain local authorities. Verify exact rows and replies, unplaced visibility, foreign refusal, shared replay, owned requests, validation and SQL, capture-hook, publication and deferred commit rollback with fresh attempts on native and Node WASM. Require the portable suite in browser CI. Keep directory creation, compensation, confirmation, recovery and production capture attribution separate.
- Completed at snapshot. Route HTTP taskspace deletion with kept or missing directories through a prepared version 3 shared removal root. Own full routing and the host target, recheck selected shared fields and local paths under the writer lock, verify shared absence and cleared card links before publication and retain exact local observations without clocks or entity allocation. Verify retained rows, unplaced targets, shared-only replay, stale targets, owned requests and SQL, attachment, resurrection, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual endpoint recording and both directory replies, require browser CI coverage and keep managed directory journals and production attribution separate.
- Completed at snapshot. Route compatibility HTTP taskspace rename through a prepared version 3 root when keeping the directory or repeating the normalized label. Own the original name before the queue, record full routing and keep other body-field compatibility. Recheck selected shared fields and local paths under the writer lock, retain exact observations and assemble the existing reply before publication. Bind one clock, preserve unchanged-text timestamps and keep host checks outside shared replay. Verify exact rows and replies, owned input, stale targets, unplaced visibility and SQL, shared or local trigger, capture-hook, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual kept, missing and unchanged endpoint cases, require browser CI coverage and keep managed directory journals and production attribution separate.
- Completed at snapshot. Route live managed HTTP taskspace deletion confirmation through one prepared version 3 removal root after journaled disk work. Own routing and host callbacks, verify pending evidence, the original snapshot and absent directory before the shared handler, then confirm and recheck the local receipt, attachment and disk outcome before capture publication. Commit shared deletion and confirmation together without shared clocks or entity allocations. Verify callback ordering, exact retained rows, shared-only replay, owned requests and SQL, local hook, capture-hook, publication and deferred commit rollback with fresh attempts on native and Node WASM. Verify actual HTTP success and failed publication and commit after disk deletion retain pending recovery evidence. Require browser CI coverage and keep managed moves, reviewed recovery writes, creation and production capture separate.
- Completed at snapshot. Route reviewed recovery of completed managed directory removal through one prepared version 3 shared root. Check reviewed evidence and disk state before preparation and again under the writer lock, then confirm and recheck local receipts, exact attachments, shared absence and disk outcome before capture publication. Preserve read-only preview and already-confirmed retries. Roll back a losing capture attempt when another identical confirmation commits after preflight and return the existing receipt without duplicate history. Verify captured native recovery, exact rows and large observations, no repeated disk callbacks, changed evidence and SQL, attachment, publication and deferred commit rollback with fresh attempts. Retain portable callback and shared replay checks in native, WASM and browser CI. Keep move/layout recovery, other host workflows and production capture separate.
- Completed at snapshot. Route live managed HTTP taskspace rename confirmation through a prepared version 3 root after journaled disk work. Own full routing and original text, verify pending evidence, the original snapshot and moved directory before the shared handler, bind one label clock and publish only the local path and reply before confirming and rechecking the receipt, shared fields, exact attachment and disk outcome. Commit label, local path and confirmation together without entity allocations. Verify native and Node WASM exact rows, local authorities, epoch-zero clocks, owned text and hooks, shared-only replay and SQL, clock, local work, capture-hook, publication and deferred commit rollback with fresh attempts. Verify captured actual endpoint success and failure after disk moves, existing queue and file behavior, and browser CI coverage. Keep reviewed move recovery, creation and production capture separate.
- Completed at snapshot. Route reviewed recovery of completed managed directory renames through a prepared version 3 root with full IDs and the reviewed name. Repeat receipt, original snapshot and disk checks under the writer lock, bind one label clock, then publish the recorded path and confirm and verify local evidence before capture publication. Preserve exact observations, moved bytes and pending evidence after SQL, clock, attachment, receipt, publication or deferred commit failure. Keep preview and confirmed retries read-only, and return identical concurrent confirmation without a duplicate root or clock binding. Verify native captured recovery, exact rows, epoch zero, fresh retries and no repeated filesystem callbacks. Retain portable callback and shared replay checks in native, WASM and browser CI. Keep layout recovery local-only and directory creation and production capture separate.
- Completed at snapshot. Route HTTP taskspace creation through a prepared version 3 root with the full namespace, original name and selected full scope. Bind one identity and clock, pass detached shared result dates to owned local completion and verify the pending claim intent and shared identity before capture publication. Touch disk only after commit. Route failed claim compensation through a guarded removal root, preserve concurrent edits and linked cards, and record error evidence locally when the identity or namespace is already absent. Verify captured HTTP success, pre-disk rollback and compensation success or refusal, native compensation races and portable exact rows, local authorities, owned input, epoch-zero clocks, shared-only replay and SQL, allocation, clock, local, capture and deferred commit rollback with fresh attempts. Require browser CI coverage and keep CLI scope-free and exact-name creation and production capture separate.
- Completed at snapshot. Add contract 7 exact-name taskspace creation with a full namespace, unchanged name and explicit scope ID or null. Keep versions 1–6 unchanged, enforce closed envelopes and reference and length validation, and bind one identity and clock. Expose public service and composition factories and migrate CLI creation to verified pending claim publication before disk work with guarded compensation. Preserve scope-free creation, exact labels and filesystem ownership. Verify native and Node WASM exact rows, local authorities, epoch zero, nested composition, shared-only replay, validation and SQL, binding, host work, capture and commit rollback. Verify native claim and CLI behavior and packed public type and driver consumers. Require browser CI coverage and keep production capture and durable history separate.
- Completed at snapshot. Remove the raw shared creation and compensation fallback from the directory claim API. Route calls without creation options through version 7 exact-name creation with explicit nullable scope, and use guarded version 3 removal whenever compensation needs shared deletion. Require absence before local failure publication. Verify implicit and explicit claims with scoped, scope-free, padded, empty and path-containing names, epoch-zero clocks, pre-disk intent, capture publication rollback, retained error evidence and existing compensation races. Retain portable shared handler checks and browser CI coverage. Keep production capture separate.
- Original open requirement (continued in [P3-05](../../plans/action-stamping-tasks.md#3-route-writes-through-stamped-boundaries)). Verify write coverage, caught failures, overlapping calls, outstanding children, nested execution order and serialized composition replay.
- Completed at snapshot. Verify all five taskspace file methods remain local-only and cannot mutate shared application rows.
- Original open requirement (continued in [P3-04](../../plans/action-stamping-tasks.md#3-route-writes-through-stamped-boundaries)). Verify shared restoration preserves local taskspace metadata and installs no remote directory attachments.

### 4. Implement baselines, restoration and migration recovery

- Completed at snapshot. Derive and test an internal acyclic restoration load plan from schema metadata and refuse unsupported table dependencies.
- Completed at snapshot. Prototype isolated application projection validation with constraints, trigger invariants and exact read-back on libsql and Node WASM.
- Completed at snapshot. Require complete bundled migration history and refuse temporary schema objects before public shared recovery or prototype projection validation. Preserve validation evidence on refusal, reject the live restoration database before nested validation, and verify native and Node WASM behavior in the fixed capture gate.
- Completed at snapshot. Prototype atomic populated-row replacement and selected-history bookkeeping with active guards, suppressed mutation triggers and rollback checks on libsql and Node WASM.
- Completed at snapshot. Verify populated migration, hidden retained taskspace attachments and shared restoration without remote attachment installation on libsql and Node WASM.
- Completed at snapshot. Recheck prototype restoration after marker cleanup against owned target rows and exact selection positions. Bind complete history across image staging, refuse validation-side changes, preserve all portable local rows and destination authority opaquely, and verify trigger rollback, clean retries and concurrent local observations on native and Node WASM.
- Original open requirement (continued in [P4-01](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Add workspace and epoch identities, schema and encoding versions, baseline hashes and restoration selections.
- Original open requirement (continued in [P4-02](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Implement restartable initial baseline capture for populated and seeded databases with application writes blocked until activation.
- Completed at snapshot. Prototype initial baseline staging with atomic guard installation, persistent write blocking and pending image protection. Validate candidates separately and atomically activate the first epoch with staging completion. Verify initialization and failure boundaries on native and Node WASM adapters, plus native restart and cleanup contention.
- Completed at snapshot. Support an explicitly requested inventory repair batch during prototype initialization. Commit repair and progress atomically, require completion before candidate validation, preserve initial protection and exact timestamps, and verify committed retries, failure rollback, restart and writer contention without repeating repair.
- Completed at snapshot. Recheck initial staging authority during candidate reads and locked reservation and publication. Verify final descriptor, progress, retained ownership and context after metadata writes, and refuse concurrent cancellation or changed publication metadata while preserving earlier protection and evidence.
- Completed at snapshot. Verify first epoch activation after all metadata writes and initial staging completion. Require exact tagged epoch, baseline and archive rows, an empty selection, unchanged retained history and candidate ownership, and verify rollback and restart without repeating committed repair.
- Completed at snapshot. Inspect matching staged initialization through one read snapshot without writes, repair, image reads or validation database allocation. Report durable phases and ownership, refuse inconsistent state, preserve completed edits and releases, and verify competing publication and activation on native files.
- Completed at snapshot. Terminate native initial-capture workers before and after staging, repair, candidate reservation, candidate publication and activation commits, plus validation image reads. Verify durable schema and rows, write guards, cleanup contention, exact timestamps and metadata, and resume the same initialization through completed retries with retained images and deletion evidence.
- Original open requirement (continued in [P4-03](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Reconstruct the target projection from the baseline and selected complete effect sets in materialization order. Check every full before image.
- Completed at snapshot. Expose pure shared reconstruction from a complete baseline and selected effect records. Require separately trusted IDs, order and expected counts, reject truncation and ordinal gaps, and compare full tagged before images without SQL coercion. Verify captured cascades on native and Node WASM adapters.
- Completed at snapshot. Bind canonical shared row-history payloads to checkpoint identities, selected IDs, counts, UTF-8 byte lengths and SHA-256 hashes. Verify separately retained descriptors before SQL allocation and preserve exact intermediate effects, TEXT cells and caller-owned inputs while hashing.
- Completed at snapshot. Persist shared-history descriptors with their original registered local checkpoint expectations. Serialize immutable registration, recheck both trusted catalog bindings after isolated validation, preserve records through local snapshots and version 26 JSON exports, and verify rollback, migration and competing connections.
- Completed at snapshot. Save registered shared row-history payloads with synced exclusive publication and read-only interruption inspection. Reopen only published bytes within a host size limit, validate exact SQL values and recheck the original catalog pair and file identity without installing rows or consuming temporary evidence.
- Original open requirement (continued in [P4-03](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Validate target rows in an isolated database with the epoch's constraints, foreign keys and trigger-enforced invariants.
- Completed at snapshot. Expose complete shared projection parsing and isolated SQL validation for the bundled schema. Keep validation constraints active, compare exact tagged read-back and roll back temporary rows and business-trigger changes before success on native and Node WASM adapters.
- Original open requirement (continued in [P4-03](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Read back loaded validation rows with the tagged codec and compare them with the target projection, including storage classes and exact REAL bits. Refuse installation or activation on any mismatch.
- Original open requirement (continued in [P4-03](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Define the epoch's acyclic foreign-key load order and refuse unsupported schemas before changing live rows.
- Original open requirement (continued in [P4-04](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Implement trusted restore mode with active guards and suppressed capture, mutating business triggers and timestamp normalization.
- Original open requirement (continued in [P4-04](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Stage standalone restoration and atomically activate it only after validation and installation of its required history and bookkeeping.
- Original open requirement (continued in [P4-04](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Implement replacement of shared rows inside one reconciliation transaction while preserving local metadata and log tables.
- Original open requirement (continued in [P4-05](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Rebuild derived data after installation. Keep requested repair separate from exact restoration.
- Original open requirement (continued in [P4-06](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Capture full local recovery snapshots and shared checkpoint selections from one consistent database read transaction.
- Completed at snapshot. Expose combined local-row and complete selected shared-history capture through one consistent read boundary. Derive one selection, verify exact live shared rows, reject stale or malformed history before hashing and compute both existing descriptors after successful read completion. Verify native concurrent commits and native/Node WASM capture and failure boundaries.
- Completed at snapshot. Connect canonical action history to combined recovery capture through a public consistent-read boundary. Own a trusted baseline and ordered expected counts, load selected roots on the same snapshot, preserve skipped originals and exact global sequences, verify live reconstruction before hashing and return the four existing local, shared, execution and original descriptors. Refuse stale, partial or incompatible selections without writes. Verify native competing commits, hashing after read completion and public packed libsql/WASM consumers. Preserve existing parent-relation limits and leave baseline authority, image retention, publication and activation separate.
- Completed at snapshot. Register the four trusted local, shared, execution and original-action checkpoint descriptors atomically. Own and validate identity, selection and nested source bindings before SQL, preserve matching existing records and opaque timestamps, complete partial matching chains and recheck exact catalog, canonical-row, migration, schema and sequence receipts. Verify trigger interference, failed commits, owning-transaction rollback, concurrent file connections and restart retries. Keep payload retention, image protection and activation separate.
- Completed at snapshot. Save and reopen the four registered canonical checkpoint payloads through one Node host workflow. Own inputs, identity and independent limits before asynchronous work, verify the complete source chain and all hashes before isolated SQL validation, bind workspace and recovery directories, and recheck all files and catalog expectations before success. Preserve immutable prefixes and temporary evidence after failures, support matching explicit retries, withhold success after failed commits and verify native/WASM validation and existing loader compatibility. Keep image protection, broader retained history, complete bundles and activation separate.
- Completed at snapshot. Derive existing recovery asset payloads from all four verified canonical checkpoint sources and independently trusted descriptors. Own sources and catalogs before hashing, cover baseline rows, complete selected effects, actual inputs, skipped originals and active local requirements, refuse missing descriptors and immutable local collisions, and omit unrelated catalog entries. Verify native/WASM and packed public consumers. Save and reserve through the existing Node workflow, release prior transfer protection only after reservation commits, and preserve pending pins through cleanup, missing-byte refusals and failed final commits. Keep unselected row runs, baseline authority, complete bundles and activation separate.
- Completed at snapshot. Capture broader canonical originals and independent run contexts alongside all four current checkpoint sources in one consistent read. Own trusted original and run inventories and complete per-run baselines before further reads, require current selection coverage and exact counts and provenance, preserve unselected roots, skipped inputs and exact global sequences, and verify archived reconstruction and selected before-states without applying extra runs. Hash only after read commit and cleanup, preserve existing archive formats and parent-relation limits, and verify native/WASM, competing file commits and packed public consumers. Keep SQL endpoint validation, archive retention, image manifests and activation separate.
- Completed at snapshot. Derive current and broader image manifests from six verified canonical checkpoint and archive sources and independently trusted expectations. Own all inputs and catalogs before hashing, retain independent run baselines, full effects, actual invocations and every archived original input, enforce exact unions and immutable local identities, and omit unrelated catalog entries. Verify native/WASM and packed public consumers. Reopen all eight saved payloads, commit broader reservation before transfer release and preserve archived-only bytes and pending pins through cleanup, missing-byte refusal and failed final commits. Keep complete bundle assembly, baseline authority and activation separate.
- Completed at snapshot. Assemble all eight registered canonical payloads and publish their complete bundle index through one Node workflow. Own contents, identity, limits and callbacks before asynchronous work, verify every hash before isolated SQL validation and validate all current and archived endpoints before saving a prefix. Preflight all nine file roles, bind directories and file identities across phases, recheck all eight catalogs and reopen the published bundle before success. Preserve matching prefixes, temporary evidence and prior image pins after interruption, missing bytes, changed bindings or identities, failed publication commits and final read failures. Verify matching retries, cleanup protection, portable source ownership and packed libsql/WASM index consumers. Keep enrollment, baseline authority and activation separate.
- Completed at snapshot. Coordinate canonical destination staging through explicit complete or shared-only modes and independently trusted receiving identities. Own paths, limits, identities and callbacks before asynchronous work, bind directories and source artifacts, preflight destination evidence, recheck all eight source catalogs around active phases and verify destination artifacts and protected images before success. Preserve separately committed row stages, later edits, pending image pins and interrupted artifact files on failure. Revalidate completed artifact sets without source access, refuse damaged completion without reinstalling rows, and verify native and WASM destinations. Keep production history, bookkeeping and activation separate.
- Completed at snapshot. Add an internal versioned local snapshot format and capture helper with complete table coverage, exact tagged values, checkpoint selection and identity checks. Verify concurrent checkpoint reads and refuse malformed transport without changing source data.
- Completed at snapshot. Validate local snapshot rows in a separate empty database under canonical SQL constraints. Compare exact tagged read-back, roll back temporary rows and refuse success after connection, cleanup or commit failures.
- Completed at snapshot. Refuse temporary objects and incomplete or mismatched migration history before local validation. Recheck capture schema after checkpoint readers, read main local tables explicitly, preserve evidence after refused validation or reader-side schema changes, and require native and Node WASM coverage in the fixed capture gates.
- Completed at snapshot. Collect local checkpoint image requirements and merge selected shared-history manifests. Reject malformed active or inactive metadata and immutable name conflicts before SQL validation. Verify recovery-owner pins through cleanup and missing-file verification.
- Completed at snapshot. Bind local checkpoints to canonical snapshot hashes and UTF-8 byte lengths. Verify separately retained descriptors before SQL allocation, preserve exact TEXT and materialization order, and hash captured snapshots after the consistent read boundary closes.
- Completed at snapshot. Recheck combined checkpoint capture's managed schema and complete migration history after owning the history reader's result. Refuse malformed timestamps without numeric driver conversion, roll back reader-side schema and provenance changes before hashing, preserve exact source evidence and verify clean retries and result ownership on native and Node WASM adapters.
- Completed at snapshot. Persist trusted checkpoint descriptors in a local catalog with immutable identity bindings and idempotent registration. Preserve historical metadata through shared restoration and recovery exports, and verify competing registrations, rollback and migration.
- Completed at snapshot. Resolve snapshot validation expectations from the trusted catalog and recheck their binding after isolated validation. Refuse transport-supplied expectations, missing registrations and changed bindings without installing local rows.
- Completed at snapshot. Save original registered local snapshot payloads with synced temporary files, exclusive immutable publication and read-only interruption evidence. Refuse unsafe paths and changed contents, serialize catalog binding checks and preserve files after failed outer commits.
- Completed at snapshot. Read published registered payloads with an explicit host byte limit and expected identity. Verify canonical bytes and exact SQL values, refuse temporary evidence and recheck file identity and catalog binding after isolated validation without installing rows.
- Completed at snapshot. Connect saved registered payloads to stable recovery image owners. Check selected history IDs, commit pending protection before byte verification and preserve it after missing files or failed verification commits. Verify cleanup handoff and competing releases without publishing incomplete bundles.
- Completed at snapshot. Check shared manifests against baseline and full effect images while preserving extra invocation requirements. Validate both saved payloads before image reservation, recheck both files and catalog bindings under the image writer lock, and preserve earlier protection after verification or commit failures.
- Completed at snapshot. Bind per-record history manifests and combined image requirements to the original shared/local descriptor pair with canonical asset payloads. Verify independently retained content expectations, both source hashes and exact coverage while owning inputs before hashing.
- Completed at snapshot. Persist trusted asset descriptors with immutable original checkpoint bindings. Require both live source catalogs before registration, recheck all three catalogs after content verification and preserve orphaned metadata, exact local snapshots and version 26 JSON exports. Verify migration, rollback and competing connections.
- Completed at snapshot. Save and reopen registered asset-manifest payloads with synced exclusive publication and independent host limits for all three payloads. Validate both saved sources, canonical manifest contents and exact coverage, recheck all original bindings and files, and preserve interruption evidence after filesystem or commit failures without installing images.
- Completed at snapshot. Connect registered saved manifests to image reservation and protected byte verification. Carry all three original catalog bindings and files through reservation and verification, reject ambiguous inputs and preserve earlier owners after changed requirements, failed reads, verification or commits. Verify cleanup handoff, archived invocation-only bytes and competing writes.
- Completed at snapshot. Prepare selected execution records with independently trusted root IDs and counts. Bind finalized invocations, used and unused allocations, no-op children and complete effect attribution to the original shared checkpoint. Verify sequential trees, invocation image coverage, transport ownership and real captured scopes on native and Node WASM adapters without invoking handlers.
- Completed at snapshot. Persist trusted execution descriptors with original local checkpoint bindings. Require live matching shared and local expectations, recheck all three catalogs after verification and retain exact metadata through shared replacement, local validation and version 26 JSON exports. Verify orphaned inspection, migration, rollback and competing connections.
- Completed at snapshot. Save and reopen registered execution payloads with synced exclusive publication and independent limits for execution, shared and local reads. Validate both saved sources and execution attribution, recheck all three original catalog bindings and files, and preserve evidence after filesystem or commit failures. Verify unsafe paths, large inputs, exact source SQL values and competing writers without invoking handlers or installing rows.
- Completed at snapshot. Connect saved execution payloads to asset save/load and protected image verification through an explicit host byte limit. Require per-set root and child image coverage, including no-op and zero-effect records. Carry all four original catalog bindings and files through publication, reservation and verification while preserving interruption evidence and earlier owners after failures.
- Completed at snapshot. Prepare original action records with an independently trusted ID selection, first-recorded inputs and bindings, exact local sequence strings and provenance. Bind contents to the original execution descriptor, require stable root inputs and provider maps, preserve changed and skipped child inputs separately and check original invocation image requirements without running handlers.
- Completed at snapshot. Persist trusted original-action descriptors with exact original local bindings. Require matching live execution, shared and local sources, recheck all four catalogs after verification and preserve historical or orphaned expectations through shared replacement, exact local validation and version 26 JSON exports. Verify migration, rollback and competing registrations.
- Completed at snapshot. Save and reopen registered original-action payloads with synced exclusive publication and independent read limits for originals and all three saved sources. Verify original contents, source hashes, attribution and exact source SQL values. Recheck all four original catalog bindings and files, preserve interrupted evidence and refuse changed originals without running handlers or installing rows.
- Completed at snapshot. Connect saved originals to manifest storage and protected image verification through an explicit host byte limit that requires saved execution coverage. Check first-recorded and skipped inputs against the combined manifest while preserving current per-set coverage. Carry all five original catalog bindings and files through publication, reservation and verification and preserve earlier protection after failures.
- Original open requirement (continued in [P4-06](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Retain required history and assets while assembling recovery bundles. Publish only complete bundles.
- Completed at snapshot. Prepare retained origin, superseded rebase and authoritative effect sets for selected roots with a separately trusted inventory, complete per-run before-states and row and execution records. Bind original and selected source hashes, check selected contexts against materialization, validate both endpoints in isolated SQL databases and collect per-run image requirements without applying deselected runs.
- Completed at snapshot. Persist trusted retained-history descriptors with exact original local bindings and nested original, execution and shared expectations. Require all four live source catalogs, recheck all five bindings after content verification and preserve historical and orphaned metadata through shared replacement, local validation and version 26 JSON exports. Verify migration, rollback and competing registrations.
- Completed at snapshot. Save and reopen registered retained-history payloads with synced exclusive publication and independent read limits for retained data and all four sources. Validate per-run before and after SQL states, original and selected source contents, all five original catalog bindings and four saved source files. Preserve interrupted evidence after changed files, unsafe paths, competing writers and publication or commit failures.
- Completed at snapshot. Bind canonical per-run retained manifests and first-recorded input requirements to the exact retained-history binding and current asset descriptor. Verify all six source payloads, independent baseline and effect coverage for every run, original and selected invocation coverage, and the exact combined manifest including local requirements and host extras. Own all sources before hashing and preserve historical descriptors as metadata.
- Completed at snapshot. Persist trusted retained-manifest descriptors with exact original retained-history, local and current asset bindings. Require all six live source catalogs, recheck all seven expectations after content verification and preserve historical and orphaned metadata through shared replacement, isolated local validation and version 26 JSON exports. Verify migration, rollback and competing registrations.
- Completed at snapshot. Save and reopen registered retained manifests through synced exclusive publication with independent read limits for the manifest and all six saved sources. Check all seven original catalog bindings, validate exact source SQL states and per-record coverage, recheck source and manifest files and preserve interrupted evidence after unsafe paths, changed bytes, competing writers and publication or commit failures.
- Completed at snapshot. Connect saved retained manifests to image reservation and protected byte verification through explicit retained-history and retained-manifest read limits with all saved source limits. Carry all seven original catalog bindings and files through reservation and verification. Commit pending pins before physical reads and preserve earlier protection after changed evidence, failed verification or commits, cleanup handoff and competing writes.
- Completed at snapshot. Prepare original-action archives with independent root and action inventories, including roots outside the current materialization and skipped descendants. Preserve every current original record exactly, validate first-record order and provider relations, bind canonical contents to the current original descriptor and verify all three source payloads. Collect complete archived-input image requirements without selecting or executing additional roots.
- Completed at snapshot. Persist trusted action-archive descriptors with exact original local bindings. Require all four live source catalogs, own inputs before reads and recheck all five expectations after verification. Preserve historical and orphaned metadata through shared replacement, exact local snapshots and version 26 JSON exports. Verify migration, rollback and competing registrations.
- Completed at snapshot. Save and reopen registered action archives through synced exclusive publication with independent limits for the archive and all four saved sources. Validate source SQL states, complete first-record inventories and exact current originals. Recheck all five original catalog bindings and saved source files, preserve archive file identity and retain interrupted evidence after unsafe paths, changed contents, competing writes and publication or commit failures.
- Completed at snapshot. Prepare run archives bound to broader original-action expectations with independent trusted run inventories. Preserve selected contexts, validate all four sources and every nested run hash, check exact original root inputs and provider maps, validate all before and after SQL states and the current baseline when no runs are selected, and collect per-run image requirements without applying additional runs.
- Completed at snapshot. Persist trusted run-archive descriptors with exact original local bindings. Require all five live source catalogs, own inputs before reads and recheck all six original expectations after content verification. Preserve historical and orphaned metadata through shared replacement, exact local snapshots and version 26 JSON exports. Verify migration, rollback and competing registrations.
- Completed at snapshot. Save and reopen registered run archives through synced exclusive publication with independent limits for the run file and all five sources. Validate exact source SQL values and every independent run endpoint, recheck all six original catalog bindings and saved source files, preserve run file identity and retain interrupted evidence after unsafe paths, changed contents, competing writers and publication or validation commit failures.
- Completed at snapshot. Bind per-run manifests and all archived first-record input requirements to the exact run archive binding and current asset descriptor. Verify all seven source payloads, independent baseline, full effect and actual invocation coverage, and the exact union with current local requirements and host extras. Preserve never-executed inputs, own all sources before hashing and keep historical descriptors readable as metadata.
- Completed at snapshot. Persist trusted broader run-manifest descriptors with exact original bindings. Require all seven live source catalogs, own inputs before reads and recheck all eight expectations after verification. Preserve historical and orphaned metadata through shared replacement, exact local validation and version 26 JSON exports. Verify migration, rollback and competing registrations.
- Completed at snapshot. Save and reopen registered broader run manifests through synced exclusive publication with independent limits for the manifest and all seven sources. Validate exact source SQL values, every independent run endpoint and complete per-record image coverage. Recheck all eight original catalog bindings and every source file, preserve manifest file identity and retain interrupted evidence after unsafe paths, changed contents, competing writes and publication or validation commit failures.
- Completed at snapshot. Connect saved broader run manifests to image reservation and protected byte verification. Carry all eight original catalog bindings and files through reservation and verification, preserve current and per-run invocation coverage, and retain earlier protection after failures.
- Completed at snapshot. Prepare recovery bundle indexes binding all eight exact payload references and complete image requirements to an independently trusted descriptor. Verify every source, fixed role coverage, full host identity and independent per-record requirements while owning inputs before hashing. Preserve historical metadata without authorizing publication or installation.
- Completed at snapshot. Publish bundle indexes only after all eight saved payloads and required image bytes are validated and protected. Preserve interrupted evidence and refuse incomplete artifacts.
- Completed at snapshot. Validate device, workspace, epoch and checkpoint identities before loading a local snapshot once. Refuse complete recovery with a missing or mismatched snapshot.
- Completed at snapshot. Persist one immutable destination installation record outside portable local snapshots, shared projections and JSON exports. Preserve it through JSON imports and refuse transported authority, conflicting descriptors, unsupported schemas and incomplete migration history.
- Completed at snapshot. Read destination migration timestamps without JavaScript number conversion. Require INTEGER storage, report malformed history consistently before validation allocation and preserve all destination rows and receipts on first local, shared and shared-only staging attempts and matching retries. Verify corrected-history retries on native and Node WASM adapters.
- Completed at snapshot. Install exact local rows and the destination record in one commit after isolated validation. Preserve absent metadata and pending operations, verify tagged read-back and rollback, serialize competing writers and acknowledge matching retries without replaying later edits.
- Completed at snapshot. Stage the reconstructed shared projection once after matching local installation. Require empty shared tables, preserve current local rows and migration history, suppress and restore mutating business triggers atomically, verify exact tagged read-back and roll back rows and authority together.
- Completed at snapshot. Preserve distinct infinity signs in provisional SQL images used for protected metadata comparisons. Verify shared staging rollback and retry after publication changes an opaque local observation, while keeping finalized rows and recovery payloads restricted to finite REAL values on native and Node WASM.
- Completed at snapshot. Persist immutable shared installation metadata outside portable snapshots, shared projections and JSON dumps. Validate complete published bundles before first staging, serialize competing installations and preserve later edits on matching retries without reopening source files.
- Completed at snapshot. Stage explicit shared-only recovery in a new destination under an independently trusted receiving identity. Install no source local paths, uploads, manifests or pending operations. Refuse populated destinations and conflicting recovery modes, preserve later edits on retry and validate complete published source bundles before first staging.
- Completed at snapshot. Inspect pending file operations in staged complete recovery without automatically repeating filesystem changes. Require matching local installation authority, preserve exact tagged journal values and unsafe timestamps, bound disk observations and refuse stale reports after concurrent journal changes.
- Original open requirement (continued in [P4-07](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Add durable epoch transitions that block application writes across connections and restarts.
- Completed at snapshot. Prototype durable epoch transitions with persistent write blocking, atomic ordered migration batches and restart recovery. Preserve archived history, refuse missing rebuilt-table guards, validate candidate baselines and image bytes, roll back failed commits and never repeat committed repair on native and Node WASM adapters.
- Original open requirement (continued in [P4-07](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Implement trusted migrate mode and atomic migration batches covering schema, data, migration history, progress and mode cleanup.
- Original open requirement (continued in [P4-07](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Resume incomplete transitions without rerunning committed repair. Validate guards and rows before atomically activating the new baseline.
- Original open requirement (continued in [P4-08](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Verify baseline replay against the compatibility corpus, populated workspace upgrades, restoration constraints, corrupt images and interrupted activation.
- Original open requirement (continued in [P4-08](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Verify validation rejects loaded rows whose storage classes or REAL bits differ from the target projection, even when constraints pass. Preserve the existing destination on failure.
- Original open requirement (continued in [P4-08](../../plans/action-stamping-tasks.md#4-implement-baselines-restoration-and-migration-recovery)). Verify consistent local recovery snapshots and migration interruption before and after each durable boundary.

### 5. Record filesystem operations and protect assets

- Original open requirement (continued in [P5-01](../../plans/action-stamping-tasks.md#5-record-filesystem-operations-and-protect-assets)). Add pending and confirmed local file-operation records with affected paths and intended content hashes where applicable.
- Completed at snapshot. Journal taskspace directory claims before disk work, atomically confirm local attachments, retain interrupted evidence and report it through `doctor` without retrying callbacks. See [local filesystem operation records](../../filesystem/local-file-operations.md).
- Completed at snapshot. Guard creation's separate claim journal with owned inputs, original shared fields and exact intent. Refuse compensation after shared edits, local metadata, new card links or changed error evidence, verify compensation and final attachment publication after triggers, preserve completed disk work and report recovery needs through HTTP and CLI creation.
- Completed at snapshot. Attach a device-local directory to an existing namespaced shared taskspace through `taskspace attach`. Commit local intent before disk work, preserve shared rows on success and failure, and recover interrupted confirmation without retrying directory creation.
- Completed at snapshot. Verify existing-taskspace attachment's namespace, exact path and path kind, observation and marker after confirmation triggers. Run host publication checks before final journal receipt verification, roll back changed publication without repeating directory work and cover external-directory CLI recovery with large shared timestamps.
- Completed at snapshot. Bind claim recovery confirmation to the inspected immutable intent and recorded error. Verify the final receipt, namespace and attachment after database triggers, roll back changed evidence, preserve large shared timestamps and leave later edits alone after an already confirmed receipt.
- Completed at snapshot. Verify stable marker identity, size and nanosecond modification metadata across claim and managed-directory reads. Recheck directory identities and refuse replacement, changed bytes and symlinks while allowing unrelated directory edits. Reread the claim marker after receipt publication, preserve pending errors and attachment state on refusal, and verify explicit retries without filesystem replay.
- Completed at snapshot. Bind every managed-directory observation to the resolved workspace root and its physical directory identity. Refuse root retargeting, disappearance, loops and replacement even for absence results. Preserve stable root aliases, roll back removal confirmation and shared links on changed final evidence, and verify retries without directory callbacks or changes to newer workspace contents.
- Completed at snapshot. Recheck parent identities and missing paths before accepting file or managed-directory absence. Refuse appearing entries, replaced parents and symlinks across removals, renames, moves and layouts, retain valid results after unrelated sibling edits, and verify final-confirmation rollback and explicit retries that preserve newer entries.
- Completed at snapshot. Bind claim, file and directory recovery to journal evidence captured before queueing. Refuse changed identity, intent, creation time, pending errors and receipt resets before disk inspection, retain current files and database rows, and keep identical concurrent confirmation idempotent when claim errors are cleared.
- Completed at snapshot. Journal all five file mutation methods with intended hashes where applicable, preserve evidence after statement and commit failures, and inspect disk state without retrying callbacks.
- Completed at snapshot. Own shared journal inputs before asynchronous preparation, verify pending identity and creation time before disk work and publication, and verify final confirmation and error records after triggers. Roll back altered publication, preserve separately committed errors and cover all five file methods plus managed move/removal without repeating disk work.
- Completed at snapshot. Journal managed-directory deletion and legacy combined rename, retain marker and directory identity evidence, and commit shared changes and confirmation atomically.
- Completed at snapshot. Journal CLI layout moves and intermediate paths, atomically confirm attachment updates, and retain completed disk changes instead of unrecorded compensating moves.
- Completed at snapshot. Add explicit abandonment of reviewed pending operations while retaining intent, errors, reason and timestamp. Refuse automatic retries of pending layout work.
- Completed at snapshot. Bind abandonment to the evidence inspected before waiting for the taskspace queue. Refuse changed identity, intent, creation time or error, verify the final decision and retained evidence after database triggers, and cover rollback, identical concurrent decisions and CLI retries.
- Completed at snapshot. Recover completed directory moves, layout changes and removals with snapshot and disk checks, atomic database confirmation and no filesystem retries. Preserve blocked and failed recovery evidence.
- Completed at snapshot. Refuse layout completion when another recorded path contains a conflicting directory or marker. Preserve unmarked ancestors needed for nested destinations, detect conflicts before and after publication, roll back attachment and journal changes, and verify explicit recovery after review without repeating disk work.
- Completed at snapshot. Verify directory recovery's final receipt, namespace, shared record, attachment, cleared removal links and disk outcome after database triggers. Roll back changed publication without repeating disk work, preserve retained local observations by SQL storage class and value, and cover moves, layout changes, removals and CLI recovery retries.
- Completed at snapshot. Apply shared published-state checks to live moves, removals and layout changes after confirmation triggers. Own requests, shared snapshot values, callbacks, directory identity and allowed batch IDs before asynchronous work. Preserve completed disk changes and configuration after failed publication, and verify direct and temporary layout recovery without repeated moves.
- Completed at snapshot. Preserve exact local observations through legacy HTTP rename and removal without decoding them. Read only identities and paths for nesting protection, capture database context and routing before queueing, preserve hidden-taskspace 404 responses, and verify rollback and recovery without repeating disk work.
- Completed at snapshot. Inspect interrupted taskspace file operations against disk state on startup and explicitly confirm reviewed outcomes without repeating filesystem callbacks. Preserve recorded errors and blocked evidence.
- Completed at snapshot. Verify the final file recovery receipt, visibility, attachment and disk outcome after database triggers. Roll back changed evidence without overwriting newer files, and confirm all five operations while preserving shared and local observation timestamps outside JavaScript's safe integer range.
- Completed at snapshot. Bind file content observations to the opened descriptor and current path before and after hashing. Refuse replacement, in-place edits, growth, removal and unsafe parent changes during reads. Verify confirmation rollback, retained newer bytes and pending evidence, descriptor cleanup and explicit retries.
- Completed at snapshot. Apply the same outcome checks to live file mutations after confirmation triggers. Own requests and path resolvers before asynchronous work, preserve newer disk state and separately committed attachments, and route all five methods without decoding unrelated shared or local timestamps. Cover recovery parity and HTTP failure responses.
- Completed at snapshot. Capture database context, routing and file intent before waiting in the host queue for all five mutation methods. Capture directory creation input without yielding, retain original save hashes and signatures, and resolve attachments after preceding queued moves.
- Completed at snapshot. Inspect pending directory claims on authenticated server startup and provide explicit attachment confirmation with live marker, identity and attachment checks. Preserve blocked claims without repeating filesystem work.
- Original open requirement (continued in [P5-02](../../plans/action-stamping-tasks.md#5-record-filesystem-operations-and-protect-assets)). Add asset manifests to baselines and effect sets, covering references in invocations and full before and after images.
- Completed at snapshot. Add internal image-manifest collection, canonical validation, byte verification and collision checks. Verify requirements from real captured history on native and WASM adapters.
- Completed at snapshot. Persist manifests with prototype baselines and completed effect sets. Reopen stored history, verify selected bytes before restoration, and refuse changed history or failed manifest commits without replacing rows.
- Completed at snapshot. Reserve image names with durable staging pins before files become visible, then write and verify their bytes.
- Original open requirement (continued in [P5-03](../../plans/action-stamping-tasks.md#5-record-filesystem-operations-and-protect-assets)). Commit image references, manifests and staging completion together. Preserve staging pins after rollback.
- Completed at snapshot. Complete installed upload pins with application card create and update transactions. Preserve immutable metadata and pin protection after statement or commit failures.
- Completed at snapshot. Complete upload pins and enumerate active and abandoned filenames through portable native and WASM queries. Preserve exact SQL timestamps and reference rollback, verify changed references after triggers and keep large imported pin sets protected.
- Completed at snapshot. Confine completion to its declared upload batch and preserve every manifest owner and every unselected upload, including completed history and abandonment evidence. Refuse trigger-side additions, removals or metadata changes, preserve exact SQL values across all protection states and verify large completion batches and dependent card rollback on native and Node WASM adapters.
- Original open requirement (continued in [P5-03](../../plans/action-stamping-tasks.md#5-record-filesystem-operations-and-protect-assets)). Serialize file installation, staging transitions and cleanup decisions so protection transfers without a gap.
- Completed at snapshot. Serialize local upload installation, card-reference pin transfer and cleanup with the database writer lock. Preserve pending files and deletion requests during contention and rollback.
- Original open requirement (continued in [P5-02](../../plans/action-stamping-tasks.md#5-record-filesystem-operations-and-protect-assets)). Protect assets needed by live rows, uploads, staged transfers, pending work, retained history and recovery records.
- Completed at snapshot. Add durable local manifest reservations, protected byte verification and explicit owner release. Make cleanup honor every registered owner and preserve local protection through shared restoration.
- Completed at snapshot. Verify complete manifest reservation, retention and release receipts after database triggers on native and Node WASM adapters. Bind owner metadata across host byte verification, recheck bytes after retention publication and verify the final receipt after the last read. Roll back dependent writes while preserving prior protection.
- Completed at snapshot. Refuse manifest publication when triggers or host byte reads change other owners or upload records. Preserve exact unrelated SQL values across every owner and upload state, including unsafe integer timestamps, adjacent REAL values, text and blobs. Verify rollback on native and Node WASM adapters and keep explicit multi-owner transfers within one transaction.
- Completed at snapshot. Copy complete published-bundle image requirements into a staged destination under explicit complete or shared-only identities. Commit protection before file creation, publish exact immutable bytes without overwrites, reuse verified finals and archives, preserve interruption evidence and pending pins after failures, and serialize final retention with cleanup.
- Completed at snapshot. Retain all eight bundle payloads and their index in staged complete or shared-only destinations after image installation. Reopen without source catalogs or files, verify trusted descriptors and exact SQL states, preserve interrupted evidence and recheck file identities and destination protection without installing production history or activating writes.
- Completed at snapshot. Restore canonical originals, executions and sealed effects from staged bundles in complete and shared-only modes. Require complete origins, validate isolated run endpoints and a temporary ledger, preserve exact sequence integers and tagged attribution, and roll back ledger and sequence changes together. Recheck destination artifact identities, retained protection and physical images under the writer lock without source access. Refuse partial or conflicting ledgers and preserve later history and receiving edits on matching retries.
- Completed at snapshot. Inspect a restored destination's baseline and ordered selection from independently verified bundle contents in one read snapshot. Require matching staging metadata, retained image authority, exact canonical ledger rows and sequence high-water mark. Verify every archived root and exact current shared projection, preserve local observations and return immutable checkpoint selection without SQL writes or activation authority.
- Completed at snapshot. Install immutable initial materialization bookkeeping from the verified staged bundle. Persist the baseline and ordered selected sets under destination authority after checking exact shared rows, restored history and image protection. Preserve all other rows, sequence counters and exact installation observations through callbacks and failed commits. Verify destination artifacts and image bytes in the Node host and preserve later receiving edits on matching retries. Keep the record outside portable snapshots and JSON exports.
- Completed at snapshot. Coordinate canonical staged-destination history restoration, bookkeeping, durable write blocking and epoch activation under one host workflow with owned identities, mode, limits and callbacks. Retain all nine artifact identities across separately committed phases, verify images under each writer lock and preserve committed prefixes after refusal or failed commits. Acknowledge already active destinations without repeating initial-snapshot preflight, preserve later captured work and verify complete/shared-only modes, input ownership, inter-phase artifact replacement, every commit failure and matching retries with source artifacts offline.
- Completed at snapshot. Terminate the staged activation workflow before and after each of its four commits. Observe exact committed SQL state through fresh connections, verify writer exclusion before commit and require unchanged schema, unrelated rows, prior protection, staged artifacts, image bytes and deletion requests. Resume complete and shared-only destinations from independently trusted descriptors and destination files with source artifacts offline. Preserve every earlier phase receipt and sequence head through restart and repeated active acknowledgments, and verify direct-write refusal and next-checkpoint capture in fresh processes.
- Completed at snapshot. Inspect verified recovery activation progress through one portable read snapshot without writes, writer callbacks, validation database allocation or activation authority. Authenticate owned bundle contents and identities, verify retained SQL image ownership and exact inactive rows and history, reject conflicting or incomplete committed prefixes and return current applied selection after activation. Verify complete/shared-only phases, input ownership, malformed authority, released protection, capture scopes, sequence and row changes, native/WASM adapters and packed public consumers.
- Completed at snapshot. Inspect activation progress from staged destination files through one SQL read snapshot without source access, writer locks or validation databases. Own identities and all nine limits before yielding, authenticate each artifact and retained bundle image, verify immutable image identities and retain directory and file observations through final checks. Refuse temporary evidence, unsafe paths, changed payloads or images and live paths appearing during archive reads. Preserve earlier rows, exact sequence values and files, allow independent local writes while reading and verify complete/shared-only phases, later capture, native/WASM destinations and supplied portable transactions.
- Completed at snapshot. Verify staged activation progress in fresh read-only processes while writers are paused before and after every activation commit and after process death. Resume from independently trusted metadata and destination artifacts with the source offline, preserve exact SQL state and file identities and require one read snapshot without writer calls or validation database allocation. Pause an actual image read while another process activates complete and shared-only destinations, retain the earlier snapshot's phase, observe active state on the next read and verify later captured selection after committed process death.
- Completed at snapshot. Expose read-only staged recovery inspection through the CLI with independently trusted, bounded version 1 expectations and all nine positive safe read limits. Use the persistent workspace database, retain input, workspace and database identities and print compact text or JSON progress without payload contents. Refuse malformed expectations, unsafe or missing files, incomplete migration history, temporary evidence and failed byte verification without migrations or repairs. Verify complete/shared-only phases, persistent database selection during memory sessions and exact SQL and file preservation.
- Completed at snapshot. Expose staged canonical capture activation through an explicit CLI `--apply` boundary using independently trusted expectations and the resumable four-phase host workflow. Bind input and destination identities before and after transaction work and before each commit, initialize and dispose isolated validation databases, preserve committed prefixes after process termination or changed expectations and report current progress and phase change flags. Verify complete/shared-only activation, matching retries, direct-write blocking, corruption and migration refusal, source-offline restart and source and compiled CLI execution.
- Completed at snapshot. Expose read-only canonical root history inspection through trusted staged recovery expectations. Verify progress and retained history in one SQL snapshot, distinguish absent and retained originals from selected runs, preserve exact sequence strings and report compact metadata without inputs, bindings or row contents. Verify complete/shared-only destinations, source-offline inspection, unselected and superseded runs, later captured work, child-ID refusal and exact SQL and file preservation. Pause a real CLI image read while another connection activates in WAL mode, preserve the earlier absent-root snapshot and observe retained history on the next inspection. Keep payload-matched retries and hub outcomes separate.
- Completed at snapshot. Match canonical origin requests through the CLI using separately trusted recovery and origin expectation files. Bound both version 1 packets, retain their file identities, verify progress and original invocation, complete bindings and capture stamp in one SQL snapshot, and report compact recorded or absent metadata without payload output. Refuse mismatches and reused identities, preserve original sequences and later runs, verify complete/shared-only destinations with the source offline, and cover same-byte file replacement and concurrent WAL activation through actual image reads. Keep automatic retries, handler replies, additional image verification and hub outcomes separate.
- Completed at snapshot. Activate the recovered epoch for canonical captured writes after exact current materialization, initial bookkeeping, retained history, sequence head and protected image verification. Preserve immutable initial authority and write-block intent, admit shared writes only during handlers and history only during publication, verify origin device and active epoch/schema before entry and recheck authority receipts through capture. Roll failed activation back, verify fresh-process direct-write refusal and destination file checks, preserve later captured work on matching retries and exclude transported activation authority from snapshots and JSON.
- Completed at snapshot. Retain dense applied-history ordering for activated recovery. Seed the initial verified selection during activation and append each completed captured run under publication ownership in the same transaction. Preserve repeated-root before-image chains, protect the list through handler and local publication receipts, verify exact live reconstruction before capture and expose an immutable current selection for checkpoint capture in one snapshot. Verify refusal, failed commits, restart, native and WASM adapters and packed public consumers. Exclude destination authority from portable snapshots and JSON. Keep reconciliation, reordered selections and baseline replacement separate.
- Completed at snapshot. Capture subsequent checkpoints through a public activation-bound API with an independently trusted receiving identity and a new checkpoint ID. Own identity before yielding, preserve workspace, device, epoch and schema, read current selection and all four formats in one snapshot and hash after read completion. Refuse absent authority, identity conflicts and reused activation checkpoint IDs without writes. Verify native, WASM and packed public consumers, including repeated-root applied history.
- Completed at snapshot. Terminate prepared checkpoint registration on both sides of its final commit after all four descriptor writes. Read exact schema, rows and sequence state from fresh connections while paused and after process death. Require all-or-nothing catalog publication, preserve unrelated SQL state and every prepared file identity and byte, resume without captured arrays and verify matching retries preserve exact committed observations without rewriting files.
- Completed at snapshot. Terminate the combined checkpoint retention workflow on both sides of reservation and retention commits and during an actual image read. Verify durable absent, pending or retained owner state from fresh connections and writer exclusion while work is paused. Resume verification from saved files and trusted catalog metadata without captured arrays, preserve exact SQL observations and prior owners on repeated retries, and require unchanged manifests, source files and image bytes and identities.
- Completed at snapshot. Extend the saved-checkpoint asset workflow through physical image retention after separately committed pending protection. Return distinct save, reservation and retention receipts, recheck source and manifest evidence before complete success and never release prior owners automatically. Preserve pending or retained protection after missing bytes, corrupt bytes, failed retention commits and final evidence refusal. Verify byte rechecks on matching retries, unchanged earlier observations, recovery after explicit transfer release, native and WASM validation and fresh-process completion without captured arrays.
- Completed at snapshot. Join canonical checkpoint manifest saving and durable image reservation through a Node host workflow. Retain source catalogs, asset metadata and file identities through reservation, commit protection before any caller-controlled transfer release and leave byte verification separate. Preserve saved files and prior owners after failed reservation commits, preserve pending owners after final evidence refusal, and verify retries, missing-byte recovery, cleanup after explicit transfer release, native and WASM validation and fresh-process reservation with physical images offline.
- Completed at snapshot. Terminate the saved-checkpoint image workflow on both sides of registration and file-publication commits and at temporary creation, write, sync, hard-link and publication boundaries. Require exact source schema, unrelated rows, sequences, source files and image-byte preservation. Verify registration rollback or durable metadata, retained temporary evidence without automatic promotion, restart from saved sources and trusted catalog metadata and repeated matching retries without rewriting completed manifests or changing prior owners.
- Completed at snapshot. Derive, register and save the image manifest for a saved canonical checkpoint through one Node workflow. Own options, identity, all five limits and catalog before asynchronous work. Refuse oversized output before registration, retain workspace and source-file identities and all four catalog expectations across phases, preserve committed metadata and prior image protection after file-save refusal and reuse matching records and files on retry. Verify changed inputs, source-file and catalog replacement, native and WASM validation and fresh-process publication without captured arrays or image-byte reads. Keep image reservation and prior-owner release explicit.
- Completed at snapshot. Derive canonical checkpoint image requirements from saved registered source files through a Node host helper. Own the trusted catalog before asynchronous reads, verify all four files, source bindings and SQL states, and reuse the portable producer for baseline, transient, input-only, skipped-original and local image coverage. Refuse missing files or descriptors without changing prior image protection. Verify native and WASM validation, owned inputs and fresh-process derivation with physical images offline, and retain existing reservation, retention and failed-commit checks. Keep image byte reads, registration and owner release explicit.
- Completed at snapshot. Join prepared checkpoint file verification and four-descriptor registration through a Node host boundary. Own trusted descriptors, identity and limits before asynchronous work, validate all four files and isolated SQL states, then recheck files and compatible catalog records under the final writer lock before and after atomic registration. Revalidate matching retries, acknowledge matching concurrent registration, preserve conflicting registrations and roll catalog writes back after changed files or failed commits. Verify native and WASM validation and fresh-process registration without captured arrays.
- Completed at snapshot. Terminate native checkpoint preparation after temporary creation, write, file sync, hard linking, publication of the local file and both sides of commit. Require exact source schema, row and sequence preservation across fresh connections. Preserve temporary bytes and file identities, refuse automatic reuse of matching linked temporary evidence, resume completed prefixes with original payloads and verify and register complete files in a fresh process using descriptors alone.
- Completed at snapshot. Verify complete prepared checkpoint files before registration through an unregistered loader with independently trusted descriptors, identity and per-role limits. Require absent catalog entries, refuse missing files and temporary evidence before SQL validation, recheck catalog absence, directory and file identities after validation, and return immutable payloads without registration or installation. Preserve incomplete prefixes and concurrent registrations, verify native and WASM validation, and verify before registering in a fresh process without captured arrays.
- Completed at snapshot. Prepare four checkpoint payload files before registration through independently trusted descriptors, identity and limits. Validate every hash and isolated SQL state, refuse existing or concurrent registration and publish under the existing writer-locked immutable file protocol without catalog writes. Preserve completed files after interrupted publication transactions, reuse matching files and register and reopen from a fresh process with descriptors alone. Keep incomplete-prefix recovery, image reservation and complete bundles separate.
- Completed at snapshot. Save successive activation-bound checkpoints through committed four-descriptor registration and the existing payload workflow. Preserve original captured payloads through validation refusal, later captured writes and matching file retries. Refuse changed recaptures under an already registered ID, include prior catalogs in a new checkpoint without self-reference, and reopen both saved snapshots while preserving current materialization, earlier files and activation authority. Verify complete and shared-only destinations with native and WASM validation and source artifacts offline.
- Completed at snapshot. Terminate native activated canonical captures after handler completion, retained image ownership, staging release, capture completion and both sides of commit. Inspect every SQL table, schema and exact sequence counter from fresh connections, require competing cleanup to respect the writer lock, preserve prior history and image owners, and verify unchanged bytes, file identities and pending deletion requests. Resume uncommitted captures without duplicate originals or sets, verify the current selection and next checkpoint in new processes, and acknowledge matching activation after publication with the source offline.
- Completed at snapshot. Persist transaction-owned canonical capture scope markers for root and nested handler ownership, between-handler boundaries and history publication. Check exact root, current action, effect-set, device, epoch, schema and phase through handler and local publication boundaries. Clear markers before success, roll them back with failed capture and commits, refuse pre-existing or forged markers and reject recovery readiness while a scope is present. Exclude runtime scope from shared projections, portable snapshots and JSON without changing existing write blocks or granting activation authority.
- Completed at snapshot. Persist a verified recovery destination's immutable write block after exact current row, ledger, sequence, bookkeeping and image checks. Guard shared and canonical history inserts, updates and deletes across connections and restarts, refuse captured no-op roots before handler entry and keep local observations writable. Protect block metadata and all unrelated rows and counters through host checks and failed commits. Recheck destination files and images in the Node host, preserve matching retries and exclude transported blocking intent from snapshots and JSON. Keep unblocking and epoch activation separate.
- Completed at snapshot. Verify current recovery activation prerequisites under the destination writer lock. Require matching installed bookkeeping, the exact restored ledger and sequence head, current shared projection and retained image authority. Recheck staged artifact identities and physical bytes in the Node host without source access, protect every managed SQL row and sequence through callbacks, refuse later shared edits or appended history and return a snapshot without granting authority.
- Completed at snapshot. Expose opt-in canonical SQL capture through the public actions entry and connect it to the Node effect-set image host. Own metadata and catalogs eagerly, select invocation and complete effect image requirements, preserve immutable image identities and verify real repair, finalized composition plans, transient images, file refusals and atomic commit rollback. Require portable coverage in native, WASM and browser CI gates and packed public consumers.
- Completed at snapshot. Discover canonical capture image descriptors from existing local bytes when the host has no supplied catalog. Own metadata and root before asynchronous work, derive required names from complete invocations, executions and effects, hold the image writer lock through bounded live or archive discovery and publish through the existing guarded retention boundary. Preserve immutable identities from released owners, avoid unrelated reads and file installation, and verify real repair, no-ops, transient and invocation-only references, archive use, changed bytes, failed commits and competing cleanup. Keep filesystem code outside the portable factory, verify shared supplied-catalog behavior on native and WASM and retain browser runtime checks in CI. Keep incoming staging, baseline authority and default CLI routing separate.
- Completed at snapshot. Connect prototype baseline and effect-set publication to local manifest ownership. Verify protected files, atomic staging handoff and upload completion, cleanup contention and retained images after history is deselected.
- Completed at snapshot. Recheck capture receipts after prototype baseline and action ownership publication. Preserve exact history, execution metadata, schema, guards, epochs, migration state, sequence and shared rows. Verify callback and ledger-trigger rollback, earlier retained history and connection flags on native and Node WASM, and require the suite in every capture gate.
- Completed at snapshot. Connect prototype epoch candidates to durable baseline image owners. Reserve protection before image reads, retain it with candidate publication, require exact retained protection at activation and preserve earlier owners and pins after failed validation or commits. Verify restart, cleanup contention and protection after the last live reference disappears.
- Completed at snapshot. Recover verified published uploads or explicitly abandon reviewed pins without repeating filesystem work. Preserve intent, errors and decisions, and keep live references protected during cleanup.
- Completed at snapshot. Verify image upload recovery and abandonment receipts and card-reference presence after database triggers. Preserve exact intended metadata and decision evidence, recheck recovered bytes and temporary-file absence, and retain prior pins and newer disk state after refused publication.
- Completed at snapshot. Verify upload reservation, installation, error recording and card-reference completion after database triggers. Preserve separately committed errors, verify the whole completion batch and other unfinished pins, retain exact SQL timestamps and refuse changed disk publication without repeating installation.
- Completed at snapshot. Preserve all other owners and uploads through reservation, installation, error recording, recovery and abandonment. Bind recovery checks across byte reads and matching installed retries, keep separately committed owner decisions intact between phases and preserve original pins and disk evidence after refusal.
- Completed at snapshot. Bind image byte verification to path and descriptor receipts before and after reading. Refuse observed changes to size, inode, modification time or change time, including edits with restored modification times. Verify short reads, descriptor closure, live and archived files, invalid intent preflight and atomic import history and ownership rollback after the final read changes following staging release. Preserve newer files and retained staging for a fresh retry.
- Completed at snapshot. Retain workspace and managed directory identities across image evidence reads and archive fallback. Own intent metadata before yielding, refuse directory replacement, symlinks, redirected aliases and live entries appearing during archive reads, and preserve newer paths and bytes. Verify unchanged file metadata, atomic import history and ownership rollback, retained staging and explicit path review before retry.
- Completed at snapshot. Archive unused regular images through synced exclusive hard links. Preserve conflicting archive entries, resume matching interrupted links and refuse symlinked managed directories without changing outside bytes.
- Completed at snapshot. Sync deletion requests before card commits and acknowledge only the original empty regular request after removal sync checks. Preserve requests after failed commits, unsafe entries, interrupted publication and request replacement.
- Completed at snapshot. Terminate native image workers at reservation, temporary creation and writes, file and directory syncs, publication, card completion, archive and deletion-request boundaries. Verify database integrity and exact retained evidence after reopening, preserve queued deletion requests behind pending pins and live references, refuse cleanup from competing processes while writers remain paused, and resume cleanup or explicit recovery in fresh processes.
- Completed at snapshot. Terminate native prototype actions at handler completion, retained-owner publication, staging release and both sides of commit. Verify atomic history and protection rollback, recorded invocations and effects, retained bytes after all live references disappear, competing cleanup refusal and unchanged files across restart and database retry.
- Original open requirement (continued in [P5-04](../../plans/action-stamping-tasks.md#5-record-filesystem-operations-and-protect-assets)). Verify cleanup races and crashes before file creation, after installation and after action commit.
- Original open requirement (continued in [P5-05](../../plans/action-stamping-tasks.md#5-record-filesystem-operations-and-protect-assets)). Enable mandatory guards and ship version one only after phases 1–5 and their verification pass.
