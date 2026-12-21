---
"kozane": patch
---

Require capture for writes through the managed workspace host. Refuse writes when
enrollment is missing and keep capture hooks owned by the host. Managed JSON
imports require the workspace host and preserve destination-local rows instead of
falling back to legacy replacement. Normal CLI and server startup establish
enrollment before returning writable connections.

Remove optional recording arguments from taskspace label helpers, shared taskspace
create, rename and remove services, kept-directory removal, managed creation,
exact-name creation and managed removal.
These writes require a bound action host, including on low-level unbound
adapters. Portable integrations supply trusted capture through `@kozane/core/actions`.

Remove optional recording arguments from namespace creation, rename, removal and
default selection. These helpers and services require a bound action host.
Preserve original capture-hook errors when native adapters normalize SQL failures.

Remove optional recording arguments from layer creation, rename, removal and
reordering. These helpers and services require a bound action host.

Remove optional recording arguments from partition creation, rename and removal.
These helpers and services require a bound action host.

Remove optional recording arguments from warp creation, position updates and
removal. These helpers and services require a bound action host.

Remove optional recording arguments from inventory creation, updates, removal,
stowing and taking cards. These helpers and services require a bound action host.

Remove optional recording arguments from glue creation and removal. These helpers
and services require a bound action host.

Remove optional recording arguments from scope creation, rename, board removal,
membership changes and area changes. These helpers and services require a bound
action host.

Remove the optional recording argument from card splitting (`cards.squash`). Its
helper and service require a bound action host.

Remove the optional recording argument from card creation (`cards.create`). Its
helper and service require a bound action host. Upload-pin completion remains in
the same transaction as shared creation and history publication.

Remove the optional recording argument from card updates (`cards.update`). Its
helper and service require a bound action host. Upload-pin completion remains in
the same transaction as shared edits and history publication.

Remove optional recording arguments from single-card and batch card deletion.
These helpers and services require a bound action host. Cleanup callbacks remain
available, and file cleanup follows the committed shared deletion and history.

Remove optional recording arguments from card position updates, layer and
partition assignments, stacking and namespace moves. These helpers and services
require a bound action host.

Remove the optional recording argument from CLI layer movement. The helper
requires a bound action host before resolving references. Preserve capture-hook
errors when database adapters normalize SQL-shaped failures after rollback.

Remove optional recording arguments from CLI scope creation, membership changes
and workspace deletion. These helpers require a bound action host. Capture
validation errors retain their identity instead of becoming membership errors.

Remove optional recording arguments from CLI warp and inventory creation. Both
helpers require a bound action host before namespace resolution and preserve
coordinate limits, inventory names and generated identities.

Remove optional recording arguments from CLI warp deletion and inventory rename
and deletion. These helpers require a bound action host before resolving
references. Preserve name validation order and release stored cards without
changing their canvas positions or timestamps.

Remove the optional recording argument from CLI inventory put and take. The
helper requires a bound action host before resolving references. Preserve slot
displacement, glue cleanup, coordinate limits and shared card timestamps.

Remove the optional recording argument from CLI inventory repair. The helper
requires a bound action host and records no-op repairs as durable roots. Preserve
workspace-wide repair, exact timestamps and rollback when image publication fails.

Remove the optional recording argument from CLI taskspace pruning. The helper
requires a bound action host and records already-absent targets as durable
no-ops. Preserve full taskspace IDs, linked-card cleanup and local attachments.

Remove the optional recording argument from CLI taskspace reattachment. The
helper requires a bound action host. Preserve the selected identity, placement
and creation clock. Local attachment updates remain in the same transaction
before history publication and stay outside shared replay.

Remove the optional recording argument from workspace namespace seeding. The
helper requires a bound action host. Normal initialization and temporary-memory
startup enroll before recording the atomic creation and default-selection group.

Remove optional recording arguments from CLI namespace creation and default
selection. Both operations require a bound action host before writes or reference
resolution. Preserve name validation, generated structure and recorded targets.

Remove the optional recording argument from CLI namespace deletion. The helper
requires a bound action host before reference resolution or local callbacks.
Preserve cascades, replacement defaults, local attachments and image retention.
Image cleanup still follows the committed deletion and history publication.

Remove optional recording arguments from CLI layer creation, rename and deletion
and partition creation and deletion. These operations require a bound action host.
Preserve card reassignment and name-conflict messages. Capture failures retain
their original errors instead of becoming duplicate-name errors.

Remove optional recording arguments from CLI card layer and partition assignment.
Both operations require a bound action host. Preserve batch ownership, stacking,
storage and timestamps. Capture validation errors retain their identity instead
of becoming CLI namespace refusals.

Remove optional recording arguments from CLI card position and text changes.
Both helpers require a bound action host. Preserve concrete move coordinates,
recorded edit clocks, inventory refits and atomic upload completion. Capture
errors retain their identity instead of becoming CLI service refusals.

Remove the optional recording argument from CLI card creation. The helper
requires a bound action host before reference reads or local completion. Preserve
resolved targets, generated identities and clocks, replay, and atomic image
upload completion. Raw databases and unenrolled workspaces refuse creation.

Remove the optional recording argument from CLI batch card creation. The helper
requires a bound action host before reference reads. Preserve resolved targets,
batch layout, inventory naming, generated IDs in input order, one shared clock
and atomic image upload completion. Raw databases and unenrolled workspaces
refuse batch creation.

Remove the optional recording argument from CLI card deletion. The helper
requires a bound action host before reference reads or local callbacks. Preserve
ordered targets, scope and glue cleanup, service refusals, retained local evidence
and image cleanup after commit. Capture and local callback errors retain their
identity after adapter normalization. Raw databases and unenrolled workspaces
refuse deletion.

Remove the optional recording argument from CLI card namespace moves. The helper
requires a bound action host before reference reads. Preserve exact structure
names, versioned allocation bindings, storage and taskspace behavior, replay and
CLI refusals. Capture errors retain their identity after adapter normalization
instead of becoming source-namespace errors. Raw databases and unenrolled
workspaces refuse namespace moves.

Remove optional recording arguments from CLI glue and unglue. Both helpers
require a bound action host before reference reads. Preserve additive expansion,
member order, concrete list alignment, orphan cleanup and durable no-op unglue.
Capture errors retain their identity after adapter normalization instead of
becoming CLI namespace or stored-card refusals. Raw databases and unenrolled
workspaces refuse glue and unglue.

Consolidate shared resource preparation in `prepareHostedServiceAction`. Remove
`prepareServiceAction`, `ServiceActionRecording` and the unbound execution
fallback. Resolve the host when the prepared operation executes. Preserve owned
inputs and local callbacks, contract selection, domain conflict errors and
capture-error identity. Portable integrations use `@kozane/core/actions` with
trusted capture.

Consolidate shared CLI execution in `runHostedCliAction` and remove `runCliAction`
and its unbound fallback. Require the original prepared runtime and resolve its
host at execution time. Remove recording arguments from preparation for contracts
4, 5, 6 and 8. Contract 6 takes local completion as its second argument. Preserve
owned completion, image upload handoff and capture-error identity.

Remove the legacy application JSON replacement helper and `CliActionRecording`.
Remove the final recording argument from version 3 CLI preparation. Contracts 3
and 6 take trusted local completion as their second argument. All application
JSON imports use the managed boundary and preserve destination-local rows.
Conversion-only fixture setup refuses managed file connections and enrolled
databases. Portable integrations use the public core action API with trusted capture.
