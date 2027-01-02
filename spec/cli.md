# Kozane CLI reference

Start by adding cards. Use other structures only when you need them.
See the [README](../README.md) for installation and the
[browser UI handbook](../docs/guides/browser-ui-handbook.md) for browser operations.

## Common behavior

Workspace commands find `.kozane/config.json` by walking up from the current
directory. Without a workspace, they exit 1 and suggest `kozane init`.

`namespace`, `partition`, `card`, `layer`, `scope`, `warp`, `tag`,
`inventory`, and `taskspace` require current migrations and use the active session database,
including a running `--memory` server. `status` also uses the session database
but permits pending migrations. Other commands open the on-disk database directly.
Workspace database migrations are applied only by `db migrate`, which creates a backup first.
For gapped history, use `db status` and `doctor` rather than migrating.
Errors print to stderr and exit 1.

Commands with `--namespace` normally use the workspace default when omitted.
Check command-specific requirements below. IDs accept full or unambiguous short
forms where documented. Layer arguments also accept names, with exact names preferred.

## Commands

### `kozane init`

Create `.kozane/config.json`, a migrated database, and the default `main` namespace with a
`General` partition and `Base` layer. The workspace name defaults to the directory name.
Refuses if `.kozane/` exists. The directory gets a `.gitignore` excluding its contents.

```bash
kozane init
```

### `kozane open`

Start the browser UI. Host and port use the first available value from flags, `KOZANE_HOST` /
`KOZANE_PORT`, config, then `127.0.0.1` / `17173`. Empty environment values are ignored.
Ports must be integers from 0 to 65535, with 0 requesting an available port. Invalid explicit
values fail.

Migrations must be current. `--memory` instead creates a temporary database with a `:memory:`
namespace. Workspace commands use that database while the server runs, and changes disappear
when it stops.

