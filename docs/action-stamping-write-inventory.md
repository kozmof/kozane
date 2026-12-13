# Action stamping write inventory

Production stamping remains disabled by default. This inventory records write
paths and contract gaps for action stamping and restoration. Keep capture guards disabled until the
adapter prototype and restoration checks pass. Track progress in the
[task list](action-stamping-tasks.md).

Schema 40 adds [durable action history storage](action-history-storage.md). Its
five bookkeeping tables are excluded from application capture, shared and local
projections and JSON row replacement. Publication and immutability are enforced
in SQL. Ordinary action groups still produce no persistent history.

## Contract declarations

The [contract inventory](action-contract-inventory.md) lists every kind through
version 8, its complete envelope, eligibility and replay or recovery handler.
It also defines local config recovery intent and the taskspace observation
boundary. Its coverage test checks every version against the real service
registries. Production integration remains tracked in phases 2–5.

`packages/core/src/actions/contracts.ts` declares version 1 invocation types for
all client writes and the existing namespace and scope administration operations.
Each envelope includes `args` for route and target values and `body` when the
operation accepts input. Transport options such as `keepalive` are not invocation
arguments. `scopes.create` retains the client's namespace argument even though
the underlying core service creates a workspace-wide scope.

The client classification is checked against these declarations during its build.
A client method declared as a write must have a core action kind. The focused
contract test checks this correspondence at runtime too.

`actions/invocation.ts` checks each envelope's complete routing arguments and body
presence before dispatch. It copies JSON-compatible input without applying domain
normalization. Service validation still owns content limits and resolved values.

`actions/registry.ts` requires replay handlers for syncable declarations and explicit
recovery handlers for local-only declarations. Registry selection checks the recorded
contract version against supported schema versions and returns
`action-contract-required` without entering a handler on incompatibility. Registry
descriptors and schema support are copied so callers cannot replace them afterward.
Intent replay requires a replay binding provider and cannot invoke file recovery.

Each execution boundary also retains the registry version and callable schema,
eligibility, recording and replay methods before root input preparation. Root and
child dispatch use those retained methods with the original registry receiver.
The checked schema result supplies compatibility errors. Malformed fields or
getter failures reject before writes or provider ownership. Tests cover method
replacement during input copying, entry hooks and parent execution in recording
and replay.

Registry definitions are copied once before their eligibility, preparation function
and selected handler are validated. Validation and dispatch use that same frozen
copy. A dynamic descriptor cannot supply one function for validation and another
for execution. Required fields omitted from the copy are refused at registration.

The [execution scope](action-execution-scopes.md) now provides an opt-in root
transaction, sequential child dispatch, handler ownership and a failure latch.
Core `InTx` services share that latch, including failures before SQL.

The [composition API](action-composition.md) now defines `system.compose` with
registered read helpers, a sequential dispatcher and serialized direct child
envelopes. Replay interprets the frozen list without rerunning the callback.

