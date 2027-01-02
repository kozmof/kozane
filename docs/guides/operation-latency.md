# How card operations stay fast

Kozane answers most card edits in tens of milliseconds, even in a workspace with thousands of recorded
actions. It remembers what it already checked and checks only what is new. The board also shows
most changes before the server answers.

Read this guide before you change the write path. The
[operation latency specification](../plans/operation-latency-specification.md) defines the exact contract.
The [performance report](../performance/operation-latency-performance.md) contains the measurements.

## Why an edit could be slow

Kozane records every edit as an action in an enrolled workspace. Before it adds an action, it must know
that the existing history, the database schema and the current cards are intact. A complete check reads
all of them, so it takes longer as the history grows. With 2,500 actions it takes about 1.5 seconds.

Three other costs do not depend on the history.

- Opening a connection — SQLite parses the whole schema again for each new connection.
- Waiting for the disk — Every commit waits until the disk has stored it.
- Waiting for the reply — A change that appears only after the server answers feels slow even when the server is quick.

## What happens during an edit

```mermaid
flowchart TD
  A[Edit arrives and waits for earlier writes] --> B[Begin on the kept connection]
  B --> C{Has anything else changed?}
  C -- No --> D[Take the remembered state]
  C -- Yes or unknown --> E[Check the complete history]
  D --> F[Change the cards and record the effects]
  E --> F
  F --> G[Check the new action and add it to the history]
  G --> H{Is everything else unchanged?}
  H -- Yes --> I[Commit, then remember the new state]
  H -- No --> J[Roll back and forget the state]
```

Both paths store the same history. A failed check always cancels the edit before the commit.

### Keep one connection

Each database handle keeps one connection for writes and one for read transactions. This avoids parsing
the schema for every edit. It also lets SQLite report what changed between two writes on that connection.

Writes on one handle run one at a time, in the order they arrive. Without that queue, a second write would
block the whole process while it waits for the first one. A write that starts another write on the same
handle fails at once, because it would otherwise wait for itself.

### Detect other changes

At the start of each write, Kozane reads three counters from SQLite. Together they form the change mark.

| Counter           | Moves when                                                   |
| ----------------- | ------------------------------------------------------------ |
| `data_version`    | Another connection commits, including one in another process |
| `total_changes()` | This connection writes a row, including rows from triggers   |
| `schema_version`  | Any connection changes the schema                            |

The write has already locked out other writers when it reads the mark. If the mark equals the one from the
last captured write, nothing was written through SQLite in between.

### Reuse the verified state

After a captured write commits, Kozane keeps its result in memory. This verified state contains the
current shared rows, the list of recorded actions and a summary of everything the write must not change.
The next write takes it if the mark matches.

Taking the state also removes it. A write that fails therefore cannot leave old state behind. A
rollback also replaces the connection, and the state belongs to the connection.

### Check only the new action

A write that reuses verified state still checks these things.

- Each effect starts from the remembered row, and the final row in the database matches the effect.
- The new history rows read back exactly as written.
- The protected state is unchanged. Kozane compares its contents and row counts before publication, after publication and before the commit.

Row counts are enough for completed history because database triggers refuse to update, delete or replace
those rows. A test fails if a counted table loses that protection.

### Compare image records once

Every action adds one record of the images it uses. Kozane remembers the text of all these records under
the same change mark, and compares it once near the end of the next edit. Uploads are few, so it compares
them around each step.

## When a complete check runs

| Event                                                                 | Next edit        |
| --------------------------------------------------------------------- | ---------------- |
| Another edit through the same server                                  | Reuses the state |
| Image upload that changes only its own record                         | Reuses the state |
| Server start, after the background check ends                         | Reuses the state |
| Server start, before the background check ends                        | Complete check   |
| CLI command that writes to the same database                          | Complete check   |
| Any other write that is not captured, such as a file operation record | Complete check   |
| Failed or cancelled edit                                              | Complete check   |
| Another file takes the place of the database                          | Complete check   |

A complete check reads everything once, before the edit starts. The rest of the edit then compares the
protected state, as described above. Each CLI command opens its own connection, so its first write always
runs the complete check. Adapters that do not keep a connection run it several times in every write.

A complete check after an unexpected event is safe. It costs time but never correctness.