`kozane open` refuses to start with a legacy taskspace layout config. The error lists the owned
directories in the old layout that `kozane doctor --fix` would move. Run that command
before starting the browser. Other misplaced directories, such as those left after a
namespace rename, do not prevent startup. See [old taskspace layout](#old-taskspace-layout).
`--memory` skips this check.

`--allow-remote` requires a generated API key. Non-loopback bindings also require
`--no-open` and HTTPS through a reverse proxy.
See the [Security matrix](../docs/guides/security-matrix.md).

```bash
kozane open [--host <host>] [--port <port>] [--memory] [--log-requests]
            [--allow-remote] [--no-open]
```

| Flag             | Default     | Description                                        |
| ---------------- | ----------- | -------------------------------------------------- |
| `--host`         | `127.0.0.1` | Bind host (from config if unset)                   |
| `--port`         | `17173`     | Port number (from config if unset)                 |
| `--memory`       | false       | Use a fresh temporary database for this server run |
| `--log-requests` | false       | Log each HTTP request as structured JSON           |
| `--allow-remote` | false       | Serve through an HTTPS reverse proxy (see below)   |
| `--no-open`      | false       | Start server without opening the browser           |

### `kozane api key generate`

Generate and print a workspace API key. Store it in `.kozane/api.json` with owner-only
permissions. Once present, every HTTP request requires authentication. Refuses if a key exists.
Use `api key refresh` to replace it.

```bash
kozane api key generate
```

### `kozane api key refresh`

Replace and print the existing API key. The old key stops working immediately. Refuses if no
key exists.

```bash
kozane api key refresh
```

### `kozane net ssg generate`

Export a read-only workspace snapshot. The output directory is emptied and rewritten, including
a `.nojekyll` file for GitHub Pages. Requires current migrations and the source build
toolchain. Run from a cloned repository after `pnpm install`.

Scopes, taskspaces, and files are excluded unless `--include-scoped-files` is given. That
option publishes real contents of scoped taskspaces. See the
[Security matrix](../docs/guides/security-matrix.md#static-export-ssg) for limits and exclusions.

```bash
kozane net ssg generate [--out <dir>] [--base <path>] [--include-scoped-files]
```

| Flag                     | Default   | Description                                                    |
| ------------------------ | --------- | -------------------------------------------------------------- |
| `--out <dir>`            | `./site`  | Output directory, emptied and rewritten on each run            |
| `--base <path>`          | site root | Base path when hosted under a subdirectory, e.g. `/kozane`     |
| `--include-scoped-files` | false     | Also export scopes, taskspace names, and a copy of their files |

### `kozane net ssg preview`

Serve an exported site over HTTP with GitHub Pages URL handling. Use the same `--base` as the
export. Refuses if the directory has no `index.html`.

```bash
kozane net ssg preview [--out <dir>] [--base <path>] [--host <host>] [--port <port>] [--no-open]
```

| Flag            | Default     | Description                                  |
| --------------- | ----------- | -------------------------------------------- |
| `--out <dir>`   | `./site`    | Directory to serve                           |
| `--base <path>` | site root   | Base path the site was built with            |
| `--host`        | `127.0.0.1` | Bind host (or `KOZANE_PREVIEW_HOST`)         |
| `--port`        | `17174`     | Port number (or `KOZANE_PREVIEW_PORT`)       |
| `--no-open`     | false       | Start the server without opening the browser |

### `kozane doctor`

Check workspace detection, config, database permissions, migrations, card timestamps, SQLite
integrity and references, workspace limits, inventory consistency, pending directory claims
and file or directory operations, taskspace layout,
`taskspace.namespacePaths` keys, and port availability. Exit 0 when all checks pass, otherwise 1.

Database content checks require current migrations. Invalid timestamps, oversized text or
names, out-of-bounds cards, stored cards that overlap or are glued, and cards with only one of
`inventory_id` and `inventory_slot` set are reported with example IDs. Run `inventory repair`
for the last three. Limit checks use SQLite character counts, which can miss text that exceeds
the UTF-16 limit through astral characters.

For broken config, run `doctor config`. For database corruption, export readable data before
restoring a backup.

For interrupted directory creation, inspect the operation ID with
`taskspace recover <operationId>`. Confirm verified attachments explicitly with `--apply`.
`doctor --fix` leaves pending claims unchanged.

Unfinished image uploads are reported with up to five full filenames and disk observations.
Inspect them with `image recover <filename>` or list all with `image uploads`. Recovery
and abandonment require an explicit command. `--fix` does not retry upload work.

Pending file and managed-directory mutations are reported with operation IDs and disk
observations. A matching hash, marker or missing entry does not confirm an operation.
Inspect disk state before repeating a change. `doctor --fix` does not retry these
operations. `taskspace recover` can explicitly confirm a completed directory mutation
after verifying its recorded taskspace snapshot and disk evidence.
File outcomes can also be reviewed and explicitly confirmed without repeating disk work.

`--fix` first fixes the taskspace layout, then runs the checks. It refuses while Kozane is
running for the workspace.

```bash
kozane doctor [--fix]
```

| Flag    | Description                                                       |
| ------- | ----------------------------------------------------------------- |
| `--fix` | Move taskspace directories Kozane created into the current layout |

#### Old taskspace layout

Older versions put new taskspaces at `<root>/<name>` and wrote `"defaultDir": "."` to the
config. The layout check reports the following.

- A config whose `taskspace.defaultDir` is `.`, `./`, or an empty string and that does not
  set `namespaceDirs`.
  `--fix` sets `defaultDir` to `taskspaces` and keeps the other keys.
- A taskspace directory whose marker says `ownsDirectory: true`, stored relative to the
  workspace, that is not where `taskspace create` would now put it. A legacy `defaultDir`
  counts as `taskspaces` here. `--fix` moves the directory, keeping its folder name, and
  updates the record.

Directories chosen with `--dir`, taskspaces without a namespace, and directories outside
the workspace are never moved. An ambiguous `namespacePaths` key also prevents a move.
Owned directories that cannot move appear under "Taskspace directories Kozane cannot move"
with a reason. These include directories holding another taskspace and targets outside
the workspace or inside a taskspace that stays put. These skipped directories do not fail
the layout check or prevent the config update. Move them yourself, then run
`kozane taskspace scan --apply`.

If a target already exists, the move fails. Move the entry at the target aside, or rename
the source directory and run `kozane taskspace scan --apply`. Run `--fix` again to retry.
The fix updates a legacy config only after all planned moves succeed. Until then,
`kozane open` continues to refuse startup.

A directory whose target is inside itself, such as a taskspace named `taskspaces` at the
root, moves to a temporary location first. The journal retains source, temporary and
destination paths before the first move. A failed step or database commit leaves the
completed disk changes and pending evidence for inspection. It does not move directories
back automatically. Later layout runs leave pending operations alone.

Review completed moves with `taskspace recover <operationId>` and explicitly confirm
verified database changes with `--apply`. For other disk states, inspect the recorded
paths and repair attachments with `kozane taskspace scan --apply` after manual repair.
Use `taskspace abandon <operationId>` to preview abandonment of reviewed tracking records.
Applying abandonment removes the operation from pending diagnostics while retaining its
original intent and errors. Abandonment does not repair or reverse a move.

Moves run in dependency order. If `c` goes into `b` and `b` goes into `a`, `a` moves
first, followed by `b` and `c`. Circular dependencies, such as `a` going into `b` while
`b` goes into `a`, appear as unable to move. Each report names the taskspace blocking it.

Renaming a namespace, changing `defaultDir` or `namespaceDirs`, or moving a taskspace to
another namespace also leaves its directory out of place. The check still passes and notes how
many directories `--fix` would move, and `kozane open` still starts. Only the old layout
fails the check.

A config that sets `namespaceDirs` to either value has chosen its layout and is never treated
as the old one. To keep the old layout, set `"namespaceDirs": false`. With `"defaultDir": "."`, the
directories at `<root>/<name>` then count as in place.

### `kozane doctor config`

Report all config problems together. Errors include unreadable files, invalid JSON, missing
required keys, and invalid values. Warnings include unknown keys and duplicate shortcuts. Notes
list defaults for unset optional keys.

Required keys are `name` and `taskspace.searchRoots`. Exit 1 for
errors, otherwise 0. `--strict` also fails on warnings.

```bash
kozane doctor config
kozane doctor config --strict
```

### `kozane config open`

Edit `.kozane/config.json` in a browser form. Start a small server on `127.0.0.1`, print its
link, and open it. The link carries a token made fresh for each run. Every request must send
it, so other pages and other users on the machine cannot read or change the config. Press
Ctrl+C to stop the server.

The page groups settings by section and shows each setting's default and allowed range. Saving
applies only the fields you changed and keeps other keys, including unknown ones, as they are.
It uses the same checks as `doctor config`. Errors block the save, and warnings are shown but
do not. If the file changed on disk since the page loaded it, the save is refused so the other
edit is not lost.

A running `kozane open` server picks up saved changes on its own. Reload open boards to see UI
changes. `server.host` and `server.port` take effect the next time `kozane open` starts. The
page also opens when the config has errors, so they can be fixed there. A file that is not
valid JSON is shown read-only and must be fixed by hand.

```bash
kozane config open [--port <port>] [--no-open]
```

| Flag        | Default     | Description                              |
| ----------- | ----------- | ---------------------------------------- |
| `--port`    | a free port | Port number                              |
| `--no-open` | false       | Start server without opening the browser |

### `kozane status`

Show server state (stopped, persistent, or `:memory:`) and namespace, partition, card, scope,
and taskspace counts. While a memory server runs, counts use its session database. Works even
when migrations are not current.

```bash
kozane status
```

### `kozane namespace list`

List namespace short IDs and names, marking the default with `(default)`.

```bash
kozane namespace list
```

### `kozane namespace create <name>`

Create a namespace with its default `General` partition and `Base` layer in one transaction.
Print its short ID and name.

```bash
kozane namespace create <name>
```

### `kozane namespace default <id>`

Set the workspace default used when `--namespace` is omitted. Accepts full or short IDs. Alias
`namespace set-default <id>`.

```bash
kozane namespace default <id>
```

### `kozane namespace delete <id>`

Delete a namespace and its partitions, cards, layers, warps, scope frames, and taskspace
records. Keep scopes and taskspace directories. If needed, promote another namespace to
default. Accepts full or short IDs.

```bash
kozane namespace delete <id>
```

### `kozane partition list`

List partition short IDs and names, marking the default with `(default)`.

```bash
kozane partition list [--namespace <namespaceId>]
```

### `kozane partition add <name>`

Create a partition and print its short ID and name. Names are trimmed, non-empty, and unique
within the namespace.

```bash
kozane partition add <name> [--namespace <namespaceId>]
```

### `kozane partition delete <partitionId>`

Delete a partition and move its cards to the default partition. Refuses to delete the default.
Resolve full or short IDs within the selected namespace.

```bash
kozane partition delete <partitionId> [--namespace <namespaceId>]
```

### `kozane scope add <name>`

Create a cross-namespace scope and print its short ID and name. Names must be non-empty and
unique workspace-wide.

```bash
kozane scope add <name>
```

### `kozane scope list`

List every scope and the namespaces it reaches through cards or taskspaces. Unused scopes
appear as `(unused)` and are visible on every board. `--namespace` limits results to that
board, including unused scopes. Short IDs remain consistent across filtered listings.

```bash
kozane scope list
kozane scope list --namespace <namespaceId>
```

### `kozane scope add-cards <scopeId> <cardIds>`

Add cards to a scope. Cards must belong to the selected namespace. Existing membership is
unchanged. Print the number added and scope short ID.

```bash
kozane scope add-cards <scopeId> <cardIds...> [--namespace <namespaceId>]
kozane scope add-cards e3ee90b 3f9a2c1 72ac1f8
```

### `kozane scope remove-cards <scopeId> <cardIds>`

Remove scope membership without deleting cards. Cards must belong to the selected namespace.
Non-members are unchanged.

```bash
kozane scope remove-cards <scopeId> <cardIds...> [--namespace <namespaceId>]
```

### `kozane scope delete <id>`

Delete a scope workspace-wide by full or short ID. Remove memberships and leave attached
taskspaces unscoped. Keep cards.

```bash
kozane scope delete <id>
```

### `kozane layer list`

List layers bottom to top with short ID, position, card count, and name. Mark the default with
`(default)`.

```bash
kozane layer list [--namespace <namespaceId>]
```

### `kozane layer add <name>`

Create a layer on top and print its short ID, name, and position. Names must be non-empty and
unique within the namespace.

```bash
kozane layer add <name> [--namespace <namespaceId>]
```

### `kozane layer rename <layer> <name>`

Rename a layer. Layer arguments accept an exact name, full ID, or short ID. An exact name wins.

```bash
kozane layer rename <layer> <name> [--namespace <namespaceId>]
kozane layer rename Draft Sketches
```

### `kozane layer move <layer> <direction>`

Move a layer one step `up` or `down`. Moving beyond either end fails.

```bash
kozane layer move <layer> up|down [--namespace <namespaceId>]
kozane layer move Sketches down
```

### `kozane layer delete <layer>`

Delete a layer and move its cards to the default layer. Refuses to delete the default.

```bash
kozane layer delete <layer> [--namespace <namespaceId>]
```

### `kozane card add <content>`

Create a card. Omitted namespace, partition, and layer options use their defaults. IDs may be
full or short, and layers also accept names. Optional scope membership is committed with the
card.

The default type is `text`. Text is trimmed, must be non-empty, and must fit `ui.contentMax`.

Use `--type image` to interpret `<content>` as a local JPEG, PNG, or SVG file path.
Extensions are checked without regard to case. Files must contain between 1 byte
and 10 MiB. The image is copied to `.kozane/assets/images` with a unique filename.
The source file is preserved. Other type values are rejected.
The host records a staging pin before publishing the image and completes it with
the card transaction. Failed card creation retains the pin and uploaded bytes for
review. Cleanup leaves unfinished pins alone.
Image signatures must match the extension. SVG files must have balanced tags and
quoted attributes. Scripts, event handlers, embedded HTML, and external resource links are rejected. Local fragment references are allowed.

```bash
kozane card add <content> [--type text|image] [--namespace <namespaceId>] [--partition <partitionId>]
                          [--scope <scopeId>] [--layer <layer>]
                          [--x <number>] [--y <number>]
```

Create an image card from a local file.

```bash
kozane card add ./photo.png --type image
```

PNG scanline data must fit within 64 MiB after decompression. JPEG validation
checks file structure without decoding pixels. See [image storage](http.md#images)
for shared validation, archival, and deletion rules.

### `kozane card squash [content]`

Split argument or piped text into new cards, trimming segments and skipping empty ones. The
default separator is a period followed by whitespace, `。`, or a blank line. Dots in
`example.com` remain intact. Use `--pattern` for a JavaScript regular expression source.

The cards go into a new inventory in text order. The inventory is named `Squash N`, where N
is one more than the highest such number in the namespace. `--x` and `--y` place the
inventory and default to 0. `kozane inventory take` without `--x` and `--y` puts a card at a
free grid position near the inventory.

Accepts `--namespace`, `--partition`, `--scope`, and `--layer` with the same resolution as
`card add`. Creating the inventory, the cards, and scope membership is atomic. All pieces
share new creation and update timestamps, and each must fit `ui.contentMax`. The command
fails when the pieces do not fit in one inventory.

```bash
kozane card squash "First thought. 第二の考え。 Third thought."
cat foo.txt | kozane card squash
kozane card squash "one | two, three" --pattern '\s*[|,]\s*'
```

Apply the same options to piped text.

```bash
cat foo.txt | kozane card squash --namespace eb155d6 --scope e3ee90b
```

### `kozane card show <cardId>`

Print card text with line breaks preserved. Accepts full or short IDs. `--times` adds `created`,
`updated`, and `gap` values above the text. Without it, output is suitable for redirecting
to a text file. See [Sorting](#sorting) for timestamp rules.

```bash
kozane card show <cardId>
kozane card show 17b86d2
kozane card show 17b86d2 --times
```

### `kozane card layer <cardId> <layer>`

Move a card to a layer in its own namespace, stacking it above existing cards. Resolve the
namespace from the card. Accept full or short card IDs and layer names or IDs. Cross-namespace
layers are refused.

```bash
kozane card layer <cardId> <layer>
kozane card layer 3f9a2c1 Draft
```

### `kozane card edit <cardId> <content>`

Replace card text, preserving position and memberships. Text follows `card add` validation.
Identical text leaves the update timestamp unchanged.
A stored card whose new text reaches cells another card holds moves to the first place it
fits, and the command prints its new slot.

```bash
kozane card edit <cardId> <content>
kozane card edit 3f9a2c1 "Investigate caching, then measure"
```

### `kozane card delete <cardIds>`

Delete cards from one namespace, inferred from the first ID. Dissolve glue groups left with
fewer than two cards. Print the count and short IDs.

When the last card reference to an image is deleted, remove the stored image and
its archived copy only if no upload or recorded history needs them. Recorded
history normally keeps its images. See the
[retention policy](../docs/actions/action-data-retention.md). Failed file
removals are queued for retry. Memory sessions preserve workspace image files.
The original imported source file is unchanged.

```bash
kozane card delete <cardIds...>
kozane card delete 3f9a2c1 72ac1f8
```

### `kozane card move <cardId>`

Move a card with at least one of `--x` or `--y`. Omitted axes stay unchanged. Positions accept
integers or relative offsets such as `current+120` and `current-48`. Clamp to canvas bounds
and print stored coordinates.

```bash
kozane card move <cardId> [--x <position>] [--y <position>]
kozane card move 3f9a2c1 --x 480 --y current+120
```

### `kozane card partition <partitionId> <cardIds>`

Move cards to a partition in their namespace. All cards must share that namespace. Preserve
positions, layers, and scopes.

```bash
kozane card partition <partitionId> <cardIds...>
kozane card partition 72ac1f8 3f9a2c1 e3ee90b
```

### `kozane card namespace <namespaceId> <cardIds>`

Move cards from one source namespace to another. Match partitions and layers by name, creating
missing ones. Leave glue groups and drop direct taskspace links belonging to other namespaces.
Stack moved cards above existing destination cards while preserving their relative order.

```bash
kozane card namespace <namespaceId> <cardIds...>
kozane card namespace eb155d6 3f9a2c1
```

### `kozane card list`

List namespace cards or cards associated with a taskspace. `--taskspace` accepts a directory or
its `.taskspace.json` and cannot combine with `--namespace` or `--partition`.

Without namespace or partition options, a marker in the current directory is used
automatically. Parent directories are not searched for taskspace markers. Scoped taskspaces
list current scope members. Unscoped taskspaces print a notice and list directly associated
cards.

```bash
kozane card list [--namespace <namespaceId>] [--partition <partitionId>] [--sort <key>] [--reverse]
kozane card list --taskspace <path> [--sort <key>] [--reverse]
```

#### Sorting

Use `--sort created` (oldest first), `--sort updated` (least recently edited
first), or `--sort gap` (shortest interval between creation and edit first).
Ties sort by ID. `--reverse` reverses the whole order and requires `--sort`.
Without sorting, order is unspecified.

Sorting adds a column before the text. Creation and update values are ISO timestamps
to the second. Gaps use the largest whole unit, such as `45s`, `12m`, or `5d`.
Only text changes update timestamps. New cards have a zero gap, including squash
results, which share the time of creation. Cards predating timestamp support use
the migration time until edited.

Invalid dates print `invalid` and sort last, or first with `--reverse`.
Unwritten timestamps print as `1970`. Run `doctor` to locate them.
Timestamps are available through the CLI, not the board or static export.

### `kozane card nearest <cardId>`

List cards in the given card's namespace by Euclidean distance. The given card appears first at
`0.00`, with ties ordered by ID. Rows include short ID, partition, position, distance, and
text.

```bash
kozane card nearest <cardId>
kozane card nearest 17b86d2
```

### `kozane card glue <cardIds>`

Group cards from one namespace so they select and move together. By default, only named cards
join, leaving previous groups. `--add` includes every member of the groups touched, allowing
groups to merge.

`--align-list` arranges the final group vertically from the first card, using argument order
and estimated card heights. Coordinates are clamped to canvas bounds. Combines with `--add`.
Print the group ID, card IDs, count, and active options.

```bash
kozane card glue <cardIds...> [--add] [--align-list]
kozane card glue 3f9a2c1 72ac1f8
```

### `kozane card unglue <cardIds>`

Remove cards from glue groups without changing their content or placement. All cards must share
a namespace. Dissolve groups left with fewer than two members. Unglued cards are unchanged.

```bash
kozane card unglue <cardIds...>
```

### `kozane warp list`

List warps in creation order with short ID, number, and position.

```bash
kozane warp list [--namespace <namespaceId>]
```

### `kozane warp add`

Create a saved canvas position. Clamp coordinates to canvas bounds and print the stored
position and short ID. Warps have numbers in creation order, not names.

```bash
kozane warp add [--namespace <namespaceId>] [--x <number>] [--y <number>]
kozane warp add --x 1200 --y 800
```

### `kozane warp delete <warpId>`

Delete a warp by full or short ID within the selected namespace. Later warps are renumbered.

```bash
kozane warp delete <warpId> [--namespace <namespaceId>]
```

### `kozane inventory list`

List inventories in creation order with short ID, name, icon position, and card count.

```bash
kozane inventory list [--namespace <namespaceId>]
```

### `kozane inventory add`

Create an inventory icon at a canvas position. Clamp coordinates to canvas bounds and
print the stored position and short ID. The name is optional.

```bash
kozane inventory add [--namespace <namespaceId>] [--name <name>] --x <number> --y <number>
kozane inventory add --name Later --x 1200 --y 800
```

### `kozane inventory show <inventoryId>`

List the cards in an inventory by slot, with the rows each covers, its column, short card
ID, and the first line of text. Slots count from 0, six to a row. A card covers as many
rows as its text needs.

```bash
kozane inventory show <inventoryId> [--namespace <namespaceId>]
```

### `kozane inventory rename <inventoryId> <name>`

Rename an inventory. An empty name leaves it unnamed.

```bash
kozane inventory rename <inventoryId> <name> [--namespace <namespaceId>]
```

### `kozane inventory delete <inventoryId>`

Delete an inventory. Its cards return to the canvas at the positions they had before they
were stored.

```bash
kozane inventory delete <inventoryId> [--namespace <namespaceId>]
```

### `kozane inventory put <inventoryId> <cardIds>`

Store cards in an inventory of their namespace. Each card goes to the first place it fits,
from `--slot` or from 0. A single card with `--slot` takes that slot, and the cards in the
way swap with it or move to the first place they fit. Stored cards leave their glue groups.

```bash
kozane inventory put <inventoryId> <cardIds...> [--slot <number>]
```

### `kozane inventory take <cardIds>`

Return stored cards to the canvas where they were before they were stored. `--x` and
`--y` place a single card somewhere else instead.

```bash
kozane inventory take <cardIds...> [--x <number> --y <number>]
```

### `kozane inventory repair`

Move stored cards that overlap apart, take stored cards out of glue groups, and put cards with
only one inventory column set back on the canvas, in every inventory of the workspace. A card
stays in its slot if it still fits, and otherwise moves to the first free place after it. A
card's height in the grid comes from its text, so an upgrade that changes the grid layout, or
an imported dump, can leave cards overlapping. Any write to an inventory repairs it first, and
`kozane db import` repairs every inventory after it imports. Run this to clear what `kozane
doctor` reports without waiting for either.

```bash
kozane inventory repair
```

### `kozane tag list`

List namespace tags as a tree with distinct card and file counts. Parent counts include
descendants. Taskspace files are included.

Notices identify incomplete scans and unavailable directories. A path ending in `/` identifies
a directory. Run `kozane taskspace scan --apply --cleanup` to reconcile moved or missing
taskspaces.

Results are cached in `.kozane/tag-index.json` and validated before reuse. See
[Cache behavior](../docs/guides/cache.md) for refresh and cleanup.

```bash
kozane tag list [--namespace <namespaceId>]
```

### `kozane tag show <tag>`

List matching cards and taskspace files, including child tags. Accept tags with or without the
leading colon. `--no-files` lists cards only and skips file scanning.

Card rows include short ID, matched tags, and text. File rows are grouped by taskspace and
include path, line number, matched tags, and line text. Multiple matching tags share one row.
Results are capped at 200 card hits and 200 file hits, with notices when shortened.

```bash
kozane tag show <tag> [--namespace <namespaceId>] [--no-files]
```

### `kozane image uploads`

List unfinished local image upload records by full filename and state. Recorded errors
are included. `--all` also includes completed and abandoned records. The command is read-only.

```sh
kozane image uploads [--all]
```

### `kozane image recover <filename>`

Preview an upload using the full filename from `image uploads` or `doctor`. The output
shows byte length, hash, published and temporary file observations, and whether a card
references the image. The default is read-only.

| Option    | Description                                                               |
| --------- | ------------------------------------------------------------------------- |
| `--apply` | Confirm verified local upload bookkeeping without changing files or cards |

Recovery requires matching published bytes, no temporary file and no recorded filesystem
error. Unsafe paths, symlinks, unreadable or changed files and abandoned uploads are refused.
Applying repeats verification under the installer and cleanup writer lock. A pending
upload becomes installed. If a card already references the image, the upload becomes
completed. An unreferenced installed upload keeps its pin for 24 hours after installation. Repeated confirmation makes
no changes. Historical completed records do not require the file to remain present.

The command returns the verified URL. Create an image card from it with
`kozane card add "kozane-image:/api/images/<filename>"`. Recovery never recreates,
copies, renames or removes files. Interrupted temporary-only or ambiguous publication
requires manual review. Failed database confirmation retains pending evidence.

Recovery verifies the final receipt and card-reference presence after database
triggers finish. It rechecks matching published bytes and absence of a temporary
file before commit. Changed publication rolls back database changes and keeps the
prior pin and current disk state for review without repeating installation.

### `kozane image abandon <filename>`

Preview release of a reviewed image upload pin. The default is read-only.

| Option              | Description                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `--reason <reason>` | Required reason of 1–1000 characters without NUL, trimmed before recording. Malformed Unicode is refused |
| `--apply`           | Release only this upload pin and retain its evidence and decision                                        |

Applying records an abandonment time and reason while preserving intent, errors and
installation evidence. It changes no files or card references and does not run cleanup.
Live references still protect the bytes. Completed uploads cannot be abandoned.
Repeating the same decision is idempotent. Another reason cannot replace it. Applying
shares the installation writer lock and may refuse during contention without retrying
callbacks. A failed statement or commit leaves the pin intact.

Abandonment verifies the final reason, decision time, retained metadata and
card-reference presence after database triggers finish. Changed evidence rolls
back the decision and triggered database changes together, preserving the prior
pin and files.

Unreferenced abandoned files become normal cleanup candidates. Regular temporary
files belonging to abandoned uploads are collected after 24 hours. Queued deletion
can remove published and temporary files after all references and upload pins are gone.
`doctor --fix` never applies recovery or abandonment.

### `kozane db status`

Report migration status and exit 0 only when current.

| Status    | Meaning                                         |
| --------- | ----------------------------------------------- |
| `current` | All journal migrations applied                  |
| `pending` | Run `kozane db migrate`                         |
| `missing` | Database file absent                            |
| `gapped`  | An older migration is missing, restore a backup |
| `unknown` | Migration metadata unreadable                   |

```bash
kozane db status
```

### `kozane db migrate`

Back up to `.kozane/backups/`, apply pending migrations, and report status. No changes when
already current. Refuses missing, unknown, or gapped databases and refuses while the workspace
server runs. Also refuses a `.kozane` directory or `kozane.db` file that is a symlink, before
creating a backup. The error names the symlink, its target and the repair.

When the first start after an upgrade is interrupted, the workspace can still be read, but
writes are refused. This command resumes that preparation, also when the migrations are
already current. A blocked write first waits up to five seconds, in case another Kozane
process is still preparing the workspace.

```bash
kozane db migrate
```

### `kozane db export [file]`

Export database data as JSON to a file or stdout. Requires current migrations. `--compact`
removes formatting. Writes format version 17, including local filesystem operations,
image upload staging, manifest owners and checkpoint descriptor records. Import
accepts versions 7 through 17. Image bytes are not included. Back up `.kozane/assets/images` separately.
Prints a warning to stderr when the file exceeds the limits of `kozane db import`.

Older formats use `project` and `bundle` tables and are refused. Import them with Kozane 0.10
or earlier, then migrate.

```bash
kozane db export [file] [--compact]
```

### `kozane db import <file>`

Import an exported JSON file. Requires current migrations and `--force` when the database is
non-empty. Back up first, validate foreign keys before writing, and print per-table counts.

Imported taskspaces are attached to the directories recorded in the file. Existing attachments on
this device are kept. An incoming one is skipped when its taskspace already has a local record or
when another taskspace uses the same path. The output counts attached and ignored rows.

Taskspace paths must stay inside the workspace. Taskspaces with absolute paths are refused
unless `--allow-absolute-paths` is passed, because the board reads and writes files in those
directories.

Cards whose image file is missing are imported, and a warning names the images.

Rows exceeding text, canvas, or name limits are imported with warnings so backups from
different settings remain restorable. Shorten oversized text, move out-of-bounds cards, or
adjust settings before editing. `kozane doctor` reports these rows afterward. Stored cards
that overlap are moved apart after the import, as `kozane inventory repair` does.

```bash
kozane db import <file> [--force] [--allow-absolute-paths]
```

### `kozane db restore [file]`

Restore a database backup. Without a file, list `.kozane/backups/` and use the latest. First
attempt to back up the current database, skipping that backup if corruption prevents it.

```bash
kozane db restore [file]
```

### `kozane db recovery inspect <expectations>`

Verify a staged recovery destination from independently retained expectations.
Read the persistent `.kozane/kozane.db`, including while a memory server runs.
Verify staged artifacts, retained image bytes and committed SQL progress without
running migrations or changing records and files. The source workspace can be offline.

```sh
kozane db recovery inspect ./trusted-recovery-expectations.json
kozane db recovery inspect ./trusted-recovery-expectations.json --json
```

Retain the expectations file independently of the staged artifacts. Supply a
regular UTF-8 JSON file of at most 1,048,576 bytes with exactly these fields.

| Field                                           | Value                                                         |
| ----------------------------------------------- | ------------------------------------------------------------- |
| `version`                                       | `1`                                                           |
| `checkpoint`                                    | Independently trusted complete recovery bundle descriptor     |
| `expected`                                      | Originating local recovery identity                           |
| `destinationExpected`                           | Independently chosen receiving identity                       |
| `mode`                                          | `complete` or `shared-only`                                   |
| `localMaxBytes`, `sharedMaxBytes`               | Positive safe integer limits for local and shared payloads    |
| `executionMaxBytes`, `actionMaxBytes`           | Positive safe integer limits for executions and originals     |
| `actionArchiveMaxBytes`, `runArchiveMaxBytes`   | Positive safe integer limits for retained history             |
| `assetMaxBytes`, `runAssetMaxBytes`, `maxBytes` | Positive safe integer limits for both manifests and the index |

Identities use `workspaceId`, `deviceId`, `epochId`, `checkpointId` and `schemaId`.
Complete mode requires identical originating and receiving identities. Shared-only
mode permits a different receiving device while retaining the other fields.
The bundle's originating identity must match `expected`.

Exit 0 for any verified phase, including an incomplete activation workflow. Print
the phase, mode, receiving identity, baseline ID and applied effect-set count.
`--json` returns those fields as `phase`, `mode`, `destinationIdentity`,
`baselineId` and `effectSetCount`. It omits application rows and payload contents.
Exit 1 on invalid expectations, missing or unsafe paths, unsupported migration
state, conflicting SQL records, temporary payload evidence or failed byte checks.

The phase is `staged`, `history`, `materialization`, `blocked` or `active`.
An active destination reports its current selection count after later capture.
See [recovery activation](../docs/recovery/recovery-epoch-activation.md) for the host activation
workflow and the meaning of each phase.

### `kozane db recovery history <expectations> <rootId>`

Inspect a canonical root's retained history and current selection using the same
version 1 [expectations file](#kozane-db-recovery-inspect-expectations) as recovery
inspection. Use the exact original root ID. Child IDs are refused.

```sh
kozane db recovery history ./trusted-recovery-expectations.json repair-root
kozane db recovery history ./trusted-recovery-expectations.json repair-root --json
```

Verify staged recovery progress and read canonical history in one SQL snapshot
against the persistent `.kozane/kozane.db`. The source can be offline. The command
performs no migrations, validation database allocation or writes. Artifact and
image verification and destination identity checks match recovery inspection.

Exit 0 for verified retained or absent history. Exit 1 for invalid root IDs,
child IDs, malformed history or failed recovery verification. Absence is an
observation of this snapshot and does not authorize automatic retry. Retained
history can include archived roots or superseded runs that are not selected.
Neither result is a hub acceptance receipt or a comparison with a proposed retry
payload.

Print compact progress and root metadata with retained set summaries and selected
set IDs. `--json` includes the recovery inspection fields and the following fields.

- `rootId` and `status`, which is `retained` or `absent`.
- `root`, which is null when absent. Otherwise it contains `kind`,
  `contractVersion`, `deviceId`, `epochId`, `hlc`, the exact decimal string
  `sequence` and `actionCount`, including the root.
- `effectSets`, sorted by ID. Each entry has `id`, `source`, `executionCount` and
  `effectCount` for a completed retained run.
- `selectedEffectSets`, in materialization order. Each entry has `id` and its
  zero-based `ordinal` in the destination's full selection.

Before activation, selection comes from the verified staged bundle and may name
sets whose history has not yet been installed. After activation, it comes from
the current durable applied list, including later captures. Action inputs,
generated bindings, effects, row contents and projections are omitted.

### `kozane db recovery origin <expectations> <originExpectations>`

Match an original canonical request using the same version 1
[recovery expectations](#kozane-db-recovery-inspect-expectations) and a separate
origin expectations file. Retain the original request independently when arranging
the capture attempt. Use its complete bindings, including unused allocations.

```sh
kozane db recovery origin ./trusted-recovery-expectations.json ./trusted-origin.json
kozane db recovery origin ./trusted-recovery-expectations.json ./trusted-origin.json --json
```

The origin file must be a regular non-symlink UTF-8 JSON file of 1 to 1048576 bytes
with exactly `version`, `capture`, `invocation` and `generated`. Set `version` to 1.
`capture` has exactly `id`, `source`, `deviceId`, `epochId`, `hlc` and
`schemaVersion`. Its `id` is the original effect-set ID, `source` is `origin` and
`schemaVersion` is the current bundled numeric schema index. Use the original
capturing device even when shared-only recovery uses another receiving device.

`invocation` has exactly `id`, `kind`, `contractVersion` and `input`. Supply the
original root ID, registered kind, numeric contract version and full original
input. `generated` is the complete original root binding map. It is empty for a
standalone inventory repair. See
[origin request inspection](../docs/actions/action-history-storage.md#match-a-retained-origin-request)
for an example and matching rules. Extra fields and malformed requests are refused.

Verify recovery progress and match retained origin history in one SQL snapshot
against the persistent `.kozane/kozane.db`. Both expectations files and the
workspace and database identities remain bound through the command. Replacing
either expectations file, even with matching bytes, causes refusal if observed.
The source can be offline. The command
performs no writes, migrations or validation database allocation.

Exit 0 for a matching recorded origin or unused root and effect-set IDs. Exit 1
for request or binding mismatches, reused effect-set IDs, child IDs, malformed
history or failed recovery verification. Successful absence describes only this
snapshot and does not authorize automatic retry.

Print the same compact metadata as
[history inspection](#kozane-db-recovery-history-expectations-rootid).
`--json` uses `status: "recorded"` or `status: "absent"` and adds
`originEffectSetId`. Retained later runs and the current selection remain separate
from the matched origin. Inputs, generated bindings and row contents are omitted.
No handler reply or hub acceptance receipt is recovered. Additional images needed
by later captures still require host verification.

### `kozane db recovery activate <expectations>`

Activate canonical capture in an independently trusted staged destination. Use
the same version 1 [expectations file](#kozane-db-recovery-inspect-expectations) as
inspection. `--apply` is required. The source workspace can be offline.

```sh
kozane db recovery activate ./trusted-recovery-expectations.json --apply
kozane db recovery activate ./trusted-recovery-expectations.json --apply --json
```

Restore canonical history, install initial bookkeeping, block direct writes and
activate canonical capture through separately committed phases. The persistent
`.kozane/kozane.db` must already have the bundled schema and complete migration
history. The command creates isolated temporary validation databases and removes
them on normal completion or refusal. It never migrates the destination.

Exit 0 after complete activation or a matching active retry. Exit 1 for a missing
`--apply` flag or refused verification. A later failure preserves earlier phase
commits. Inspect the destination and retry with reviewed trusted expectations.
Matching retries preserve earlier observations, sequence counters and later
captured work. Changed expectations or destination identities cause refusal,
including before each phase commits.

Print the same compact progress fields as inspection. `--json` also reports
`changed`, `historyChanged`, `materializationChanged`, `writeBlockChanged` and
`activationChanged`. An already active matching retry reports all five as false.

Activation admits canonical captured writes. Direct SQL and application routes
that do not use capture remain blocked.

### `kozane taskspace list`

List database records as short ID, name, namespace, scope, and path. Does not inspect disk.
`--namespace` limits results to that board, including unassigned taskspaces. Short IDs remain
consistent across filtered listings. A dash means no namespace or scope.

```bash
kozane taskspace list
kozane taskspace list --namespace <namespaceId>
```

### `kozane taskspace scan`

Scan `taskspace.searchRoots` for `.taskspace.json` markers and compare them with database
records. Default is a dry run.

With `--apply`, update moved paths and matched records' last-seen times. Add `--reattach` to
insert orphan records and `--cleanup` to delete records whose markers are missing. Both require
`--apply`. If duplicate markers share an ID, the last directory found wins. Directories found
through a symlink are compared and recorded at their real path.

A reattached taskspace joins the namespace its marker names. When that namespace has been
deleted, it joins the workspace default instead, and the marker is updated to match.
`--namespace <id>` puts every reattached taskspace in that namespace instead. The directory
stays where it is.

If an orphan cannot be reattached, the command reports it and skips it. It reattaches
the remaining orphans, then exits 1. This can happen when the marker names a deleted
namespace and no default namespace is available. A marker without a namespace stays
unassigned unless `--namespace` is given.

```bash
kozane taskspace scan [--apply] [--reattach [--namespace <namespaceId>]] [--cleanup]
```

| Flag               | Description                                                                     |
| ------------------ | ------------------------------------------------------------------------------- |
| `--apply`          | Write changes to the database (required by `--reattach` and `--cleanup`)        |
| `--reattach`       | Re-link orphan taskspaces found on disk but missing from DB (needs `--apply`)   |
| `--cleanup`        | Delete DB records for taskspaces whose marker file is missing (needs `--apply`) |
| `--namespace <id>` | Namespace for reattached taskspaces (needs `--reattach`)                        |

### `kozane taskspace recover <operationId>`

Inspect a local filesystem operation using the full operation ID printed by
`kozane doctor`. The default is read-only. The output identifies the taskspace, stored
path and whether the operation can be confirmed. Completed mutation previews also
show the action and any destination or new label. File previews include the action
and any intended content hash or destination.

| Option    | Description                                                             |
| --------- | ----------------------------------------------------------------------- |
| `--apply` | Finish verified database changes and confirm the journal entry together |

An apply call captures journal identity, intent, creation time, state and recorded
error before waiting for this taskspace's earlier work. It verifies that evidence
before inspecting disk or publishing changes. Changed evidence preserves current
state and requires another inspection. A confirmed receipt reset to pending while
the call waits is refused. An identical concurrent confirmation returns an already
confirmed result, including when claim confirmation clears the reviewed error.

Claim confirmation requires the exact intended marker bytes, an existing shared taskspace in
the recorded namespace and no conflicting attachment. It refuses missing or changed
markers, unsafe paths, symlinks, invalid intent and absent or reassigned taskspaces.
It records the current local observation time and preserves shared timestamps.
Applying rechecks the inspected intent and the final journal receipt and attachment.
Changed evidence rolls back confirmation and local publication together.
An already confirmed operation makes no changes.

Directory mutation confirmation requires unchanged shared fields and attachment from the recorded
snapshot and an existing invoking namespace. A move or layout operation requires the
recorded marker and directory identity at the destination only. Removal requires an
absent source. Applying a move commits its recorded label and local path. Layout
recovery changes only the local path. Removal deletes the shared taskspace, clears
card links and retains local metadata. Confirmation commits atomically with these
changes and preserves creation and local observation timestamps.

Before committing directory recovery, verify the final journal receipt, namespace,
shared record, attachment and disk outcome after database triggers finish. Removal
also requires the shared identity and card links to be absent. Changed evidence
rolls back database changes and leaves completed disk work in place. Retained local
observations preserve their SQL storage class and value, including large integers.

File confirmation requires a taskspace visible in the recorded namespace and a valid
current attachment. The requested path must resolve to the exact recorded affected
path and path kind. Creates and saves require matching content hashes. Directory
creation requires a directory. Renames require only the destination to exist, and
removal requires the recorded entry to be absent. Unsafe paths and symbolic links
are refused. Existing absolute attachments are supported.

Review disk state before confirming file tracking. These checks establish the current
outcome and do not prove which process produced it. File intents do not retain entry
identity or directory contents. Applying changes only the journal entry, preserving
all shared rows, attachments and timestamps. Failed confirmation retains pending
evidence, and repeated confirmation makes no changes.

File recovery verifies the final journal receipt, visibility, attachment and disk
state after database triggers finish. Changed evidence rolls back confirmation
without restoring earlier file bytes. Eligibility checks support shared and local
observation timestamps outside JavaScript's safe integer range.

Unsafe or ambiguous disk states, recorded filesystem errors and abandoned operations
are refused. Directory mutations also refuse changed taskspace snapshots. Inspect
blocked operations and preserve their evidence for manual recovery. The command never repeats filesystem
work or rewrites markers. `doctor --fix` does not confirm operations. Run it after
layout confirmation to finish any pending configuration update.

### `kozane taskspace abandon <operationId>`

Preview abandonment of a reviewed pending local filesystem operation. Use the full
operation ID printed by `doctor`. Finish reviewing disk state and any running work before
applying this decision.

| Option              | Description                                                                          |
| ------------------- | ------------------------------------------------------------------------------------ |
| `--reason <reason>` | Required reason of 1–1000 characters, without NUL. Surrounding whitespace is removed |
| `--apply`           | Mark abandoned and retain the reason, timestamp, original intent and error           |

The default is read-only. Abandonment leaves files, shared rows and attachments unchanged.
It does not complete, retry, reverse or cancel filesystem work. Confirmed operations are
refused. Repeating the same abandonment reason makes no changes. A different reason for an
already abandoned operation is refused.

Applying refuses evidence changed while waiting for the taskspace queue. Before
commit, verify the final abandonment state, reason, timestamp and original intent
and error after database triggers finish. Changed evidence aborts this decision.
Earlier committed evidence remains available for review.

### `kozane taskspace attach <taskspaceId>`

Attach a directory on this device to an existing shared taskspace. Accept a full or
unambiguous short taskspace ID. The taskspace must belong to an existing namespace
and have no directory attachment or pending local operation.

| Option                      | Required | Description                                                                                                                                                   |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dir <path>`              | Yes      | Directory to create or adopt. Resolve relative paths from the current directory. Store paths inside the workspace as relative and external paths as absolute. |
| `--namespace <namespaceId>` | No       | Require this full or unambiguous short namespace ID. Defaults to the taskspace's namespace.                                                                   |

An existing target must be an unmarked directory. Existing markers are refused.
Symlinks in the path are followed, and the real directory is recorded. The marker leaves the directory user-owned even when this command creates
it. Shared identity, placement, label, scope and timestamps stay unchanged.

The command commits a local claim intent before touching disk, then confirms the
attachment and local observation time together. An interrupted claim retains its
shared identity and recovery evidence. Inspect the printed operation ID with
`kozane taskspace recover <operationId>`. Confirm matching completed work with
`--apply`, which changes no files. See
[local filesystem operation records](../docs/filesystem/local-file-operations.md).

Before committing attachment, recheck the namespace, path, path kind, observation
and marker after confirmation triggers finish. Changed publication rolls back
database changes while keeping the completed directory claim and pending intent.

### `kozane taskspace create <name>`

Create a database record, target directory, and `.taskspace.json` identity marker. Require
either `--scope` or `--no-scope`.

Without `--dir`, use `<workspaceRoot>/<taskspace.defaultDir>/<namespace>/<name>`, where
`<namespace>` is the owning namespace's name. With the defaults, that is
`<workspaceRoot>/taskspaces/<namespace>/<name>`. Set `taskspace.namespaceDirs` to `false` to
leave out the namespace folder.

`namespaceDirs` defaults to `true` when omitted. Existing directories stay where they
are. A legacy `"defaultDir": "."` config requires the
[layout fix](#old-taskspace-layout) before browser startup. Set `"namespaceDirs": false`
to retain the old layout.

Namespace folder names use Unicode NFC form. Characters not
allowed in file names (`/ \ : * ? " < > |` and control characters) become `-`. Leading dots
and trailing dots and spaces are dropped. Each run of spaces inside the name becomes one `-`,
so `My Project` becomes `My-Project`. Names are limited to 60 visible characters and 221 UTF-8
bytes, leaving room for an ID suffix within 255 bytes. A name Windows
reserves, such as `CON` or `con.txt`, gets a `-` after its base name, giving `CON-` or `con-.txt`. A
name with nothing left uses the namespace ID. When two namespaces would get the same folder,
ignoring case, the oldest keeps it and the others get their short ID added, such as
`work-5c3d9e1`.

Folder names are calculated from the current namespaces each time. Renaming a namespace, or
deleting the older of two whose names clashed, changes the folder that later taskspaces go
in. Directories made in the old folder are not moved. They keep working, but rename and
delete from the browser leave them on disk.

Set `taskspace.namespacePaths` to choose directories for individual namespaces. Each
entry puts new taskspaces at `<configured path>/<name>`, overriding `defaultDir` and
`namespaceDirs` for that namespace. Paths may be workspace-relative or absolute.
The CLI supports external paths. The browser requires paths inside the workspace.

Use full namespace IDs or the 7 to 12 character short IDs printed by
`kozane namespace list` as keys. Other ID lengths are refused. The longest matching
key wins. If that key matches multiple namespaces, creation fails and names the full
ID to use instead. `kozane doctor` fails for keys matching zero or multiple namespaces.

```json
"namespacePaths": {
  "aa414b7": "clients/acme",
  "5c3d9e1": "/srv/shared/kozane"
}
```

Without `--dir`, the taskspace name must be one path segment, contain no `/`, `\`, or NUL, not start
with a dot, and not start or end with whitespace.
With `--dir`, the name is only a label. Symlinks in the path are followed, and the real
directory is recorded. Store internal paths relative to the workspace and
external paths as absolute.

Without `--dir`, the create is refused when the target would sit inside another taskspace's
directory, such as a taskspace made with `namespaceDirs` off whose name matches a namespace
folder, since deleting that taskspace would delete the new one too. Inside the workspace this
is decided by the `.taskspace.json` markers on disk. For a target outside it, such as with an
absolute `defaultDir`, it is decided by the taskspace records. It is also refused when a
parent folder inside the workspace is a symlink that leads outside it or nowhere.
With `--dir`, a target inside another taskspace is permitted and prints a warning.
Kozane then never moves or deletes the outer directory, because it holds another taskspace.

Claim confirmation requires the intended marker bytes through a path without
symbolic links and unchanged shared creation fields. A failed claim compensates
shared creation only while the original record and journal evidence remain
unchanged and no local metadata or linked cards have appeared. Confirmation or
compensation failures report that recovery is needed. Run `kozane doctor` before
creating again. See [local filesystem operation records](../docs/filesystem/local-file-operations.md).

```bash
kozane taskspace create <name> [--scope <scopeId>] [--no-scope]
                              [--namespace <namespaceId>] [--dir <path>]
```

| Flag                | Description                                                |
| ------------------- | ---------------------------------------------------------- |
| `--scope <scopeId>` | Attach taskspace to an existing scope                      |
| `--no-scope`        | Create without a scope (mutually exclusive with `--scope`) |
| `--namespace <id>`  | Owning namespace (defaults to the workspace default)       |
| `--dir <path>`      | Target directory (default: see above)                      |

## Config file

Edit `.kozane/config.json` with `kozane config open`, or edit it by hand and run
`kozane doctor config`.
Only `name` and `taskspace.searchRoots` are required.
Other keys fall back to built-in defaults individually.

```json
{
  "name": "my-namespace",
  "server": {
    "host": "127.0.0.1",
    "port": 17173
  },
  "taskspace": {
    "defaultDir": "taskspaces",
    "namespaceDirs": true,
    "namespacePaths": {},
    "searchRoots": ["."]
  },
  "ui": {
    "defaultFontSize": 11.5,
    "defaultFontFamily": "monospace",
    "defaultCardWidth": 210,
    "newCardPlacement": "vertical-list",
    "defaultZoom": 1,
    "zoomStep": 0.05,
    "leftPanelWidth": 216,
    "defaultShowFooter": false,
    "defaultShowSidePanel": false,
    "defaultShowWarps": true,
    "showZoomControl": true,
    "showLayerControl": true,
    "showScopeControl": true,
    "showSidePanelToggle": true,
    "editorVimMode": false,
    "editorAutoSave": true,
    "warpMarkerSize": 20,
    "toggleFootersShortcut": "f",
    "togglePanelsShortcut": "b",
    "focusCardInputShortcut": "i",
    "clearSelectionShortcut": "Escape",
    "copyCardIdShortcut": "c",
    "bringCardToFrontShortcut": "]",
    "sendCardToBackShortcut": "[",
    "glueCardsShortcut": "g",
    "unglueCardShortcut": "u",
    "moveCardsShortcut": "m",
    "resizeCardShortcut": "r",
    "squashCardShortcut": "s",
    "deleteCardsShortcut": "Delete",
    "openFilePaletteShortcut": "e",
    "openFileBrowserShortcut": "o",
    "setWarpShortcut": "a",
    "toggleWarpsShortcut": "A",
    "removeWarpShortcut": "x",
    "addInventoryShortcut": "v",
    "canvasWidth": 5600,
    "canvasHeight": 4000,
    "contentMax": 200000
  }
}
```

- `newCardPlacement` accepts `vertical-list` or a four-column `grid`.
- Shortcuts match one `event.key`. `A` means Shift+A. Arrow keys are reserved
  for warps. Invalid bindings fall back to defaults. Duplicate bindings run both
  actions and produce a config warning.
- `defaultCardWidth` applies to cards without individual widths. Both widths
  range from 40 to 1200 pixels.
- `canvasWidth` and `canvasHeight` bound stored card and warp coordinates.
  Commands clamp positions and report the stored values.
- `contentMax` ranges from 100 to 1000000 UTF-16 code units. Each squash segment
  is checked separately. Raising it increases live-sync payload size.
- The HTTP body limit allows the larger of `contentMax` and the 16 MiB editor file limit at startup, including JSON escaping. Override with
  `BODY_SIZE_LIMIT`, using values such as `512K` or `2M`.

## Taskspace marker

Each taskspace directory has a `.taskspace.json` identity marker with full UUIDs.
Moving the directory preserves identity. Run `kozane taskspace scan --apply`
to update its recorded path.

```json
{
  "kind": "kozane.taskspace",
  "version": 2,
  "taskspaceId": "019dddef-87e3-7127-b5c9-0d5878bbf826",
  "namespaceId": "019dddef-87e3-7000-ac4d-aa414b7e75d7",
  "ownsDirectory": true
}
```

`ownsDirectory` is present only when Kozane created the directory in
`taskspace.defaultDir` or a `taskspace.namespacePaths` directory, either from the browser
or with `taskspace create` without `--dir`. The browser renames and deletes these
directories only while they remain in a managed location and contain no other taskspace.
See the [HTTP reference](http.md#patch-namespaceidapitaskspacestaskspaceidlabel) for the conditions.
