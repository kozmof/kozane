# Browser UI handbook

Start by adding cards. Use other structures only when you need them.
For installation and remote access, see the [README](../../README.md).

## Opening a workspace

Run `kozane open` to start the server and open the browser at
`http://127.0.0.1:17173` by default. Choose a namespace to open its canvas.
The default namespace is marked "Default".

The browser tab shows the workspace name on the namespace list and the namespace
name on its canvas. To rename the workspace, edit `name` in `.kozane/config.json`.
The change shows on the next page load. A blank or missing `name` falls back to
the workspace folder name.

To create a namespace, enter a name below the list and click `+`. It starts with
the "General" partition and "Base" layer. The back arrow in the left panel
returns to the namespace list.

## Creating cards

The composer sits at the bottom of the canvas.

1. Click the input or press `i`, which also clears the current selection.
2. Type your text.
3. Press `Enter` to create a card. Use `Shift+Enter` for a line break and `Esc`
   to leave the input.

Cards appear near the center of the view and stack downward. New cards use the
selected layer, partition, and scope, if any.

### Image cards

Select Image in the card type list beside the partition list. Drop a JPEG, PNG, or
SVG into the white drop area, or use Choose file below it on the right. Uploading
the file creates the card automatically. There is no separate submit button.

Files must contain between 1 byte and 10 MiB. PNG validation also limits
decompressed scanline data to 64 MiB. See [image validation and storage](../../spec/http.md#images)
for format restrictions.

Resize an image card with the same right-edge handle as a text card. Its height
follows the image’s aspect ratio. Double-click an image card to choose a replacement.

Deleting a card does not normally remove its image file. Recorded history keeps
the images it needs, as the
[retention policy](../actions/action-data-retention.md) explains. Memory
sessions preserve workspace image files. Keep image files with your workspace
backups.

## Editing a card

Double-click a text card to edit its text or partition in the composer.
Press `Enter` to save or `Esc` to cancel.

## Moving around the canvas

- Pan by dragging empty canvas.
- Zoom with `Ctrl` or `Cmd` and scroll, or use the bottom-right `−` and `+`
  buttons. The range is 25% to 200%.

## Selecting cards

- Click a card to select it, or click it again to clear the selection.
- Shift-click to add or remove cards.
- Shift-drag on empty canvas to select every card the rectangle touches.
- Click empty canvas or press `Esc` to clear the selection.

Selecting a glued card selects its group. The first selected card is the primary
card, used by actions such as "Unglue this".

## Acting on a selection

Selecting cards turns the composer into an action bar. Shortcuts work when you
are not typing in a text field.

| Action             | Key                | Availability               |
| ------------------ | ------------------ | -------------------------- |
| Change partition   | Partition dropdown | Any selection              |
| Copy card ID       | `c`                | One card                   |
| Bring to front     | `]`                | One card                   |
| Send to back       | `[`                | One card                   |
| Glue or Unglue all | `g`                | Two or more cards          |
| Unglue this        | `u`                | Primary card is glued      |
| Move to namespace  | `m`                | Another namespace exists   |
| Resize             | `r`                | One card                   |
| Squash             | `s`                | One card whose text splits |
| Edit a file        | `e`                | Any selection              |
| Delete             | `Delete`           | Any selection              |
| Clear selection    | `Esc`              | Any selection              |

"Move to namespace" opens a picker and moves all selected cards to your choice.

## Arranging cards

Drag a card to move it. Glued groups and selected cards move together.
Positions snap to a 24-pixel grid. "Bring to front" and "Send to back" change
stacking order within the card's layer.

Changes save automatically. If saving fails, an error banner appears and the
affected cards return to their previous positions.

Text that could not be saved returns to the composer. If you have moved on to another
card or draft, the composer offers it above the input instead. Press "Restore text" to
put it back or "Discard text" to drop it. A draft you have open is kept in its place.
An uploaded image whose card could not be saved offers "Save again" instead.

Failed cards stay with the namespace they were written in. Elsewhere the composer names
that namespace, and you open it to restore them. They are kept until you close or reload
the page.

## Resizing a card

Select one card and press `r`, then drag its right-edge handle. Widths snap to
the grid and range from 40 to 1200 pixels. Press `r` again, click "Done resizing",
or clear the selection to finish.

Unresized cards follow `ui.defaultCardWidth`, which defaults to 210 pixels.
Resizing a glued card changes only that card.

## Squashing a card into its pieces

Select a card and press `s` to split it on periods followed by whitespace,
`。`, or blank lines. Dots inside URLs such as `example.com` stay intact.
"Squash" is disabled when there is nothing to split, or when the card is
stored in an inventory. Take it out first.

The pieces replace the original card in a new inventory placed where the card
was. The inventory opens with the pieces in text order. Each new inventory is
named "Squash 1", "Squash 2", and so on.

The pieces inherit the card's partition, layer, width, and scopes, but start with
new histories and no glue group. Removing the inventory puts the pieces on the
canvas near where the card was.

## Gluing cards

Select two or more cards and press `g` to make them select and move as a group.
Press `g` again to unglue the group, or `u` to remove only the primary card.
A link icon in the footer marks glued cards.

## Layout

The left panel holds partitions. It is hidden by default. Use the top-right
panel button or press `b` to show or hide it. It opens over the board's left
edge, so the canvas stays where it is. Open inventories move aside to stay clear
of it. Scopes, taskspaces, and their
files live in the [file browser](#the-file-browser), opened with `o`.

Press `f` to toggle card footers, which show the partition, glue icon, and
`taskspace` badge when applicable.

## Partitions

Every card has a partition. The left panel lists partitions.

- Filter by clicking a partition. Choose "All cards" to clear the filter.
- Create one by entering a name at the bottom and pressing `Enter` or `+`.
- Rename any partition, including General, with the edit icon shown when its row is hovered or focused.
  Double-clicking its name or focusing its row and pressing `F2` also opens the field. Press `Enter` to save or `Esc` to cancel. Renaming the default partition
  preserves its default status.
- Delete one by hovering its row and clicking `×`. Its cards move to the default
  partition, which cannot be deleted.

## Layers

Each card belongs to one layer. Open the layers popover beside the panel toggle
at the top right. Click the button to keep it open.

- Select a layer by clicking its row. New cards use it, and the choice is remembered.
- Create one by entering a name and pressing `Enter` or `+`.
- Rename one by double-clicking it or focusing its row and pressing `F2`.
  Press `Enter` to save or `Esc` to cancel.
- Reorder layers by dragging rows, or focus a row's grip and use `↑` and `↓`.
- Delete one with its hover `×`. Its cards move to the default layer, which
  cannot be deleted.

The selected layer appears above the others. Dimmed cards remain editable.
To move existing cards to another layer, select them and use the layer control
beside the composer's partition picker.

## Scopes

Scopes group cards across namespaces. A board shows scopes used by its cards or
taskspaces, plus scopes not yet used anywhere.

- Focus a scope from the top-right scope icon to highlight its cards. New cards
  join the focused scope.
- Create, rename, and delete scopes in the [file browser](#the-file-browser).
  A new name shows on every board. Deleting a scope removes it from this board.
  Its cards are kept and leave the scope. The scope is deleted workspace-wide
  only when no cards, taskspaces, or frames refer to it.
- Add selected cards to a scope with a frame, or with "Link" in
  [Edit a file](#opening-a-file-from-a-selection).

### Scope areas

A scope area is a named frame on the canvas. A scope can have several frames
on each board.

- Add a frame by Alt-dragging on the canvas, then choosing or naming a scope.
  Press `Esc` to cancel. Overlapping cards join the scope.
- Move a frame by dragging its tab. Its cards travel with it.
- Resize it with the corner handle.
- Remove it with the `×` beside its tab. Removing a frame keeps its cards in
  the scope and leaves other frames intact.

Crossing into a frame adds a card to the scope. Crossing out removes it only
when it is outside every frame of that scope. Moving or resizing a frame also
updates membership. Cards linked without a frame can remain outside all frames
without losing membership until they cross a frame edge.

Frames belong to individual boards and stay visible across layers.

#### Files on a frame

A framed scope's taskspaces appear as file and folder icons below the frame.
Click a file to edit it, or a folder to browse it. Use `‹ back` to go up.
Each frame remembers its own folder.

Icons show at most two rows. Use the file browser for the full listing or to
refresh it. Symbolic links cannot be opened.

## Taskspaces

A taskspace has a label, a scope and an optional local directory. Browse, create, rename,
and delete taskspaces in the [file browser](#the-file-browser).

A board shows this namespace's taskspaces and those with no namespace.
For workspace-wide listing and disk management, see the
[CLI specification](../../spec/cli.md).

### Browsing a taskspace

Dotfiles and dot-directories are hidden, and symbolic links cannot be opened.
Listings stop at 500 entries and show a notice when shortened.

Disk changes do not refresh automatically. Use `⟳` in the file browser's Files
column to refresh a taskspace's tree and frame icons.

### Opening a file from a selection

Select cards and press `e` to open "Edit a file". The panel lists the board's
scopes, taskspaces, and files. Click a file to edit it. Click scope or taskspace
names to fold their trees.

A scope shows "Linked" when it contains every selected card. Use its link
button to add any remaining cards without clearing the selection.

To create a scope, taskspace, and file together, fill in the three fields at the
bottom. `Enter` advances through them and creates everything from the File field.
The selected cards join the new scope, and the empty file opens in the editor.
Scope names must be unique workspace-wide, and the taskspace directory name must
be available. Errors appear in the panel.

Press `Esc` or click outside to close.

### The file browser

Press `o` with no cards selected to open the file browser. It shows three
columns: scopes, the selected scope's taskspaces, and the selected taskspace's
files and folders. It opens on the file in the editor, if one is open, and
otherwise on the focused scope.

Click a scope or taskspace to select it, click a folder to expand it, and click
a file to open it in the editor. Taskspaces with no scope appear under "No scope".

| Action                      | Control                                              |
| --------------------------- | ---------------------------------------------------- |
| Move within a column        | `↑` / `↓`                                            |
| Move to the next column     | `←` / `→`                                            |
| Create a scope or taskspace | The column's `+`                                     |
| Create a file or folder     | The Files column's buttons, or a folder's hover ones |
| Rename                      | A row's pencil button                                |
| Delete                      | A row's bin button                                   |
| Refresh from disk           | The Files column's `⟳`                               |
| Close                       | `Esc`, or click outside                              |

Renaming and deleting follow the rules in
[Renaming and deleting](#renaming-and-deleting).

### Adding a file or folder

In the file browser, use the Files column's new-file or new-folder button for the
taskspace's top level, or hover a folder and use its own.
Enter one name and press `Enter` to create, or `Esc` to cancel.
Names cannot contain `/` or start with a dot. Existing entries are never replaced.
New files open in the editor immediately.

### Renaming and deleting

In the file browser, hover a scope, taskspace, file, or folder and use its
pencil to rename it, or its bin to delete it. Enter the new name and press `Enter` to save, or `Esc` to cancel.
File and folder names follow the rules for new entries. Taskspace labels can use
names that would not be valid directory names.

Each delete asks first.

- Deleting a scope removes it from this board. A scope that still has
  taskspaces cannot be deleted.
- Deleting a taskspace deletes its directory and everything in it, when Kozane
  created that directory in `taskspace.defaultDir` (by default
  `taskspaces/<namespace>/<name>`) or in the namespace's
  `taskspace.namespacePaths` directory. Its `.taskspace.json`
  records this as `ownsDirectory: true`. Other directories, such as ones chosen
  with `kozane taskspace create --dir` or ones that already existed, stay on
  disk.
- A taskspace directory stays on disk if it holds another taskspace or sits in a
  former namespace folder after a namespace rename. See the [CLI layout recovery guide](../../spec/cli.md#old-taskspace-layout)
  to move eligible directories into the current layout.
- Deleting a folder deletes everything in it. These deletes cannot be undone.
- Renaming a taskspace changes its label and keeps its directory and attachment
  in place. Existing file paths continue to work.

The file open in the editor and the folders holding it cannot be renamed or
deleted, and its taskspace cannot be deleted. Close the file first. Taskspace
labels can change while a file remains open.

### Editing a file

Click a text file to open the editor. Files must be valid UTF-8 and at most 16 MiB.

| Action       | Control                                                 |
| ------------ | ------------------------------------------------------- |
| Save         | `Ctrl+S`, `Cmd+S`, or Save                              |
| Undo         | `Ctrl+Z` or `Cmd+Z`                                     |
| Redo         | `Ctrl+Shift+Z` or `Cmd+Shift+Z`                         |
| Close        | `Esc`, Close, or click outside                          |
| Pin open     | The pin button, beside Save                             |
| Resize panel | Drag its left edge, or focus the edge and use `←` / `→` |

Pin the editor to keep it open while working on the board. Board shortcuts work while focus is outside
the editor. `Esc` and Close still close a pinned editor. The pin stays set
across files until the tab reloads.

Long lines wrap to the panel width, breaking after a space where one fits, and
rewrap when the panel is resized. `↑` and `↓` move by wrapped row, not by line.

A dot beside the path marks unsaved changes. Leaving the page, or closing the
editor with auto save off, asks before discarding them. Closing the editor
ends its undo history.
The panel width is remembered until the tab reloads.

If the file changes on disk while you edit, saving is refused. Reloading from
disk discards your unsaved edits.

Set `ui.editorVimMode` to `true` in `.kozane/config.json` for Vim bindings.
The editor opens in normal mode. `Esc` leaves insert mode, and saving stays on
`Ctrl+S` or `Cmd+S`.

The editor saves about a second after you stop typing, and closing it saves
pending edits instead of asking. A conflict or a failed save stops and shows
its notice, and auto save retries after your next edit. Set
`ui.editorAutoSave` to `false` to save only with `Ctrl+S`, `Cmd+S`, or Save.

## Warps

Warps save places on a namespace's canvas and persist across reloads.
Use these shortcuts with no cards selected and no text field focused.

| Action                                  | Control                            |
| --------------------------------------- | ---------------------------------- |
| Set a warp                              | `a`, at the pointer or view center |
| Jump to the nearest warp in a direction | Arrow keys, wrapping at the edge   |
| Open the workspace-wide warp picker     | `Shift` + any arrow key            |
| Move a warp                             | Drag its marker                    |
| Remove the selected warp                | `x`                                |
| Show or hide markers                    | `Shift+A`                          |

In the picker, use `↑` / `↓` and `Enter`, or click a row, to jump.
Press `Esc` to close. Each row also has a remove button.
Click a marker to select it. Jumping preserves zoom.

## Inventories

An inventory stores cards off the canvas in a grid. On the canvas it is
a box icon with a badge counting its cards. Use the shortcut with no cards selected and no
text field focused.

| Action             | Control                                                   |
| ------------------ | --------------------------------------------------------- |
| Add an inventory   | `v`, at the pointer or view center                        |
| Open or close it   | Click its icon                                            |
| Move the icon      | Drag it                                                   |
| Store cards        | Drag a card onto the icon or a slot                       |
| Rearrange cards    | Drag a card to another slot                               |
| Take a card out    | Drag it from the grid onto the canvas                     |
| Rename it          | The pencil button on its window, or double-click its name |
| Close or remove it | The `×` or bin button on its window                       |

Open inventories appear on the left of the canvas and stay put while you pan.
Drag cards into them from anywhere on the board.

While an inventory is open, new cards from the composer go into its first free slot, and
the composer shows "Add to" and the inventory's name. With several open, the one opened
last takes them. Close every inventory to add cards to the canvas again.

The grid is six columns wide. A card occupies one column and up to eight rows,
depending on its text length. Longer text scrolls inside the card. Cards fill the grid left
to right and top to bottom at the first place they fit, and a new row opens below the
lowest card.

Dropping a card on free cells puts it there. Dropping it on cells another card holds swaps
the two when each fits where the other was. Otherwise the cards in the way move to the
first place they fit. Dropping on the icon or the window header uses the first place the
card fits. Dragging a selected or glued card stores the whole group.

Editing a stored card can make it taller. If it then reaches cells another card holds, it
moves to the first place it fits.

A stored card keeps its partition, layer, and scopes, but leaves its glue group. Click it
in the grid to select it for the composer's actions, and double-click it to edit it.
A card taken out lands under the pointer and joins any scope frame it lands in.

Removing an inventory puts its cards back on the canvas where they were before they were
stored. Moving a card to another namespace takes it out of its inventory the same way.

## Tags

Write tags in card text, such as `:perf` or `:perf:cache`. Parent tags include
all their children. Tags are case-insensitive and exist only while used in text.
Click a tag in a card to open the tag index.

Tags start at the beginning of a line, after whitespace, or after an opening
bracket. Ordinary punctuation such as `3:45`, `key: value`, and URLs stays plain
text. Each level allows letters, digits, `-`, and `_`, up to 64 characters and
8 levels. Source-code symbols such as `:active` can also appear as tags.

### The tag index

Open `/tags` or click the tree icon in a page header. Choose a tag in the left
panel to see matching cards and taskspace files.

- Click a card result to open its board centered on the card.
- Click a file result to open it in the editor.
- Click a namespace name to narrow results. Click it again to clear.

Card tag links open the index narrowed to that card's namespace.
The URL keeps the selected tag and namespace for sharing.

Tree counts are distinct cards and files. Results show at most 200 card hits and
200 file hits per tag. Repeated matches can share a row. Notices identify
shortened results or incomplete scans. Choose a child tag to narrow results.

File scans skip hidden entries, symbolic links, non-text files, files over 16 MiB,
and generated or vendored directories such as `node_modules`, `build`, and
`vendor`. They do not use `.gitignore`.

## The map

Open `/map` or click the unequal-rectangles icon for a read-only workspace view.

- Rectangles represent namespaces and their partitions, sized by card count.
  Empty ones have dashed outlines.
- Scope circles connect to the partitions or namespaces they reach. Hover a
  circle to highlight its connections.
- Click a tag to highlight the partitions containing it. Click again to clear.
  Map tags count cards only.
- Click a namespace name to narrow the view.

Drag to pan. Use `Ctrl` or `Cmd` and scroll, or the zoom buttons, to zoom from
50% to 400%. Click the percentage to reset the view.

The activity grid shows a trailing year of card changes by UTC day. Darker cells
mean more activity. Click a day to size the map and filter tags by cards changed
that day. Moving or resizing cards does not count as a change.
Click the day again or choose "Clear" to reset.
The URL keeps the selected namespace, tag, and day for sharing.

## Getting between the pages

Use the header icons to switch pages. Hover an icon to see its name.

| Icon               | Destination    |
| ------------------ | -------------- |
| Four-square grid   | Namespace list |
| Unequal rectangles | Map            |
| Branching tree     | Tag index      |

On the map and tag index, the grid returns to the selected namespace's board
when narrowed to one, or to the namespace list otherwise.

## Settings

UI settings live under `ui` in `.kozane/config.json`. Run `kozane config open` to edit
them in a browser form, then reload the board to see the changes.

| Setting                   | Purpose                                | Default         |
| ------------------------- | -------------------------------------- | --------------- |
| `newCardPlacement`        | `vertical-list` or four-column `grid`  | `vertical-list` |
| `defaultCardWidth`        | Width of unresized cards in pixels     | `210`           |
| `zoomStep`                | Zoom increment                         | `0.05` (5%)     |
| `warpMarkerSize`          | Marker size in pixels, from 8 to 64    | `20`            |
| `setWarpShortcut`         | Set a warp                             | `a`             |
| `toggleWarpsShortcut`     | Show or hide warps                     | `A` (Shift+A)   |
| `removeWarpShortcut`      | Remove a warp                          | `x`             |
| `addInventoryShortcut`    | Add an inventory                       | `v`             |
| `openFileBrowserShortcut` | Open the file browser                  | `o`             |
| `editorVimMode`           | Enable Vim bindings in the file editor | `false`         |
| `editorAutoSave`          | Save the open file once typing pauses  | `true`          |
| `showZoomControl`         | Show the zoom buttons and zoom level   | `true`          |
| `showLayerControl`        | Show the layer icon                    | `true`          |
| `showScopeControl`        | Show the scope icon                    | `true`          |
| `showSidePanelToggle`     | Show the partition panel toggle icon   | `true`          |

## Live sync

The canvas checks for database changes about once a second and when the tab
regains focus. Updates from the CLI or other tabs preserve your filter and
selection. Taskspace directory listings require manual refresh.

## Static exports

Static exports support browsing, pan, zoom, filtering, warp navigation, and opening
inventories.
Creating, editing, moving, and deleting are disabled, and there is no live sync.

Scopes, taskspaces, and file-tag results are included only when exported with
`--include-scoped-files`. Included files can be browsed read-only.
For publishing instructions, see the [README](../../README.md#publishing-a-read-only-static-site).