### Image uploads

An upload writes one row in each of its two transactions. It reads that row back and then tells Kozane
to expect exactly one changed row. If `total_changes()` moved by one and the other counters did not move,
the verified state stays. Any other result discards it.

### Server start

The server runs the complete check in the background one second after its first response. It lets waiting
requests run before each SQL statement, so the check does not stop the server for its whole duration. Single
statements can still hold up requests. The longest pause measured was 138 ms. Edits need not wait for the
check, because it reads without the write lock.

The background check reports no errors. If it fails, the first edit repeats it and reports the cause.

## What the board does

The board shows a new card, a text edit, a move, or a change to glue, layer, partition or stacking before the
request is sent. When the reply arrives, the values from the server replace the local ones.

- New cards — A new card appears as pending. It cannot be selected, dragged or edited until the server stores it.
- Failures — Only the failed change is undone. Later edits to the same card stay. Lost text returns to the composer or the card editor unless another draft is open.
- Order — Requests that affect the same card are sent in the order they were made. New cards, stacking changes and glue changes each keep their order too. The page asks before it closes while a request still waits its turn.
- Squash — The board waits for the reply, because the server chooses the resulting cards.

## How the board finds outside changes

An open board asks `/api/changes` for a short token about once a second while its page is visible. The
server builds the token from file details and its own commit counter without running a query. The board
loads its data again only when the token changes. A commit that changed nothing keeps the token.

Never open and close the database file or its `-shm` file directly in a process that uses the database.
Closing it releases every SQLite lock that the process holds on that file, and later commits can be lost. Use
`readLiveDatabaseFile` instead.

## Limits

- Damage to the disk and direct edits to the database file do not move the change mark. The next complete check finds them.
- The state lives in memory and belongs to one connection. A restart or a second process starts without it.
- Some work still grows slowly with the history, such as comparing image records and hashing the list of actions.
- Every edit still waits for the disk at commit.

## Change the write path safely

Follow these rules when you add or change a write.

1. Capture changes to shared data. Triggers refuse other writes to shared tables in an enrolled workspace.
2. Call `keepCommitted` only for local rows that no remembered value describes. Call it last, after reading the rows back, and pass their exact number.
3. Remember other values with `rememberCommitted`, and read them with `recallCommitted`. Both use the change mark.
4. Treat a mark that does not match as a reason to check, never as an error.
5. Add hidden-change cases to `verified-state-reuse.test.ts`. They prove that reuse refuses what a complete check refuses.

Measure the result in a built server. Compare it with a baseline from the same session, because timings on one
machine can differ by several milliseconds between sessions.

```sh
pnpm build
node --expose-gc scripts/benchmark-operation-latency.mjs --actions=121,1000,2500
```

## Find the code

| Part                                  | File                                                                                                                                                                                                      |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Change mark and remembered values     | [`persistent-writer.ts`](../../packages/core/src/persistent-writer.ts)                                                                                                                                    |
| Verified state and protected state    | [`verified-state.ts`](../../packages/core/src/actions/verified-state.ts)                                                                                                                                  |
| Order of checks in one captured write | [`history-capture.ts`](../../packages/core/src/actions/history-capture.ts)                                                                                                                                |
| Skipped reads between handlers        | [`change-ledger.ts`](../../packages/core/src/actions/change-ledger.ts)                                                                                                                                    |
| Kept connections and write queue      | [`kept-connection.ts`](../../packages/kozane/src/db/internal/kept-connection.ts), [`write-queue.ts`](../../packages/kozane/src/db/internal/write-queue.ts), [`tx.ts`](../../packages/kozane/src/db/tx.ts) |
| Image record comparison               | [`captured-action-images.ts`](../../packages/kozane/src/lib/server/captured-action-images.ts)                                                                                                             |
| Background check                      | [`history-warmup.ts`](../../packages/kozane/src/lib/server/history-warmup.ts)                                                                                                                             |
| Change token                          | [`workspace-change-token.ts`](../../packages/kozane/src/lib/server/workspace-change-token.ts)                                                                                                             |
| Early changes on the board            | [`pending-edits.ts`](../../packages/client/src/board/lib/pending-edits.ts), [`write-order.ts`](../../packages/client/src/board/lib/write-order.ts)                                                        |