`actions/service-registry.ts` now installs every declared syncable database kind
through its real `InTx` service, together with `system.compose`. The factory
requires complete host recovery registrations for local-only kinds and refuses
attempts to replace database handlers. Version 1 currently supports schemas 19–46.
Tests record and replay each database kind, check namespace ownership and apply
the executing host's limits. See the
[service registry](action-execution-scopes.md#dispatch-real-service-actions).

Registry recording and replay now require a matching live execution handle and
binding provider. Guarded ORM builders refuse implicit IDs and timestamps,
primary-key assignments, conflict clauses and insert-select. Runtime update
generators are also refused. Violations fail the root even when caught. These
checks are opt-in and leave ordinary transactions unchanged. Persistent SQL
guards and raw SQL allocation coverage remain pending.

The service registry also installs `system.repair` for explicit workspace-wide
inventory repair. Its envelope is `{args: {}, body: {target: "inventories"}}`.
It reuses the action transaction, preserves timestamps and allocates no IDs or
clocks. Replay may resolve a different repair set or no changes. Requested repair
remains separate from exact restoration. See
[repair requests](action-execution-scopes.md#request-an-inventory-repair).

The internal `runCapturedInventoryRepair` host runner now connects standalone
repair to required trusted capture hooks and atomic effect-set image retention.
It shares import's guarded publication boundary, preserves exact local evidence
and rolls back rows, history and ownership after image, SQL, publication or commit
failures. No-op requests retain their execution with an empty manifest. Native
process tests cover six crash boundaries, exact signed 64-bit timestamps, cleanup
contention and restart without duplicate captured execution. Production CLI
capture routing remains pending. The canonical
`createActionHistoryImageCapture` factory now supplies public SQL capture hooks
to this runner and to the shared image host. It selects required invocation and
effect images from an owned catalog and retains them with canonical history.
See [canonical image capture](action-history-storage.md#retain-images-with-canonical-capture) and
[captured standalone repair](action-execution-scopes.md#run-standalone-inventory-repair-through-capture).

Production capture routing and local config journal integration remain pending.
Config intent and taskspace observation boundaries are defined in the
[contract inventory](action-contract-inventory.md#host-boundaries-outside-shared-replay).
Canonical capture persists contract versions for opted-in groups. Default group
publication remains pending. Do not submit work based only on a declaration's
sync classification.

The public `@kozane/core/actions` entry exposes opt-in versioned service execution
through version 8, bindings, composition, recording and replay sessions. Host
integration can use the package export map while persistent capture remains a trusted host concern.
Portable capture tests and packed consumer checks exercise imports, explicit
repair, version 4 batch creation, replay and publication rollback through this
entry. Production routing and activation remain pending.

An internal shared import executor now replaces complete shared row maps inside
an owning action transaction. It binds missing card timestamps, retains original
envelopes, preserves local metadata and keeps repair explicit. Capture tests cover
recording, reordered replay, batching and rollback on native and Node WASM.
The opt-in version 3 service registry now installs `system.import` with
`{args: {}, body: {tables}}` and supports it as a composition child on schemas
20–46. Versions 1 and 2 keep their earlier declarations. Live CLI import now uses
the [host replacement boundary](action-composition.md#cli-json-import). See
[shared imports](action-execution-scopes.md#import-shared-rows-inside-an-action).

`prepareSharedImportInput` now exposes owned shared-envelope preparation through
the public core API. The CLI preparation bridge validates current and legacy
dumps, projects shared columns and retains local rows separately. Omitted card
timestamps remain unresolved for action bindings. The live CLI uses that shared
envelope and replaces its local rows in host completion before publication.

The internal `stageDbJsonSharedActionImport` bridge now connects prepared dumps to
verified image staging. It reports shared counts separately from ignored local
counts and returns no transported local payloads. Its explicit shared-only policy
preserves existing local metadata and destination authority. Native tests execute
the prepared action through capture and verify all 17 protected tables through
success and rollback without decoding historical local values.

Catalogs are now optional for staging. The host can discover current local image
identities while holding the image writer lock through complete reservation
commit. Existing reservations retain their original hashes across failures and
reopen. Native checks cover safe descriptor reads, archives, cleanup contention,
failed commits and execution with discovered metadata. See
[local image discovery](action-asset-manifests.md#discover-local-image-identities).

The companion `runStagedDbJsonSharedActionImport` runner now connects the staged
result to public version 3 execution and required trusted capture hooks. It binds
the workspace directory, verifies incoming bytes before capture entry and requires
one awaited image handoff for the declared effect set. Missing or caught
publication failures abort the root, pending SQL settles before rollback and
final checks preserve exact owner and upload evidence. An explicit inventory
repair option records import and repair as ordered composition children in the
same transaction. Failed repair preserves the original rows, history and retained
staging owner. Live CLI routing remains pending. See
[staged import execution](action-execution-scopes.md#run-staged-json-imports-through-capture).

Prepared CLI plans now expose incoming managed image names as `requiredImages`.
The public `sharedImportAssetNames` helper derives them from a validated shared
envelope. Capture adds replaced and intermediate row references separately.
Version 3 prototype tests verify retained image ownership, staging handoff,
failed publication and commit rollback, and byte verification during restoration.

The internal Node `stageSharedImportImages` helper now commits durable incoming
image protection before byte reads. It binds the owner to the root action ID and
owned shared input, verifies existing files under the image writer lock and keeps
failed staging retryable across database reopen. Cleanup honors the reservation
until explicit release. The companion `publishSharedImportImagesInTx` helper
retains the full captured manifest before releasing staging in the caller's
transaction. Real version 3 import tests verify replaced-image retention, final
byte checks, cleanup, restoration and handoff rollback. Live CLI routing and
production action publication remain pending.
See [import image staging](action-asset-manifests.md#stage-existing-import-images).

Taskspace lifecycle and file methods are declared local-only while their current
handlers still combine filesystem work and shared rows. Before activation, split
lifecycle handlers into syncable shared changes and separate local operations.
Local-only handlers must then be prevented from changing shared rows.

Those declarations remain unchanged in contract version 1. The opt-in version 2
registry now routes taskspace lifecycle intents through shared database services
on schemas 20–46. Creation and label changes reject local path and observation fields.
The five file methods still require explicit host recovery registrations. Node
application lifecycle callers retain their existing filesystem workflows until
their routing is migrated. See the
[version 2 boundary](action-execution-scopes.md#replay-shared-taskspace-actions-with-version-2).

## Service and record writes

All paths below are relative to `packages/core/src`. Record methods exported from
`database.records` can also be called without services. Their mutation boundaries
must be covered before mandatory guards are enabled. Application modules in
`packages/kozane/src/db/api` and `packages/kozane/src/services` forward to core.

| Family | Service entry points | Record writes and indirect effects | Boundary work |
| --- | --- | --- | --- |
| Cards | `services/cards.ts` create, update, positions, remove, removeOne, move, layer, partition, stacking, squash | `api/card/{create,update,case-update,stacking,placement}.ts` and `api/composite/{cards,move,squash}.ts`. Includes glue cleanup, scope membership, inventory refits and split card creation | All listed service writes expose `InTx` variants. HTTP creation, update, deletion, position, layer, partition, stacking, namespace move and squash adapters now use prepared version 3 roots with owned original inputs. Creation binds its ID and clock. Text updates bind a clock while field updates preserve historical timestamps. Both complete local upload pins before capture publication. Deletion owns host image callbacks and defers file cleanup until commit. Production capture and remaining low-level attribution remain pending |
| Glues | `services/glues.ts` create, remove | `api/glue.ts` creates glue IDs, replaces memberships and dissolves orphan groups | CLI workflows use version 3 children, and HTTP application adapters now use prepared version 3 roots with bound creation IDs and retained membership semantics. Production capture and remaining low-level attribution remain pending |
| Layers | `services/layers.ts` create, rename, remove, reorder | `api/layer.ts`, `api/composite/reassign.ts`. Remove moves cards to the default layer | All listed service writes expose `InTx` variants. CLI workflows use version 3 children, and HTTP application services now use prepared version 3 roots. Removal retains atomic card reassignment. Production capture and remaining low-level attribution remain pending |
| Partitions | `services/partitions.ts` create, rename, remove | `api/partition.ts`, `api/composite/reassign.ts`. Service removal moves cards to the default partition. The separate low-level cascading delete can delete cards | All listed service writes expose `InTx` variants. HTTP application adapters now use prepared version 3 roots with bound creation IDs and atomic card reassignment. Production capture and remaining low-level attribution remain pending |
| Scopes | `services/scopes.ts` create, rename, remove, addMembers, removeMembers, createArea, updateArea, removeArea, removeWorkspace | `api/{scope,scope-rel,scope-area}.ts`. Board removal differs from workspace deletion. Scope deletion can clear taskspace references and delete relations and areas | All listed service writes expose `InTx` variants. CLI workflows use version 3 children, and HTTP application adapters now use prepared version 3 roots for creation, rename, board removal, membership and area changes. Bound creation IDs, global names, board-local cleanup and configured area limits remain intact. Production capture and remaining low-level attribution remain pending |
| Warps | `services/warps.ts` create, update, remove | `api/warp.ts` | CLI workflows use version 3 children, and HTTP application adapters now use prepared version 3 roots with bound creation IDs and configured position validation. Production capture and remaining low-level attribution remain pending |
| Inventories | `services/inventories.ts` create, update, remove, stow, take, repair | `api/inventory/{rows,stow,slots,repair}.ts`. Moves other cards' slots, refits widths and clears placement on removal | CLI workflows use version 3 children, and HTTP application adapters now use prepared roots for creation, updates, removal, stowing and taking. The separate CLI repair paths use `system.repair` roots. Production capture and remaining low-level attribution remain pending |
| Namespaces | `services/namespaces.ts` create, rename, remove, setDefault; administration also calls records | `api/namespace.ts` add, create, rename, setDefault, delete. Creation adds default partition and layer. Deletion cascades and dissolves surviving orphan glue groups | All listed service writes expose `InTx` variants. CLI workflows use version 3 children, and HTTP creation now uses a prepared version 3 root with bound namespace, default partition and default layer IDs. Outer rename, removal and default-selection methods also use prepared version 3 roots without clock or entity bindings. Production capture and remaining low-level attribution remain pending |
| Taskspaces | `services/taskspaces.ts` create, rename, remove, prune and reattach for shared database operations; Node filesystem handlers described below | `api/taskspace.ts` add, update, delete. Workspace pruning deletes by full ID and permits absent records. Reattachment inserts a discovered ID with explicit placement and one bound creation clock. Shared identity and timestamps live in `taskspace`; paths and observations live in `taskspace_local`. Deletion clears `card.taskspace_id` and retains local metadata | Database-only outer creation, rename and removal use prepared version 3 roots with owned input and hooks. Board lifecycle services validate namespace visibility and use bound IDs and clocks. Workspace pruning uses the selected ID without namespace lookup. Reattachment permits null placement and keeps host attachment work separate. Host creation, file mutations, managed directories and layout moves use journals. Production capture routing and remaining shared/local workflow separation remain pending |

`services/snapshot.ts`, tags, map and warp-directory expose reads. Derived tag
indexes are rebuilt and are not stamped application tables.

## CLI, HTTP and filesystem paths

| Entry | Current behavior | Required action boundary |
| --- | --- | --- |
| HTTP routes in `packages/kozane/src/routes` | Dispatch to resource services or Node taskspace handlers | Capture route IDs before validation. Attribute the full service invocation |
| CLI card, glue, layer, inventory, scope and warp commands | `layer move` uses a registered composition reader and one version 3 reorder child. Scope delete and membership changes, warp deletion, inventory rename, deletion, put and take, and card layer, partition, position and text changes use registered readers and version 3 children with full resolved IDs. Inventory transfers preserve placement results and glue cleanup. Card assignment preserves stacking and ownership checks. Position changes record concrete coordinates. Text edits bind clocks and retain inventory refits. CLI refusals and output remain intact. Other callers still use `composeWrite` and some call low-level helpers | Add production capture routing and migrate remaining callbacks to dispatcher calls or named handlers |
| CLI warp and inventory creation | A registered reader resolves the namespace before version 3 creation. Generated entity ID bindings support replay after baseline restoration. Default CLI allocations use UUIDv7 from the same pinned package version as core to retain warp numbering and inventory listing order. Name validation, position clamping and output remain intact | Add production capture routing while retaining entity ID bindings |
| CLI card glue and unglue | Registered readers resolve full card IDs, preserve additive expansion order, and read list metrics after the glue child. Version 3 children record group identity and optional concrete alignment positions. Orphan cleanup, the 2,000-card limit, exact timestamps, namespace refusals and output remain intact | Add production capture routing while retaining membership, identity and position bindings |
| CLI layer add, rename and delete, and partition add and delete | A registered reader resolves namespaces and targets before version 3 children. Creation binds generated IDs. Replay uses full target IDs. Name validation, duplicate-name wording, default deletion refusals, card reassignment and output remain intact | Add production capture routing while retaining identity bindings and current-default removal rules |
| CLI card namespace moves | A registered reader resolves card and namespace references before a version 8 child. Remapping retains exact names, storage release, glue cleanup, taskspace ownership and stacking. Partition and layer bindings include the destination and exact name, including single-name allocations. Replay can skip newly matching names. Earlier contracts keep their original paths | Add production capture routing and retain refusal of unrecorded names or destinations |
| CLI namespace commands | Creation records a version 3 child with bound namespace, default partition and default layer IDs. Default selection and deletion use a registered reader and children with full namespace IDs. Validation, duplicate namespace names and output remain intact. Deletion retains cascades, surviving glue, global scopes, local attachments and current-default replacement. Owned host callbacks capture image references and queue cleanup before publication. Cleanup runs after commit while shared replay leaves local image work unchanged | Add production capture and managed-image history routing |
| CLI scope creation | A version 3 child records the trimmed name and generated scope ID. Creation stays workspace-wide and requires no namespace. Blank names, limits, case-sensitive uniqueness, exact duplicate-name wording and output remain intact. Capture-hook failures retain their own errors | Add production capture routing while retaining identity bindings and capture-hook errors |
| CLI single-card creation and text-edit upload completion | A registered reader resolves creation references before a version 3 child. Full target IDs, the generated card ID and one creation clock support replay. Content normalization, bounds, stacking, scope membership and output remain intact. Creation and text edits complete local image uploads in the same transaction through an owned host callback before capture publication. Shared replay leaves local bookkeeping unchanged | Add production capture and managed-image history routing |
| CLI card squash | The shared creation reader resolves full targets before one version 4 `cards.createBatch` child. Parsed fragments and coordinates are recorded. Inventory and card IDs and one timestamp across insert chunks support replay. Splitting, namespace inventory numbering, layout, scope membership, validation and output remain intact. Earlier contracts reject the new kind | Add production capture routing while retaining batch identity and clock bindings |
| CLI card deletion | A registered reader resolves full namespace and card IDs before one version 3 `cards.remove` child. Caller order, glue cleanup, scope cascades, retained card timestamps, service refusals and output remain intact. Owned host callbacks capture image references and queue cleanup before publication. Cleanup runs after commit and honors live references, upload pins and retained manifests. Shared replay leaves local images and requests unchanged | Add production capture and managed-image history routing |
| CLI inventory repair and post-import repair | Both calls use one version 3 `system.repair` root with the explicit workspace-wide inventory target. Repair preserves timestamps, local evidence, results and no-op output without entity, child or clock bindings. Post-import repair retains its separate transaction after the import commits. A failed repair leaves the imported rows and backup intact | Add production capture and managed-image retention routing |
| CLI taskspace scan and cleanup in `cli/commands/taskspace.ts` | Cleanup records one version 5 `taskspaces.prune` root per missing full ID. It retains local evidence and files, clears card links and preserves per-record partial progress. Reattachment records one version 6 root per discovered identity with selected placement and one creation clock. Its owned local callback updates attachment metadata before capture publication. Marker rewrites remain after commit. Scan updates local observations | Add production capture routing for pruning and reattachment. Keep local observations and file recovery separate |
| CLI `taskspace attach` and `lib/server/taskspace-service/claim-existing.ts` | Attach a user-chosen directory to an existing namespaced shared identity. Journal intent before disk work and recheck the namespace, exact attachment, observation and marker after confirmation triggers. Atomically confirm the attachment and retain shared rows and interrupted evidence on failure. Existing claim recovery confirms matching completed work without creating files | Route shared creation separately when production action capture is activated |
| `lib/server/taskspace-service/recover-claim.ts` | Match inspected claim identity and error during confirmation, then verify the final receipt, namespace and local attachment after triggers. Read only shared namespace and local path fields for eligibility so large historical timestamps do not block recovery | Keep claim recovery local when production action capture is activated |
| `lib/server/taskspace-service/claim.ts` and HTTP/CLI creation | Always prepare a shared creation root, including version 7 exact-name creation when options are omitted. Own inputs and verify shared identity and pending intent before disk work. Use guarded version 3 removal for compensation and require shared absence before publishing local failure evidence. Preserve later edits, linked cards, attachments and changed intent. Recheck the final receipt, attachment, observation and marker before success | Add production capture routing for prepared creation and compensation roots. Keep attachment confirmation local |
| `lib/server/taskspace-service/journal-operation.ts` | Own intent fields before preparation and verify pending identity, creation time and absent error before disk work and publication. Check final confirmation and error records after triggers, roll back changed publication and preserve separately committed errors. Files, managed directories, layout moves and existing-taskspace attachments share this boundary | Install production action attribution for shared writes in host confirmation callbacks after activation |
| HTTP layer endpoints and `services/layers.ts` | Prepare one version 3 `layers.create`, `layers.rename`, `layers.remove` or `layers.reorder` root with owned route IDs, original input, context, bindings and capture hooks. Creation binds the layer ID. Existing replies, duplicate-name errors, default-layer protection, atomic card reassignment and complete-order validation remain intact. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP partition endpoints and `services/partitions.ts` | Prepare one version 3 creation, rename or removal root through the same owned service boundary as layers. Creation binds the ID. Existing replies, name validation, duplicate errors, namespace checks and default protection remain intact. Removal changes only affected card partition IDs and keeps current-default replay semantics. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP warp endpoints and `services/warps.ts` | Prepare one version 3 creation, position update or removal root through the shared service boundary. Creation binds the ID. Validation, configured canvas limits, whole-pixel rounding, complete row replies, namespace checks and marker ordering remain intact. Replay uses original coordinates and the destination service context. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP inventory endpoints and `services/inventories.ts` | Prepare one version 3 creation, update, removal, stow or take root through the shared service boundary. Creation binds the ID. Original nested inputs, names, configured position handling, slot plans, displacement, glue cleanup, retained timestamps, card release and replies remain intact. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP glue endpoints and `services/glues.ts` | Prepare one version 3 creation or removal root through the shared service boundary. Creation binds the group ID. Original card arrays, explicit replacement, surviving groups, orphan cleanup, stored-card checks, retained card fields and cleared-card replies remain intact. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP scope endpoints and `services/scopes.ts` | Prepare one version 3 creation, rename, board removal, membership or area root through the shared service boundary. Creation works without namespaces and binds the scope ID. Area creation binds its ID. Global names, other scope references, original card arrays and rectangles, ownership checks, configured limits, exact retained timestamps and replies remain intact. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| Namespace administration and `services/namespaces.ts` | Prepare version 3 rename, removal and default-selection roots with owned full IDs, original input, context and hooks. Retain duplicate names, repeated selections, cascades, default replacement, final deletion, exact timestamps and local authorities without entity or clock bindings | Add production capture routing, durable history and managed-image history integration |
| HTTP namespace creation and `services/namespaces.ts` | Prepare one version 3 creation root with empty routing arguments and owned original input, context, bindings and hooks. Bind namespace, default partition and default layer IDs atomically. Name validation, duplicate names, default selection, initial structure, exact retained rows and complete replies remain intact. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP card position, layer, partition and stacking endpoints and `services/cards.ts` | Prepare version 3 roots with original position rows and card arrays, full namespace IDs, owned context and hooks. Retain configured position limits, per-layer and destination stacking, target checks, storage, exact historical timestamps, other card fields and replies. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP card namespace move endpoint and `services/cards.ts` | Prepare one version 8 root with full source and destination IDs and owned card arrays, context and hooks. Bind missing partition and layer IDs by destination and exact name, allowing replay to skip newly matching rows. Preserve current stacking, storage release, glue cleanup, taskspace ownership, scope memberships, timestamps and replies. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP card squash endpoint and `services/cards.ts` | Prepare one version 3 root with owned namespace, original body, context and hooks. Bind inventory and piece IDs and one nonzero creation clock. Retain inherited fields and scopes, stored-piece order, layout, inventory numbering, stacking, glue cleanup, source deletion, exact retained rows and complete replies. Ordinary requests use in-memory groups | Add production capture routing and durable history |
| HTTP card creation and `services/cards.ts` | Prepare one version 3 root with owned namespace, original body, context, bindings and hooks. Bind the card ID and creation clock, preserve scopes, stacking, storage and complete replies, and run owned upload completion before capture publication. Failed roots restore pins, shared rows and history together. Shared replay leaves destination upload bookkeeping untouched. Ordinary requests use in-memory groups | Add production capture routing, durable history and managed-image history integration |
| HTTP card deletion endpoints and `services/cards.ts` | Prepare version 3 single-card and batch roots with owned routing, input and local callbacks. Capture references under the writer lock and queue cleanup before publication. File removal follows commit. Shared replay leaves host cleanup untouched | Add production capture routing, durable history and managed-image history integration |
| HTTP card updates and `services/cards.ts` | Prepare one version 3 root with owned namespace and card IDs, original body, context, bindings and hooks. Bind text clocks, preserve historical timestamps for unchanged text and field edits, and retain restacking, refits and complete replies. Complete uploads atomically before capture publication while shared replay leaves destination pins untouched. Ordinary requests use in-memory groups | Add production capture routing, durable history and managed-image history integration |
| CLI taskspace creation | Record one version 7 exact-name creation root with the full namespace and selected scope or null. Bind identity and clock, verify pending claim intent before disk work, retain exact labels and use guarded compensation. Shared replay leaves host metadata untouched | Add production capture and durable history |
| HTTP taskspace creation and failed-claim compensation | Prepare a version 3 creation root with full namespace, original name, selected scope and bound identity and clock. Commit verified pending intent before disk work. Compensate with a guarded removal root while retaining concurrent work and partial files. Shared replay leaves host metadata untouched | Add production capture and durable history |
| Reviewed managed directory move recovery | Use a version 3 rename root with full IDs, the reviewed name and one bound clock. Publish the target path and verified local confirmation before capture publication. Preserve moved bytes and pending evidence on failure, and leave confirmed retries read-only | Add production capture and durable history. Layout recovery remains local-only |
| Managed HTTP taskspace rename confirmation | Commit pending intent before the directory move, then prepare one version 3 rename root with the original name and full IDs. Bind one label clock, publish the local path and reply and verify confirmation, shared fields, exact attachment and disk outcome before capture publication. Shared replay leaves paths and journals untouched | Add production capture and durable history |
| Reviewed managed directory removal recovery | Use one version 3 shared removal root with reviewed preflight and locked receipt and disk checks. Confirm and verify local evidence before capture publication, retain pending evidence on failure and return already-confirmed retries without new history | Add production capture and durable history. Layout recovery remains local-only |
| Managed HTTP taskspace deletion confirmation | Commit pending intent before disk deletion, then prepare one version 3 removal root. Verify the original snapshot and disk absence before the shared handler, confirm and recheck local evidence before capture publication and retain pending evidence after failed confirmation | Add production capture and migrate remaining recovery writes and other directory workflows |
| Compatibility HTTP taskspace rename with kept directories or unchanged text | Prepare one version 3 rename root with the original name and full IDs. Recheck the selected shared fields and local attachment, bind one clock, preserve unchanged-label timestamps and assemble the existing reply before publication. Shared replay leaves destination attachments untouched | Add production capture and managed directory move attribution |
| HTTP taskspace deletion with kept or missing directories | Prepare one version 3 shared removal root with full IDs. Recheck the selected shared fields and local path under the writer lock, verify shared absence and cleared card links, retain exact attachments and leave destination-local state outside replay | Add production capture and managed directory deletion attribution |
| Database-only taskspace services in `services/taskspaces.ts` | Prepare version 3 creation, rename and removal roots with owned routing, input, context and hooks. Bind creation IDs and clocks, retain unchanged-label timestamps, clear card links on removal and leave local attachments outside shared replay | Add production capture routing and durable history while keeping host directory workflows separate |
| `lib/server/taskspace-service/label.ts` and the `/label` route | Prepare one version 3 `taskspaces.rename` root with owned database routing, original input, capture hooks and reply reader before the taskspace queue. Bind the shared label clock and assemble the existing attachment reply before publication in the same transaction. Shared replay leaves local attachments unchanged. Ordinary requests use in-memory groups | Add production capture routing and durable history while retaining the atomic reply and file-operation queue |
| `lib/server/taskspace-service/{create,claim,recover-claim,recover-directory,mutate,directory-operation}.ts` | Create commits shared identity and pending local intent before claiming its directory. Managed deletion and legacy combined rename journal marker and directory identity before disk work, then commit shared changes, attachment updates and confirmation together. Startup and doctor inspect pending work. Recovery confirms verified claims or completed directory mutations without repeating disk work. Directory recovery can update shared labels or delete shared taskspaces and clear card links | Install production action attribution, including shared writes during directory recovery |
| `lib/server/taskspace-service/{directory-operation,directory-state,recover-directory}.ts` | Live confirmation and recovery share final namespace, expected shared record and attachment checks after triggers. Require cleared identity and card links after removal, recheck disk evidence before commit and preserve retained local observations by SQL storage class and value. Live operations own requests, snapshot values, callbacks and allowed batch IDs. Failed publication retains pending tracking and completed disk work | Route shared recovery and host confirmation changes through production action attribution after activation |
| CLI layout repair and `taskspace abandon` | Layout repair journals source, intermediate and destination paths, confirms local attachment updates atomically and leaves interrupted work pending. Explicit abandonment binds the decision to inspected evidence, refuses changes while queued and verifies the final reason, timestamp and retained intent and error after triggers without changing files or shared rows | Journal other CLI filesystem writers and protect assets needed by history |
| `lib/server/taskspace-service/{base-dir,file,files,file-operation,file-outcome,recover-file}.ts` and `taskspace-files.ts` | File create/save, directory create, entry rename/remove commit owned local intent before disk work and confirm afterward. Live confirmation and explicit recovery share current attachment, visibility and bounded disk outcome checks after triggers without repeating callbacks. Routing and eligibility reads omit unrelated timestamps. Changed outcomes retain pending evidence, newer files and separately committed attachments | Install host recovery registrations at the action boundary and protect assets needed by history |
| `cli/lib/db-json/import.ts` | Prepares one version 3 `system.import` root before opening the destination. Shared replacement binds zero card timestamps. Host completion replaces portable local rows before publication in the same transaction. Counts, permissions, backups, separate repair and destination authorities remain intact. Shared replay leaves local rows unchanged | Add production capture, managed-image history and durable outcomes. Keep exact restoration and staged shared-only imports separate |
| `cli/commands/init.ts` and temporary-memory startup in `cli/commands/open.ts` | Migrate before a version 3 seed composition. A registered reader admits an empty namespace table. Ordered creation and default-selection children bind the namespace, default partition, default layer and child IDs without clocks. Shared replay leaves local metadata unchanged. Memory setup and failure cleanup preserve the persistent database | Add production capture and restartable initialization before baseline activation |
| `cli/commands/config.ts`, workspace config and config-editor handlers | Write config files | Local-only records and file recovery where needed |
| `lib/server/{image-assets,image-upload,image-upload-recovery}.ts`, image commands, upload route and card adapters | Reserve local upload names and byte metadata before disk publication. Verify installation and retain unfinished pins. Card create/update commit reference and pin completion together. Explicit recovery and abandonment change only local tracking under the same writer lock. Cleanup checks upload pins, registered manifest owners and references, including abandoned temporary files | Attach production action manifests and register history and transfer owners under their retention policies |
| `db/api/asset-manifest.ts` and `lib/server/image-manifest-retention.ts` | Reserve immutable manifests for local owners before byte verification. Verify live or archived bytes under the writer lock. Keep pending and retained owners pinned until explicit release, and preserve name identity after release | Wire production baseline, effect-set, transfer and recovery workflows to owner registration and release |
| `packages/core/src/migrations/apply.ts` and Node migration hooks | Driver-owned batch applies SQL and migration history | Trusted migrate mode and durable transition gate before capture activation |
| Database JSON export, DB backup/restore and standalone restoration harness | Export/read snapshots or replace database files | Keep exact recovery distinct from import, preserve local metadata and verify complete recovery bookkeeping |
| `lib/server/local-recovery-payload.ts` | Validate registered local snapshots, save canonical bytes under immutable hash-based filenames and inspect temporary or published evidence without retrying it. Read published bytes within an explicit host limit, validate SQL values in isolation and recheck file and catalog identity before returning. Preserve catalog intent and disk evidence after failures | Retain selected shared history, publish only complete bundles and integrate one-time installation and activation |
| `lib/server/shared-recovery-payload.ts` and `recovery-payload-files.ts` | Save registered shared row history with the local payload's synced exclusive file protocol in a separate directory. Inspect interrupted evidence, read only published bytes within a host limit and recheck both original catalog bindings and file identity after isolated validation | Retain complete action, execution and asset records, publish complete bundles and enforce durable installation and activation |
| `lib/server/recovery-asset-payload.ts` | Save canonical registered asset manifests through synced exclusive publication. Reopen bounded bytes, validate both saved sources and recompute manifest coverage. Optionally require saved execution and original contents with independent host limits. Check current inputs per set and first-recorded inputs against the combined manifest. Recheck all original catalog expectations and files while preserving interruption evidence after filesystem or commit failures | Retain complete action and execution records and publish complete bundles |
| `lib/server/shared-recovery-execution-payload.ts` | Save canonical registered execution payloads through synced exclusive publication. Reopen bounded bytes and validate both saved sources and execution attribution. Recheck all three original catalog bindings, source bytes and execution file identity. Preserve temporary and published evidence after filesystem or commit failures | Retain complete execution history and publish complete bundles before installation |
| `lib/server/shared-recovery-action-payload.ts` | Save canonical registered originals through synced exclusive publication. Reopen bounded bytes and validate all three saved sources, original inputs and bindings. Recheck all four original catalog bindings, source bytes and action file identity while preserving temporary and published evidence after failures | Retain complete history and publish complete bundles before installation |
| `lib/server/shared-recovery-action-archive-payload.ts` | Save registered archives through synced exclusive publication. Reopen bounded bytes, validate all four saved sources and preserve complete first-record inventories and exact current originals. Recheck all five original catalog bindings, source files and archive file identity while preserving interrupted evidence after filesystem or commit failures | Retain executions and effects for additional roots, protect their images and publish complete bundles |
| `lib/server/recovery-bundle-installation.ts` | Validate complete published bundles before local staging and before shared staging. Require the matching local installation before complete shared loading, or explicitly stage shared-only data in a new empty destination under its independently trusted receiving identity. Acknowledge exact destination records without reopening source files or replaying later edits | Install required history, bookkeeping and images before activation |
| `lib/server/recovery-file-operations.ts` | Capture exact pending evidence from matching complete local staging, perform bounded read-only disk observations and reread the page before returning. Refuse changed journal evidence and leave all operations pending | Keep confirmation, filesystem work and activation in their separate explicit boundaries |
| `lib/server/recovery-image-installation.ts` and `recovery-image-files.ts` | Check explicit staging identities, reload complete source bundles and commit destination manifest protection before file creation. Publish exact image bytes exclusively, verify finals and archives and retain protection under the image writer lock. Preserve failed publication evidence and reusable finals | Retain required history and bookkeeping before activation |
| `lib/server/staged-recovery-bundle.ts` | Retain eight canonical payloads before their index under verified destination image protection. Reopen without source catalogs or files, validate exact SQL states and recheck staging, files and image protection before success. Preserve interrupted publication evidence | Install production history and bookkeeping before activation |
| `lib/server/recovery-bundle.ts` | Validate all eight saved contents and exact original bindings, commit pending image protection before byte reads, and publish canonical indexes through synced exclusive files. Reopen bounded indexes only with retained protection, fresh source and physical byte checks and stable index identity. Preserve candidates, earlier pins and interrupted evidence after failures | Enroll complete capture and implement durable installation and activation |
| `lib/server/run-archive-asset-payload.ts` | Save registered broader run manifests through synced exclusive publication. Reopen bounded bytes and all seven saved sources, validate exact source SQL states, independent run endpoints and per-record image coverage, recheck all eight original catalog bindings and source files, and preserve manifest file identity and interrupted evidence | Publish complete bundles and implement durable installation |
| `lib/server/shared-recovery-run-archive-payload.ts` | Save registered broader runs through synced exclusive publication. Reopen bounded bytes, validate all five saved sources and every run's independent SQL endpoints, recheck all six original catalog bindings and source files, and preserve run file identity and interrupted evidence after failures | Publish complete bundles and implement durable installation |
| `lib/server/shared-recovery-retained-payload.ts` | Save registered retained runs through synced exclusive publication. Reopen bounded bytes and validate all four saved sources and both endpoints of each run in isolated SQL databases. Recheck all five original catalog bindings, source files and retained file identity while preserving interrupted evidence after publication or commit failures | Cover additional roots and publish complete bundles before installation |
| `lib/server/retained-recovery-asset-payload.ts` | Save registered retained manifests through synced exclusive publication. Reopen bounded bytes, validate all six saved sources and independent per-record coverage, and recheck all seven exact original catalog bindings and source files. Preserve manifest file identity and interrupted evidence after filesystem or commit failures | Cover additional roots and publish complete bundles before installation |
| `lib/server/local-recovery-images.ts` | Read a registered saved payload, check host history manifest IDs against its selection and reserve combined image requirements under a stable recovery owner. Commit pending protection before verifying live or archived bytes under the image writer lock. Preserve earlier protection after failed verification or commit | Obtain manifests from complete retained history, preserve the selected records and publish only complete bundles |
| `lib/server/recovery-checkpoint-images.ts` | Load registered saved manifests or check host manifests against both source payloads. Optionally verify saved execution, original, retained-run and broader run coverage. Carry all eight original catalog bindings and files through the image writer lock for broader manifests. Commit pending protection before reading image bytes and recheck every required binding and file around reservation and verification. Preserve earlier owners after changed requirements or failed reads, verification or commits | Retain complete action and execution records, publish complete bundles and implement durable installation |
| `packages/core/src/actions/local-recovery*.ts` | Capture all local rows and the host-read baseline and effect-set selection in one read transaction. Bind canonical snapshot contents to checkpoint descriptors after the read boundary closes. Collect active image requirements and check every immutable local identity against selected history manifests. Verify descriptors and identities before isolated SQL allocation, compare exact tagged read-back and remove temporary validation rows before success | Enroll durable identities and coordinate required destination history, assets and activation |
| `packages/core/src/actions/recovery-checkpoint-capture.ts` | Read complete selected shared history and all portable local rows through one consistent snapshot. Require canonical managed schema and complete migration history, derive matching selections, verify exact live shared rows and hash both owned payloads after read completion | Integrate durable production capture and retain required records and image protection through complete bundle publication |
| `packages/core/src/actions/shared-recovery.ts` | Reconstruct selected shared effect sets against a complete baseline in memory using separately trusted IDs, order and expected counts. Check full before images, refuse local tables and validate exact final rows in a separate empty database. Roll back temporary rows and mutating trigger removal before success, including cleanup and outer commit failure handling | Install required history and bookkeeping beside staged shared rows before activation |
| `packages/core/src/actions/shared-recovery-checkpoint.ts` | Canonicalize shared row-history payloads and bind checkpoint identities, selected IDs, counts, the complete baseline and intermediate effects to content descriptors. Verify separately retained expectations before isolated SQL validation, without storing descriptors or history | Persist trusted descriptor bindings, retain complete action and execution records with assets, and publish complete bundles before installation |
| `packages/core/src/actions/shared-recovery-store.ts` | Persist an immutable shared descriptor and its original local snapshot descriptor under one checkpoint key. Check matching identity and selected IDs under the writer lock. Resolve trusted expectations and recheck both live bindings after hash and SQL validation without converting registration timestamps | Retain history files and required assets, publish complete bundles and enforce durable installation and activation |
| `packages/core/src/actions/shared-recovery-assets.ts` | Parse immutable shared-history manifest metadata, require exact selected IDs and check baseline and full effect image coverage. Preserve extra host requirements and refuse conflicting immutable image identities | Obtain trusted manifests from complete invocation and execution records and verify physical bytes through the host |
| `packages/core/src/actions/recovery-asset-checkpoint.ts` | Bind per-record history manifests and combined image requirements to both original checkpoint descriptors. Copy inputs before hashing, verify independently retained asset expectations and both source hashes, and require exact row and local coverage | Retain complete records and enforce complete bundle publication |
| `packages/core/src/actions/retained-recovery-asset-checkpoint.ts` | Bind per-run retained manifests and original-input requirements to the exact retained-history binding and current asset descriptor. Verify all six source contents, independent row and invocation coverage and the exact union with current local requirements and host extras. Own metadata before hashing and preserve historical descriptors as metadata | Cover additional roots and publish complete bundles |
| `packages/core/src/actions/retained-recovery-asset-store.ts` | Register immutable retained-manifest expectations after checking all six original source catalogs. Own inputs before catalog reads and recheck all seven original expectations after content verification. Preserve exact historical and orphaned metadata through shared replacement, local validation and version 26 JSON exports | Cover additional roots and publish complete bundles |
| `packages/core/src/actions/recovery-asset-store.ts` | Persist trusted asset expectations under immutable checkpoint keys. Require both original live source bindings before registration, recheck all three catalogs after content verification and retain historical or orphaned metadata without timestamp conversion | Enforce complete bundle publication and installation |
| `packages/core/src/actions/shared-recovery-executions.ts` | Prepare selected scope records with independently trusted roots and execution counts. Check frame bindings, no-op children, sequential trees and complete effect attribution. Bind canonical contents to the original shared descriptor and check invocation image requirements without dispatching handlers | Retain complete execution history and enforce complete bundle publication |
| `packages/core/src/actions/shared-recovery-execution-store.ts` | Register immutable execution expectations with their original local descriptor binding. Require both live source catalogs, resolve expectations before hashing and recheck all three catalogs before success. Preserve historical and orphaned metadata without timestamp conversion | Retain complete execution history and enforce complete bundle publication and installation |
| `packages/core/src/actions/shared-recovery-actions.ts` | Prepare original action records with trusted IDs, exact first-record sequence strings and provenance. Bind original inputs and allocations to the selected execution descriptor, require immutable root data and preserve changed or skipped child inputs separately. Check original invocation image requirements without running handlers | Persist complete retained history and enforce complete bundle publication |
| `packages/core/src/actions/shared-recovery-action-archive.ts` | Prepare original records for additional roots under a separately trusted root and action inventory. Require exact current originals and first-record parent and binding relations, verify the current source hashes and collect archived-input images while owning inputs before hashing | Retain additional executions and effects and connect complete image requirements before bundle publication |
| `packages/core/src/actions/shared-recovery-action-archive-store.ts` | Register immutable archive expectations with exact original local bindings after checking all four source catalogs. Own inputs before reads and recheck all five original expectations after hashing. Preserve historical and orphaned metadata through shared replacement, local validation and version 26 JSON exports | Retain additional executions and effects and protect complete image requirements |
| `packages/core/src/actions/shared-recovery-run-archive.ts` | Prepare origin, rebase and authoritative runs for broader archived roots under an independently trusted inventory. Verify all four source payloads, original identities and nested run hashes, preserve selected materialization, validate every SQL endpoint and collect per-run image requirements | Publish complete bundles and implement durable installation |
| `packages/core/src/actions/shared-recovery-run-archive-store.ts` | Register immutable run-archive expectations with exact original local bindings after checking all five source catalogs. Own inputs before reads and recheck all six original expectations after hashing. Preserve historical and orphaned metadata through shared replacement, local validation and version 26 JSON exports | Publish complete bundles and implement durable installation |
| `packages/core/src/actions/local-recovery-installation.ts` | Validate identity, local content, canonical destination schema and complete migration history. Install exact local rows and a singleton immutable destination record atomically. Keep authority outside snapshots, shared projections and JSON, preserve later edits on retry and refuse conflicting or populated destinations | Coordinate complete destination staging and activation |
| `packages/core/src/actions/recovery-file-operations.ts` | Read exact tagged pending rows and decimal-string counts under one snapshot after checking canonical schema, complete migration history and matching local authority. Preserve opaque intent, errors and unsafe timestamps | Keep observation separate from confirmation and activation |
| `packages/core/src/actions/shared-recovery-installation.ts` | Require matching local authority, complete migration history and empty shared tables. Validate and atomically stage exact shared rows with an immutable record. Preserve current local metadata, restore business triggers and acknowledge matching retries | Install required history, bookkeeping and images before activation |
| `packages/core/src/actions/shared-only-recovery-installation.ts` | Verify independent source and receiving identities, canonical schema and complete migration history. Atomically stage exact shared rows and immutable receiving authority in an empty destination without source local metadata. Preserve later receiving-device edits and refuse mode changes | Install required history, bookkeeping and images before activation |
| `packages/core/src/actions/recovery-bundle-index.ts` | Bind all eight original payload references and complete image requirements into one canonical index and content descriptor. Verify every source and independent coverage, own inputs before hashing and preserve historical metadata without authorizing publication | Publish complete bundles and implement durable installation |
| `packages/core/src/actions/run-archive-asset-store.ts` | Register immutable broader run-manifest expectations after checking all seven original source catalogs. Own inputs before reads and recheck all eight expectations after verification. Preserve historical and orphaned metadata through shared replacement, exact local validation and version 26 JSON exports | Publish complete bundles and implement durable installation |
| `packages/core/src/actions/run-archive-asset-checkpoint.ts` | Bind per-run and broader original-input manifests to the exact run archive binding and current asset descriptor. Verify all seven source contents, independent row and actual invocation coverage, never-executed inputs and the exact combined requirements including local images and host extras | Publish complete bundles and implement durable installation |
| `packages/core/src/actions/shared-recovery-retained-history.ts` | Prepare retained origin, superseded rebase and authoritative runs for selected roots with independent inventory and complete per-run contexts. Check original and selected source bindings, reconstruct deselected runs separately, validate before and after SQL projections in isolated databases and collect per-run row and invocation image requirements | Persist retained manifests, protect their images, cover additional roots and publish complete bundles |
| `packages/core/src/actions/shared-recovery-retained-store.ts` | Register immutable retained-history expectations with the exact original local descriptor and all nested source bindings. Require all four live source catalogs and recheck all five original expectations after content verification. Preserve exact historical and orphaned metadata through shared replacement, local validation and version 26 JSON exports | Retain manifests, cover additional roots and publish complete bundles |
| `packages/core/src/actions/shared-recovery-action-store.ts` | Register immutable original-action expectations with the exact original local descriptor. Require matching execution, shared and local catalogs before registration and recheck all four expectations after content verification. Preserve coherent historical and orphaned metadata without timestamp conversion | Enforce complete history retention and bundle publication |

The `cli/lib/db-json/import.ts` helper does not call inventory repair. The CLI
command in `cli/commands/db.ts` performs a separate post-import repair after the
import commits. Both calls now use in-memory action groups. Production integration
still needs persistent capture and image retention for each transaction. Keep
repair separate from exact restoration. Likewise, service partition removal
currently reassigns cards rather than deleting them. Test cascading deletes
through the low-level path separately.

## Allocations, clocks and conflict modes

| Location | Existing source | Replacement before stamping |
| --- | --- | --- |
| `schema.ts` | UUIDv7 `$defaultFn` for namespace, partition, layer, scope, scope_area, warp, inventory, taskspace, card and glue | Supply IDs explicitly through stable action binding paths |
| `schema.ts` | `new Date()` defaults for taskspace and card timestamps | Explicit bound clock readings before SQL execution |
| `api/card/create.ts` `newCardStamps` | One `new Date()` for creation timestamps, shared by batch inserts | Bind creation time at the handler's stable invocation path |
| `api/card/update.ts` | `Math.floor(Date.now() / 1000)` used in conditional text update SQL | Bind the clock before the update, preserve unchanged-text behavior |
| `api/taskspace.ts` | Ordinary timestamp defaults and `Date.now()` on label requests | Guarded creation binds one timestamp for both columns. Label requests bind their conditional update clock. Location updates preserve shared timestamps |
| CLI taskspace scan/create | `Date.now()` and `new Date()` | Local observation records and bindings where replay/recovery needs them |
| `drizzle/0011_card_timestamps.sql` | Migration-time `unixepoch()` backfill | Allowed only during migration before baseline capture |
| `drizzle/0005_layer.sql` | SQL random UUID backfill | Allowed only during migration before baseline capture |
| `drizzle/0046_explicit_card_timestamps.sql` | Replaces 0019's wall-clock fallback with `BEFORE INSERT` validation under the retained trigger name | Supply both timestamps as nonzero integer seconds in record mode. Bound imports normalize missing values before SQL. Trusted restore and migrate modes preserve historical values |
| `api/scope-rel.ts` | Membership creation | Existence checks now run in the same write transaction as ordinary inserts. Duplicate inputs are deduplicated before batching |
| `api/composite/squash.ts` | Inherited scope relations for newly created cards | Ordinary inserts now run inside the squash transaction. Newly created card IDs cannot already have memberships |
| Image upload in `lib/server/image-assets.ts` | `randomUUID()` for filenames | Durable staging name reservation outside the DB data transaction |

The core lint rules now prohibit `onConflictDoNothing`. Membership idempotency
uses existence checks, and tests verify that duplicate requests never reach
`BEFORE INSERT` capture. A failure in a later batch rolls back earlier inserts
and their captured attempts.

The inspected runtime core writes contain no `INSERT OR IGNORE` or
`RAISE(IGNORE)`. Migration copies and generated SQL remain a separate audit
surface. The `strftime(..., 'unixepoch')` in card reads converts stored dates
and does not read the wall clock. Export timestamps and cleanup timers are not
application-row timestamps.

`actions/bindings.ts` now supplies entity IDs, child IDs and integer clock values
from injected sources during recording. Replay copies the recorded map, permits
skipped bindings and refuses unbound paths or type changes. Snapshots preserve
unused bindings. Path keys encode tuples so separators in entity IDs cannot
collide. The execution scope adds hierarchical child paths and handler-scoped
allocation paths. Replay preserves the original map while recording the actual
child envelopes and entry order for that run. `actions/allocations.ts` now binds
generated IDs in the namespace, partition, layer, scope, scope-area, warp,
inventory, glue, card and taskspace record helpers when called through a guarded action
handle. Single and batch card creation bind timestamps before insertion. Card
text updates bind their SQL clock while retaining the unchanged-text comparison.
Batch IDs use original input indexes before SQL chunking. Other IDs use table
roles within the owning handler's stable invocation path. See
[allocation keys](action-execution-scopes.md#invocations-and-allocations).

Squash now reuses its caller's transaction. Its inventory, piece IDs and shared
creation timestamp bind to the source card ID and segment roles. Replaying fewer
segments preserves unused bindings. Requiring an extra segment or a different
source refuses replay without extending the map. Layout and inventory naming
still resolve against the current rows.

Taskspace creation and label clocks are also bound. Database creation and label
APIs exclude local observation fields. Location updates and CLI scans preserve
shared timestamps. The record methods share the root failure latch, including
caught validation errors. Local metadata now has independent storage without
cascading deletion and is excluded from shared capture. Version 1 taskspace
lifecycle kinds remain local-only. Version 2 adds the shared service handlers,
and application filesystem workflows still need separate routing.

Ordinary handles retain their creation defaults. Production application routing
and raw SQL allocation coverage remain pending. Migration 0046 removes the SQL
timestamp fallback without changing existing rows. The original migration 0019
remains unchanged for retained epochs.
`actions/import-timestamps.ts` resolves missing or zero creation
timestamps through a binding keyed by the imported card ID. A missing or zero
update timestamp follows creation time. Supplied nonzero timestamps and the
original input remain unchanged. The CLI import now uses this resolver through
its version 3 root. Never use it for exact restoration. Use epoch seconds when binding
SQLite timestamps. Do not use query result positions to identify allocations.

The resolver copies the imported ID and timestamp fields before calling a clock
source. Those fields must be enumerable plain data on a normal or null-prototype
record. Accessors, hidden fields and inherited records are refused without
invoking getters or allocating a clock. Other card fields are left to the import
validator. Clock callbacks cannot change the resolved timestamps or recorded
binding path by mutating their input. Native and Node WASM action tests verify
identical SQL timestamps and retained envelopes during recording and replay.

## Tables, triggers and adapter gate

Application tables are `namespace`, `scope`, `scope_area`, `partition`, `layer`,
`warp`, `inventory`, `taskspace`, `card`, `glue`, `glue_rel` and `scope_rel`.
All have a single `id` primary key except `glue_rel`, whose key is `card_id`,
and `scope_rel`, whose complete key is `(scope_id, card_id)`.

Migration 0019 adds two validating `BEFORE` triggers for inventory placement and
an `AFTER` trigger for inventory slot cleanup. Migration 0046 replaces its
timestamp mutation with a `BEFORE INSERT` admission guard. The guard retains the
name `card_stamp_missing_timestamps` so existing trusted installation boundaries
can suppress it while loading historical values. It allocates no clock and
changes no stored row. Capture must still observe inventory cleanup and all
foreign-key cascade and set-null writes. Exact restoration suppresses timestamp
admission and business mutations while retaining write guards and constraints.

The Node/libsql setup, WASM parity adapter and browser restoration worker now use
`configureActionConnection` to enable and verify `foreign_keys` and
`recursive_triggers`. Each opt-in action transaction repeats configuration before
entering handlers and verifies both flags after its completion hook. This covers
recycled libsql connections. Disabled foreign keys refuse entry because SQLite
cannot enable them inside an open transaction. Libsql and Node WASM regression
tests pass. Browser runtime verification remains pending.

The [capture prototype](action-capture-prototype.md) passes persistent `BEFORE`
capture, projection reconstruction and lossless installation checks on libsql and
Node WASM. Browser verification remains pending because Chromium was unavailable
and its download was denied by the environment's network policy. Keep production
log tables and activation gated on that verification. Existing JSON export values
cannot serve as the row codec.

The [fixed capture commands](action-capture-prototype.md#run-the-checks) verify
the required suite inventory and refuse focused, skipped or missing checks.
Workspace verification includes the WASM gate. CI runs the browser gate after
Chromium installation. Browser runtime verification remains pending until that
command completes on the tested revision.

The [epoch transition prototype](prototype-epoch-transitions.md) adds persistent
write blocking, ordered migration batches and candidate baseline activation to
the test fixture. Native restart tests cover committed repair and baseline
interruption. Production epoch storage and migration integration remain pending.
The fixture reserves pending baseline image owners before verification, retains
them with candidate publication and checks exact retained protection at activation.
Native file tests cover cleanup, restart and competing owner release while
earlier history owners remain protected.

The [initialization prototype](prototype-capture-initialization.md) installs
capture guards, pending image protection and a blocking transition in one commit.
It validates an initial candidate separately and completes activation and staging
pin release atomically. Production initialization and migration policy remain
pending.

## Tagged row codec

`actions/row-codec.ts` implements encoding version 1 for SQL NULL, signed 64-bit
INTEGER, finite REAL, Unicode TEXT and BLOB values. INTEGER encoding accepts
`bigint` and decoding returns `bigint`. REAL encoding preserves the full binary64
bit pattern, including signed zero. TEXT preserves embedded NUL and is not
normalized. Unpaired surrogates are rejected. BLOB encoding uses lowercase hexadecimal bytes.

Row comparison includes every column, storage class and REAL bit pattern while
ignoring object property order. Projection key encoding sorts primary-key column
names. Malformed tags, noncanonical values, unknown encoding versions and accessors
are rejected. Rows and tagged values are copied and frozen.

Unit tests cover JSON transport, both signed 64-bit limits, integers beyond the
JavaScript safe range, subnormal REAL values, Unicode, embedded NUL and empty blobs.
The codec requires actual SQLite storage classes and uncoerced values from the
adapter. The capture prototype supplies SQL encoding and installation expressions
and verifies full read-back equality on libsql and Node WASM. Browser support and
production integration still need verification.
