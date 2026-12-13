# Kozane HTTP API reference

This reference covers JSON endpoints used by browser and API clients.
For HTML pages, see the [browser UI handbook](../docs/browser-ui-handbook.md).
Endpoint coverage is checked by `packages/kozane/src/routes/spec.test.ts`.

## Conventions

### Namespace scoping

Board endpoints use `/[namespaceId]/api/...` and operate on the named namespace.
Workspace datasets and namespace metadata use `/api/...`. Health uses `/health`.
Scope creation is workspace-wide and ignores the namespace in its path.

### Authentication

When `.kozane/api.json` exists, send `Authorization: Bearer <key>` or
`X-API-Key: <key>`. Browsers use the `kozane_api_key` cookie set by login.

Invalid credentials return 401 with `WWW-Authenticate: Bearer realm="Kozane"`.
Top-level browser navigations instead receive 303 to `/login?next=…`.
Repeated failures per client address return 429 with `Retry-After`.
Keyless local workspaces permit unauthenticated access subject to host checks.
See the [security matrix](../docs/security-matrix.md).

### Request bodies

Send one JSON object with `Content-Type: application/json`, except for the
[multipart image upload](#post-apiimages).

| Invalid input                 | Response                                            |
| ----------------------------- | --------------------------------------------------- |
| Missing or other content type | `415 Request body must be sent as application/json` |
| Invalid JSON                  | `400 Request body must be valid JSON`               |
| Array or scalar               | `400 Request body must be a JSON object`            |

Names are trimmed, non-blank, and at most 255 characters. Card text is limited by
`ui.contentMax`, defaulting to 200,000 UTF-16 code units. ID arrays contain unique,
non-empty strings and at most 2,000 items. Invalid batches fail as a whole.
Positions are clamped to canvas bounds. Out-of-range widths are refused.

### Responses

Writes return `{"ok": true}` unless a different response is documented below.
Endpoints that clamp or compute values return those stored values for the client
to display.

Errors are SvelteKit errors with a status code and a message a client may show. These endpoints
use the following statuses.

| Status        | Meaning                                                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`         | The body is malformed, or names a row this namespace does not have                                                                            |
| `401` / `429` | See [Authentication](#authentication)                                                                                                         |
| `403`         | The file or directory cannot be read                                                                                                          |
| `404`         | The resource the URL names does not exist                                                                                                     |
| `409`         | The file changed on disk since it was read, or the name is already taken                                                                      |
| `413` / `415` | The file is too large, or is not UTF-8 text                                                                                                   |
| `426`         | A remote binding was reached over plain HTTP                                                                                                  |
| `500`         | An unexpected failure, with the cause logged rather than returned                                                                             |
| `503`         | The workspace is unavailable because it is missing, its key file is unreadable, its database is behind the schema, or another server holds it |

Single-resource routes return `404` when the resource named in the path is absent.
Batch routes return `400` when a submitted ID is invalid for the namespace.

## Workspace data

### `GET /api/changes`

Return `{ token }` with an opaque workspace change token and
`Cache-Control: no-store`. There is no request body or query parameter.
Compare tokens for equality and reread affected datasets when the token changes.
A token change can conservatively request a refresh even without a confirmed write.
It is not a snapshot validator and does not describe taskspace file changes.

The token combines the server's committed revision with database and sidecar state
for file-backed workspaces. In-memory databases use the server revision.
Return 500 with code `unavailable` and message `Unable to check workspace changes`
if database signatures cannot be read.

### `GET /api/map`

Return the workspace map dataset. There is no request body or query parameter.
The response contains these fields.

- `namespaces` contains `{ id, name, isDefault }` metadata.
- `partitions` contains partition `id`, `namespaceId`, `name`, `isDefault`,
  card count `cards`, and palette colors `bg` and `dot`.
- `activity` contains `{ day, partitionId, cards }` change counts.
- `scopes` contains workspace scope records.
- `partitionUsage` contains `{ scopeId, partitionId, cards }` usage counts.
- `namespaceUsage` contains `{ scopeId, namespaceId }` links.
- `tags` contains card tag `hits`, card metadata `cardData`,
  `cardNamespaces` lookups and a `truncated` flag.

The client derives map geometry and applies view filters to this dataset.
Taskspace file tags are not included in the map's card tag dataset.

### `GET /api/tags`

Return gathered tags and display metadata. Optional query `namespaceId` limits
card hits and taskspace scanning to that namespace, including unplaced taskspaces.
Omit it for a workspace-wide gather. An unknown supplied namespace returns 404.

The response contains `index`, `namespaces`, `cardPartitions` and `partitions`.
`index` contains card and file `hits`, `cardData` and `cardNamespaces` lookups,
scanned `taskspaces` metadata, per-taskspace `truncated` notices,
`missing` taskspace IDs and a `cardsTruncated` flag.
Each hit has `tag`, `excerpt` and `source`. A card source has `kind: "card"`
and `cardId`. A file source has `kind: "file"`, `taskspaceId`, relative `path`
and `line`.

`namespaces` supplies workspace namespace metadata. `cardPartitions` maps hit
cards to partition IDs and names. `partitions` maps partition IDs to display
names and dot colors. File scan limits and missing directories are represented
in the index warnings rather than presented as complete results.

## Namespaces

### `GET /api/namespaces`

Return an array of workspace namespace metadata, each with `id`, `name` and
`isDefault`. There is no request body or query parameter. An empty workspace
returns an empty array.

### `GET /api/namespaces/[namespaceId]`

Return `{ id, name, isDefault }` for the named namespace. Return 404 with code
`not_found` and message `Namespace not found` when it does not exist.

### `POST /api/namespaces`

Create a namespace. Body requires `name`, trimmed, nonblank and at most 255
characters. Return 200 with `{ id, name, isDefault: false }`.
The namespace and its default partition and layer are created in one transaction.
Creating a namespace does not change the workspace's default namespace.
Invalid names return 400 with code `validation`.

## Cards

### `POST /[namespaceId]/api/cards`

Create a card.

Body fields are `partitionId` and `content` (required, text trimmed and non-blank),
plus optional `posX`, `posY`, `zIndex` (integer), `scopeId`, `layerId`, and `inventoryId`.
The three IDs must be non-empty when sent. Omitting the layer uses the namespace default. Omitting `zIndex` stacks the card above every
card on its layer. Scope membership is atomic with creation.
With `inventoryId`, the card is stored in that inventory's first free slot in the same
transaction.

Return the stored card with `id`, `partitionId`, `layerId`, `content`, clamped
`posX` / `posY`, `zIndex`, null `taskspaceId`, `glueId`, and `width`, and
`inventory`: `{ id, slot }` for where it was stored, or null. `placements` lists
`{ cardId, inventoryId, slot }` for every slot the store changed, including neighbours moved
by a repair of the inventory. It is empty for a card created on the canvas.

Return 400 for missing or oversized fields, unknown partition or scope, a layer
outside this namespace, an inventory outside this namespace, or a missing default layer.
A refused card is not created.

### `PATCH /[namespaceId]/api/cards`

Move cards in one batch.

Body: `positions`, a non-empty array of `{ cardId, posX, posY }` with unique `cardId`s and
finite numbers. Positions are clamped to the canvas.

`400` for a malformed entry, a repeated `cardId`, more than 2,000 entries, or a card that is
not this namespace's.

### `DELETE /[namespaceId]/api/cards`

Delete many cards. Body: `cardIds`. A glue group left with one member is dissolved in the
same transaction.

`400` when any id is not this namespace's.

### `PATCH /[namespaceId]/api/cards/[cardId]`

Edit a card. All fields are optional, but an empty update returns
`400 No fields to update`.

Body fields are `content` (trimmed, non-blank), `partitionId`, `layerId`,
`posX`, `posY`, `zIndex` (integer), and `width` (integer from 40 to 1200,
or null to follow `ui.defaultCardWidth`). Only changed text updates `updatedAt`.

Changing layers stacks the card above destination cards. An explicit `zIndex`
overrides that value. Return `{ ok: true, stacking: [{ cardId, zIndex }] }`,
with empty `stacking` unless the layer changed. When `content` was sent, the response
also carries the stored, trimmed `content`.

New text can make a stored card cover cells another card holds. It then moves to the
first place it fits, and the response adds `inventory: { id, slot }` for where it went.
When any card's slot changed, including a neighbour moved by the repair that comes first,
the response also adds `placements`, listing `{ cardId, inventoryId, slot }` for each.

Return 404 for a card outside this namespace, or 400 for an invalid destination,
non-integer `zIndex`, or out-of-range width.

### `DELETE /[namespaceId]/api/cards/[cardId]`

Delete one card, dissolving a glue group it would leave with a single member. `404` when
the card is not this namespace's.

### `PATCH /[namespaceId]/api/cards/partition`

Move many cards to one partition. Body: `partitionId`, `cardIds`.

`400` naming which of the two was wrong, the partition or the cards.

### `PATCH /[namespaceId]/api/cards/layer`

Move cards to a layer. Body fields are `layerId` and `cardIds`.
Stack arriving cards above destination cards and return
`{ ok: true, stacking: [{ cardId, zIndex }] }`.

### `PATCH /[namespaceId]/api/cards/stacking`

Restack cards within their own layers. Body fields are `cardIds` and
`direction` (`"front"` or `"back"`). Groups may span layers.
Return `{ ok: true, stacking: [{ cardId, zIndex }] }`.
Return 400 for invalid cards or direction.

### `POST /[namespaceId]/api/cards/move`

Move cards to another namespace, resolving their partitions and layers in the
destination namespace. Body: `targetNamespaceId`, `cardIds`.

Moved cards are restacked above the cards already on each destination layer and leave their
glue groups. A card linked to a taskspace placed in another namespace loses that link.
Links to unplaced taskspaces, and to taskspaces of the target namespace, are kept.

`400` when the target is the source, when the target namespace does not exist, or when the
cards are not this namespace's.

### `POST /[namespaceId]/api/cards/squash`

Atomically replace a card with one card per text segment, preserving its scopes. The
pieces go into a new inventory at the card's position. The inventory is named `Squash N`,
where N is one more than the highest such number in the namespace. Body requires `cardId`.
The separator matches the CLI default and cannot be customized.

Return `{ inventory, cards: [...], stacking: [{ cardId, zIndex }] }`.
`inventory` is the new inventory's row. Pieces are complete rows stored in it in text
order, with null `glueId`. Their `posX` and `posY` are where a take without a position
returns them, laid out from the original and clamped to the board. They take consecutive
stacking values from the original. Cards above them are raised and included in `stacking`.
Each piece includes `createdAt` and `updatedAt` timestamps as ISO 8601 strings.

Return 400 for a card outside this namespace, a card stored in an inventory,
fewer than two pieces, more than 2,000 pieces, or pieces that do not fit in one
inventory.

## Glue

### `POST /[namespaceId]/api/glues`

Glue cards into one group, so a drag of any of them moves all. Body: `cardIds`, at least
two. Return `{ glueId, clearedCardIds }`. Cards already in other groups are moved into this
one. A group left with one member is dissolved, and `clearedCardIds` names those leftover
cards so the board can clear them.

`400` when fewer than two ids are named, when any is not this namespace's, or when any is
stored in an inventory.

### `DELETE /[namespaceId]/api/glues`

Ungroup cards. Body: `cardIds`. Return `{ ok: true, clearedCardIds }`, the cards that
actually left a group, so the board can update only those. A group left with one
member is dissolved.

## Partitions

### `POST /[namespaceId]/api/partitions`

Create a partition. Body: `name`. Return `{ id }`.

`400` for a duplicate name within the namespace. `404` when the namespace does not exist.

### `PATCH /[namespaceId]/api/partitions/[partitionId]`

Rename a partition. Body: `name`. `404` when it is not this namespace's, `400` for a
duplicate name.

### `DELETE /[namespaceId]/api/partitions/[partitionId]`

Delete a partition, moving its cards to the namespace's default partition first. The
cards are not deleted with it. Return `{ ok: true, defaultPartitionId }`.

`400` for the default partition, which cannot be deleted. `404` when it is not this
namespace's.

## Layers

### `POST /[namespaceId]/api/layers`

Create a layer at the top of the stack. Body: `name`. Return `{ id, name, position,
isDefault: false }`.

`400` for a duplicate name within the namespace. `404` when the namespace does not exist.

### `PATCH /[namespaceId]/api/layers`

Renumber the namespace's layers from a full bottom-to-top ordering. Body: `layerIds`,
naming every layer of the namespace exactly once.

`400` for a repeated id, an id belonging to another namespace, or a list that no longer
matches the namespace's layers. A reload fixes that last case, and the error says so.

### `PATCH /[namespaceId]/api/layers/[layerId]`

Rename a layer. Body: `name`. `404` when it is not this namespace's, `400` for a duplicate
name.

### `DELETE /[namespaceId]/api/layers/[layerId]`

Delete a layer, moving its cards to the namespace's default layer first. The moved cards are
restacked above the default layer's cards, keeping their relative order. Return
`{ ok: true, defaultLayerId, stacking }`, where `stacking` lists each moved card's new
`{ cardId, zIndex }`.

`400` for the default layer, which cannot be deleted. `404` when it is not this namespace's.

## Scopes

### `POST /[namespaceId]/api/scopes`

Create a workspace-wide scope. Body requires `name`. Return `{ id }`.
The namespace path parameter is ignored. An unused scope appears on every board.
Return 409 for a name already used in the workspace.

### `PATCH /[namespaceId]/api/scopes/[scopeId]`

Rename a scope workspace-wide. Body requires `name`. Return `{ id, name }`.
Return 409 for a name already used in the workspace and 404 for an unknown scope.

### `DELETE /[namespaceId]/api/scopes/[scopeId]`

Delete a scope. Taskspaces that were in it are kept and become unattached.

`404` when the scope is not one this namespace draws.

### `POST /[namespaceId]/api/scopes/[scopeId]/members`

Add cards to a scope. Body: `cardIds`. `400` naming which was wrong, the scope or the
cards.

### `DELETE /[namespaceId]/api/scopes/[scopeId]/members`

Remove cards from a scope, the ones belonging to this namespace. Body: `cardIds`.

### `POST /[namespaceId]/api/scopes/[scopeId]/areas`

Add a scope frame on this board. Body requires `posX`, `posY`, `width`,
and `height`. Return the complete stored row.

A scope may have multiple frames per board and across boards. Round coordinates,
clamp the whole rectangle to the canvas, and enforce a 120-pixel minimum per side.
Membership is updated separately through the members endpoints by the browser,
which calculates card overlap.

Return 400 for missing fields or 404 for an unknown scope.

### `PATCH /[namespaceId]/api/scopes/[scopeId]/areas/[areaId]`

Move or resize a frame. Require the same complete rectangle as POST, with the
same clamping, and return the stored row. Namespace and scope must match the frame.
Return 400 for missing fields or 404 for a frame outside this board and scope.

### `DELETE /[namespaceId]/api/scopes/[scopeId]/areas/[areaId]`

Takes one frame off the board. The scope keeps every card in it, and keeps its other frames.

`404` when this board has no such frame.

## Warps

### `POST /[namespaceId]/api/warps`

Create a saved canvas position. Body requires `posX` and `posY`, clamped to
the canvas and rounded to integers. Return the stored warp.
Return 404 for an unknown namespace.

### `PATCH /[namespaceId]/api/warps/[warpId]`

Move a warp. Body requires `posX` and `posY`, clamped and rounded as in POST.
Preserve creation order and return the stored warp.
Return 404 for a warp outside this namespace.

### `DELETE /[namespaceId]/api/warps/[warpId]`

Delete a warp. `404` when it is not this namespace's.

### `GET /[namespaceId]/api/warp-directory`

Return warps from every namespace, each with a hint naming the nearest card.
Fetched when the warp picker opens. Return 404 for an unknown namespace.

## Inventories

An inventory is a grid that stores cards. Slots are numbered from 0, left to right and
top to bottom, six to a row. A stored card has `inventory: { id, slot }`, where a card on
the canvas has null, and keeps its canvas `posX` / `posY` for when it comes back out.

`slot` is the card's top cell. The card also covers the cells below it in the same
column, as many as its text needs, from 1 to 8. The server and the board both work this out
from the text, so it is not stored or sent. A write to an inventory first moves apart any
cards that overlap, which an upgrade that changes the grid layout or an imported dump can
leave. A stow names those cards in its `placements` too.

### `POST /[namespaceId]/api/inventories`

Create an inventory. Body requires `posX` and `posY`, clamped to the canvas and rounded
to integers. Optional `name` is trimmed and may be empty.
Return the stored inventory. Return 404 for an unknown namespace.

### `PATCH /[namespaceId]/api/inventories/[inventoryId]`

Move or rename an inventory. Body takes `posX` and `posY` together, `name`, or both.
Return the stored inventory.
Return 400 for an empty body or only one coordinate, and 404 for an inventory outside
this namespace.

### `DELETE /[namespaceId]/api/inventories/[inventoryId]`

Delete an inventory. Its cards return to the canvas at the positions they had before
they were stored. Return `{ releasedCardIds }`.
Return 404 for an inventory outside this namespace.

### `POST /[namespaceId]/api/inventories/[inventoryId]/cards`

Store cards. Body requires `cardIds` and takes an optional integer `slot` from 0 to 9999.

- One card with a `slot` takes that slot. If one card is in the way and both are in this
  inventory, the two swap when each fits where the other was. Otherwise the cards in the way
  move to the first place they fit.
- Otherwise each card goes to the first place it fits, starting from `slot` or from 0.
  Cards already in this inventory stay where they are.

A card leaves its glue group when it is stored. A group left with one member is dissolved.
Return `{ placements, clearedCardIds }`, where `placements` lists `{ cardId, inventoryId,
slot }` for every card whose slot changed and `clearedCardIds` lists the cards left without
a glue group.

Return 400 for an inventory or card outside this namespace, or a card whose lowest cell
would pass slot 9999. If storage fails, the entire transaction is rolled back, including overlap repairs.

### `POST /[namespaceId]/api/inventories/take`

Return stored cards to the canvas. Body requires `cards`, an array of
`{ cardId, posX?, posY? }` with unique `cardId`s. A card given a position goes there,
clamped to the canvas. A card without one returns to where it was before it was stored.
Return `{ cards }` with the stored positions.

Return 400 for one coordinate without the other, a repeated `cardId`, a card that is
not this namespace's, or a card that is not stored in an inventory.

## Taskspaces

### `POST /[namespaceId]/api/taskspaces`

Create a taskspace record, directory, and `.taskspace.json` marker.
Body requires `name` and `scopeId`. The directory is
`<taskspace.defaultDir>/<namespace>/<name>`, or `<taskspace.defaultDir>/<name>` when
`taskspace.namespaceDirs` is `false`, with the namespace folder named as for
`kozane taskspace create`. A namespace listed in `taskspace.namespacePaths` uses
`<its path>/<name>` instead. The directory is claimed atomically.
On failure, remove only entries created by this request.

Return `{ id, path, pathKind: "workspace_relative" }`.
Names must be one path segment, contain no `/`, `\`, or NUL, and not start
with a dot. Create external taskspaces with the CLI. Use `taskspace create --dir`
or configure an external `taskspace.defaultDir` or `taskspace.namespacePaths` entry.

| Status | Reason                                                                                       |
| ------ | -------------------------------------------------------------------------------------------- |
| 400    | Invalid name, unknown scope, or configured directory outside the workspace                   |
| 400    | Invalid `taskspace.defaultDir`, `namespaceDirs`, or `namespacePaths` value                   |
| 400    | Selected `namespacePaths` key matches multiple namespaces                                    |
| 400    | Parent symlink points outside the workspace or has no target                                 |
| 404    | Unknown namespace                                                                            |
| 409    | Directory already exists or target is inside another taskspace                               |
| 500    | Claim confirmation or compensation needs recovery. Run `kozane doctor` before creating again |
| 503    | No workspace                                                                                 |

Confirmation requires exact intended marker bytes through a path without symbolic
links and unchanged shared creation fields. Changed confirmation evidence retains
the directory and pending claim without publishing an attachment. Failed directory
creation removes the new shared record only while its original fields, journal
evidence and absence of local metadata and linked cards still match. See
[local filesystem operation records](../docs/local-file-operations.md).

### `PATCH /[namespaceId]/api/taskspaces/[taskspaceId]`

Rename a taskspace. Body requires `name`. Return `{ id, name, path, pathKind }`.

A managed directory is renamed on disk too. It must meet all these conditions.

- Its path is workspace-relative.
- It sits directly in `taskspace.defaultDir`, in a current namespace folder there,
  or directly in a `taskspace.namespacePaths` directory.
- Its `.taskspace.json` identifies this taskspace with `ownsDirectory: true`.
- It contains no other taskspace.

Managed directory names follow the creation rules. Other taskspaces change only their
label. These include directories chosen with `kozane taskspace create --dir`, missing
directories, symlinks, files, and directories holding another taskspace. Directories in
a former namespace folder also change only their label after a namespace rename.

Return 400 for an invalid name, 404 for a taskspace not on this board, and 409 when the new
directory name is taken.

Managed moves verify the final shared record, attachment and directory evidence
after confirmation triggers finish. Failed publication returns 500 with a recovery
message, restores prior database state and keeps the completed disk move pending.
Run `kozane doctor` before repeating the change.

Local observations retain their exact SQL values. Directory nesting checks do not
read shared or local timestamps from other taskspaces. Database context and
routing are captured before waiting for other taskspace changes.

### `PATCH /[namespaceId]/api/taskspaces/[taskspaceId]/label`

Change the shared label without moving a directory. Body requires exactly
`{ name }` with a non-empty trimmed name. Return `{ id, name, path, pathKind }`.
Preserve creation time, the local attachment and local observation time. Advance
the shared update time only when the label changes. No workspace or directory
configuration is required.

The reply reads only identity and attachment fields. Local observation values
remain unchanged without JavaScript number conversion. The request is copied
before waiting for other taskspace changes.

The taskspace must be visible in the requested namespace. Unplaced taskspaces are
visible in every existing namespace. Return 400 for invalid input and 404 for an
unknown namespace or a taskspace outside this board. A failed write or reply read
rolls back the label change.

### `DELETE /[namespaceId]/api/taskspaces/[taskspaceId]`

Delete a taskspace. A managed directory, as for PATCH, is deleted with everything in it.
Other directories stay on disk with a `kept` result. This also applies to symlinks,
files, and directories holding another taskspace. Directory contents are deleted before the
`.taskspace.json` marker so a failure preserves the record and allows a retry.
Cards linked to the taskspace keep their text and lose the link.

Retained local observations preserve their exact SQL values. Directory nesting
checks read only identities and paths. Database context and routing are captured
before waiting for other taskspace changes.

Managed removal verifies that the shared identity and card links are absent and
the local metadata is retained after confirmation triggers finish. Changed
publication returns 500 with a recovery message and rolls back database changes.
Completed deletion stays on disk and its tracking record remains pending.

Return `{ ok: true, directory }`, where `directory` is `deleted`, `missing`, or `kept`.
Return 404 for a taskspace not on this board, and 409 when the directory at a managed path
has no marker or one naming another taskspace. To delete it anyway, move the directory
aside, which makes it `missing`, or restore its marker.

### `GET /[namespaceId]/api/taskspaces/[taskspaceId]/files`

List a taskspace directory. Optional query `path` is relative to its root and
uses `/` separators. Omit it to list the root.

Return names, kinds, sizes, and modification times without reading file contents.
Hide dot-entries, list symlinks without following them, and mark listings truncated
past 500 entries. Taskspaces must be visible on this namespace's board.

All taskspace file routes check containment before and after path resolution.
Return 400 for traversal, 403 for unreadable paths, 404 for unknown namespace,
taskspace, or directory, and 503 without a workspace.

File mutations capture database context, namespace and taskspace IDs, and mutation
fields before waiting for earlier taskspace changes. The directory is resolved
when queued work starts, so a preceding move applies to the original taskspace.
Save intent retains the requested content hash and read signature.

File mutations recheck visibility, the current attachment and the recorded disk
outcome after confirmation triggers finish. Failed verification returns 500 with
a recovery message. Completed disk work and newer file edits stay in place, and
the operation remains pending. Run `kozane doctor` before repeating the change.
See [local filesystem operation records](../docs/local-file-operations.md).

### `POST /[namespaceId]/api/taskspaces/[taskspaceId]/files`

Create one directory. Body requires a taskspace-relative `path`.
Return 201 with the directory listing shape used by GET.
Do not create parents or replace entries. Return 404 for a missing parent and
409 for an existing file, directory, or symlink. Listing access rules also apply.

### `PATCH /[namespaceId]/api/taskspaces/[taskspaceId]/files`

Rename one file, directory, or symlink within its directory. Body requires `path` and
`name`. The name must be one segment that does not start with a dot. Return the new
`{ path, kind }`. Symlinks are renamed, not followed.
Return 404 for a missing entry and 409 when the name is taken.
Listing access rules also apply.

### `DELETE /[namespaceId]/api/taskspaces/[taskspaceId]/files`

Delete one entry. Query requires `path`. Directories are deleted with everything under
them. Symlinks are removed, not followed, at the top and inside the tree. Return
`{ path, kind }`. The taskspace root and dot-entries cannot be deleted.
Listing access rules also apply.

### `GET /[namespaceId]/api/taskspaces/[taskspaceId]/file`

Read a file. Query requires `path`. Return its content and read signature.
Only regular UTF-8 files up to 16 MiB are allowed, with no dot-entries or symlinks.
Return 413 for oversized files and 415 for non-text files.
Other listing access rules and errors apply.

### `POST /[namespaceId]/api/taskspaces/[taskspaceId]/file`

Create one empty file. Body requires `path` and must not include `content`.
Return 201 with `path`, empty `content`, and `signature`.
Use PUT to save contents. Return 400 for supplied content, 409 for an existing
entry, or 404 for a missing parent. Other listing access rules apply.

### `PUT /[namespaceId]/api/taskspaces/[taskspaceId]/file`

Replace an existing file's text. Body requires `path`, `content`, and
`signature`. The signature may be null but cannot be omitted.
Return 409 if the file changed since it was read, or 400 for missing fields.
Other file read limits and access rules apply.

## Board data

### `GET /[namespaceId]/api/snapshot`

Return board data, including cards, partitions, layers, warps, inventories, scopes, scope
areas, scope and glue relations, and taskspaces. Stored cards are included with their
`inventory`.

Send the response `ETag` as `If-None-Match` on subsequent requests. Unchanged
data returns 304 without a body. Responses use `Cache-Control: no-store`.
The browser polls once per second. Return 404 for an unknown namespace.

## Health

### `GET /health`

Return `{ status, cpuUsage, memoryUsage }`. A successful database query returns
200 with `status: "ok"`. Failure returns 503 with `status: "error"` and a fixed
`error` message. The underlying cause is logged.
Check `status` in monitoring. The endpoint uses the same authentication as other routes.

## Images

### `POST /api/images`

Send `multipart/form-data` with an `image` file field. Accepted filename extensions
are `.jpg`, `.jpeg`, `.png`, and `.svg`, ignoring case. Files must contain between
1 byte and 10 MiB. Image signatures must match the filename extension.
SVG files must have balanced tags and quoted attributes. Scripts, event handlers,
embedded HTML, and external resource links are rejected. Local fragment
references are allowed. PNG validation checks chunk integrity and scanline layout,
with a 64 MiB decompression limit. JPEG validation checks structure without
decoding pixels. Invalid files return 400.

Returns `{ "url": "/api/images/<uuid>.<extension>" }` with status 200.
Files are stored in the active workspace under `.kozane/assets/images`.
The host records a local staging pin before publishing a filename and verifies
installed bytes before returning the URL. Card creation or update completes the
installed pin in the same transaction as the reference. Failed writes retain it.
A missing workspace or a storage failure returns 500. Storage failures use a generic message.

Reservation and installation verify their final receipts after database triggers.
Installation rechecks published bytes, safe directories and temporary-file absence
before returning a URL. A failure after file publication retains the pending pin
and current disk state. Card writes verify the complete pin-transfer batch and
preserve other unfinished pins. Changed completion rolls back the card write and
pin changes together.

### Storage and deletion

Uploads and CLI card creation trigger maintenance at most once per hour per
workspace in each process. Memory sessions preserve workspace image files.

Maintenance moves images with no card reference or unfinished upload pin to
`.kozane/assets/images/.retained` after 24 hours. Archived images remain readable
at their original URLs. Maintenance does not permanently delete archives.

Archive publication never replaces an existing entry. Conflicting entries and
unsafe paths remain available for manual review. Matching interrupted hard links
can finish without copying or replacing image bytes.

Deleting a card through the card endpoints or CLI removes its image from both
directories when the last card reference is deleted. CLI namespace deletion uses
the same cleanup. The database deletion commits before file removal. Unfinished
upload pins prevent removal even when no card refers to the file. Installation,
pin transfer and cleanup share the database writer lock. Upload pins have no
automatic expiry. The [image recovery commands](cli.md#kozane-image-uploads)
preview verification and explicit release of reviewed upload pins. Abandonment
leaves files and card references unchanged. Unreferenced abandoned temporary
files become eligible for normal cleanup after 24 hours.
Deletion requests are synced before the card transaction commits. Cleanup checks
managed directories and requires an empty regular request. It acknowledges the
original request only after file removals and supported directory syncs finish.
Unsafe or replaced requests remain in place.
Pending and retained manifest owners also protect their images. Releasing an
upload pin does not release independent history or recovery ownership. Cleanup
refuses malformed active manifests before changing files.

Failed file removals are recorded in `.kozane/assets/images/.pending-delete`.
Subsequent deletions and maintenance retry them. Maintenance failures do not fail
committed writes. Browser caches and backups can retain copies after deletion.

### `GET /api/images/[name]`

Returns the stored image bytes with the JPEG, PNG, or SVG content type.
Invalid filenames and unreadable files return 404. A missing workspace returns 500.
Responses include `X-Content-Type-Options: nosniff`, a sandboxed content security
policy, and `Cache-Control: public, max-age=31536000, immutable`.
