# Operation latency specification

## Overview

This work makes card operations feel instant again. Each captured write used to re-read and verify
the whole action history. The server now remembers the state it last verified and checks only the
new action. The board also shows more edits before the server replies.

The work is complete, and the browser checks passed in CI on 2027-01-01. The
[operation latency tasks](operation-latency-tasks.md) record the evidence. Start with
[how card operations stay fast](../guides/operation-latency.md) for a shorter explanation.

### Goals

1. Adding a card takes 25 ms or less on the server at 121 prior actions.
2. The time stays nearly flat as history grows to 1,000 actions and beyond.
3. A failed history check still cancels the operation before commit.
4. Added, edited, glued and stacked cards change on the board immediately.
5. Database files, migrations and HTTP contracts stay unchanged. New public exports are limited to the optional `PersistentWriter` adapter capability and the functions that use it.

### Non-goals

- Avoiding the complete verification in single CLI commands. Each command opens a new process and still runs it once.
- Moving verification or publication after commit.
- Removing verification from recovery, checkpoints, exports or enrollment.
- Changing what the action history records.

## Behavior before this work

Measurements were taken on 2026-12-31 at `fcc779ed`. They use a production build,
complete in-process requests and a database on a local disk. Each value is the median
of 20 samples, and two rounds agreed. They exclude the browser and network.

| Request                 | `main`, new workspace | This branch, 121 actions |
| ----------------------- | --------------------- | ------------------------ |
| Add card                | 3.2 ms                | 110 ms                   |
| Move card               | 2.8 ms                | 109 ms                   |
| Background change check | 0.2–0.3 ms            | 11–12 ms                 |

The two workspaces differ in size, so treat the gap as approximate.

One instrumented request showed where the time went. Instrumentation slows the request, so use the
shares rather than absolute times.

| Phase                                        | Share |
| -------------------------------------------- | ----- |
| Reopen the connection and confirm enrollment | 8%    |
| Read and verify state before the write       | 19%   |
| Insert the card and capture its row images   | <1%   |
| Verify, publish and verify again             | 73%   |

Three causes mattered.

- Complete reads — Each write read retained history several times. The cost grew with history.
- Connection replacement — `@libsql/client` gives its connection to each transaction and opens another afterwards. Parsing the schema again made an empty write transaction take 12.23 ms. The same transaction took 0.04 ms on a kept connection.
- Waiting in the UI — Moves, deletions, and layer or partition changes appeared immediately. Adding, editing, gluing, ungluing, squashing and restacking waited for the server.

Overlapping writes on one handle were also unsafe. The second `BEGIN IMMEDIATE` blocked the process
until the 5-second busy timeout, then failed. The first transaction could not continue while the
process was blocked.

## Verification contract

### Accepted change

The earlier rule repeated every complete read in every write. The new rule permits a write to reuse
state verified earlier by the same connection when SQLite reports no other change. The user accepted
this change with the plan on 2026-12-31.

Changes that bypass SQLite are found later under the new rule. Examples are disk damage and
direct edits to the database file. The next complete verification finds them. Any other change
made through SQLite still triggers a complete verification before the next captured write.

### Verified state

Keep at most one verified state per open database handle. Hold it in memory only. It contains the
values that capture compares.

- The change mark described below
- The canonical schema and migration history verdict
- The enrollment, recovery epoch, workspace and materialization receipts
- The row counts of retained history and every stored value of the action sequence
- The selected effect sets, in order, and the last stored digest
- The current shared rows, used as the baseline for the next action

Never write verified state to disk or share it between processes, handles or database files.

### Change mark

Read three SQLite values in one statement on the writer connection. Read them inside the
write transaction, after `BEGIN IMMEDIATE`, so no other connection can write before commit.

| Value             | Detects                                                   |
| ----------------- | --------------------------------------------------------- |
| `data_version`    | Commits from other connections, including other processes |
| `total_changes()` | Every row written by this connection, including triggers  |
| `schema_version`  | Schema changes from any connection                        |

These values were checked with the installed libsql version.

| Event                                  | Mark after the event                              |
| -------------------------------------- | ------------------------------------------------- |
| Own commit                             | Only `total_changes()` moves, by the rows written |
| Own rollback                           | `total_changes()` still moves                     |
| Commit from another connection         | `data_version` moves                              |
| Schema change from another connection  | `data_version` and `schema_version` move          |
| WAL checkpoint from another connection | `data_version` moves                              |
| Own WAL checkpoint                     | Nothing moves                                     |

A checkpoint or rollback can therefore cause an unnecessary complete verification. That is
safe. Never treat a mismatch as a failure by itself.

### Write sequence

1. Take the writer connection and begin an immediate transaction.
2. Read the change mark and compare it with the verified state.
3. If they match, use the verified state. Otherwise discard it and run one complete verification, which gives the same state.
4. Run the handlers. Keep the current scope, ownership, ordering and buffer checks.
5. Verify the new action as described below, then publish it.
6. Read the change mark again and prepare the next verified state.
7. Commit. Store the prepared state only after the commit succeeds.

Discard the verified state after any error, rollback, failed commit, connection replacement
or close.

### Image uploads

An upload changes one row in each of its two transactions, and reads that row back. Verified state
does not describe this row. The upload therefore keeps the verified state when SQLite's change count
moved by exactly one and nothing else in the change mark moved. Any other count discards the state.
Every other uncaptured write still causes a complete verification.

### Image manifests

Every action adds one image manifest, so reading all of them takes longer as history grows. A write
keeps their exact contents in memory after its commit, under the same change mark. The next write
compares all other manifests with those contents once, after publication. It compares uploads around
every step, because there are few of them. Writes without remembered contents, and imports that
publish other manifests, keep the complete comparisons around handlers and publication.

### Preparation after a start

The server verifies history in the background one second after its first response. Verification runs
in a read transaction, so edits need not wait for the write lock. Short write transactions before and
after it compare the change mark of the writing connection. Equal marks prove that nothing was
committed meanwhile, and only then is the verified state remembered. After a commit in between, the
verification starts again, at most three times in all. An edit that arrives earlier verifies history itself. A failed
preparation is ignored, and the first edit then repeats the check and reports the error.

A commit that changes nothing does not move the workspace change token, so open boards do not load
their data again.

### New action checks

These checks run for every captured write, including writes that reuse verified state.

- Connection pragmas, the empty temporary schema, a clear context and empty capture buffers
- Enrollment identity and the absence of a pending transition
- Execution order, ownership, bindings and effect ordinals
- Each effect applied to the remembered shared rows, with its before image matching exactly
- Final live rows for every key touched by the action
- Published rows read back and compared with the prepared publication
- Unchanged buffer, workspace and epoch receipts around the local publication callback
- The protected state described below

### Protected state

A write that reuses verified state still reads the protected state before publication, after
publication and before commit. Reject the operation when it differs from the remembered state by
anything except the rows of the new action. Do not fall back to a complete verification here,
because no captured write may change these values.

- Contents — The schema version, temporary objects, migration history, enrollment, open transitions, recovery blocks and baseline image manifests are compared exactly.
- Row counts — Completed history, workspace selection and recovery records are compared by row count. Database triggers refuse to update, delete or replace these rows. A test fails if a counted table loses that protection.
- Sequence — The last allocated action sequence must match the new action.

The change count alone does not prove that protected rows are unchanged. An ignored insert can
record an effect without writing its row. A hidden write could then use the spare count. The
count is therefore used only to skip repeated reads between handlers. The reads above always run.

Exact effect checks cover the shared rows. Each effect must match its remembered before image, and
the final row must match its after image. The size of every shared table must match too.

### First write on a connection

A write without verified state reads and verifies everything retained once, inside its own write
transaction and before its first handler. It then follows the same steps as a write that reuses state.
The transaction already holds the write lock, so no other connection can change what it read. The
protected state checks and the new action checks cover the rest of the operation.

Writes that restore history, writes on an activated recovery and adapters without a persistent writer
connection still repeat the complete reads around handlers and publication.

### When complete verification still runs

- The first captured write after a handle opens, unless the server already prepared the handle
- The first captured write after any mismatch or discarded state
- Every write through an adapter that does not provide a persistent writer connection
- Recovery, checkpoint, export, enrollment and transition paths

## Connection contract

### Writer connection

- Keep one writer connection for each Node database handle.
- Run whole write transactions one at a time, in request order.
- Set and verify `foreign_keys`, `recursive_triggers` and the busy timeout when the connection opens.
- Preserve immediate transactions, the `COMMIT` path that releases failed statements, revision tracking and failure classification.
- Replace the connection after an unusable `BEGIN`, a failed statement or a rollback, and discard the verified state.
- Refuse all further work on the handle after a failed rollback, because its lock may remain.
- Refuse statements issued after their transaction ends, including when SQLite ends it.
- Replace the connection when another file takes the database path, as restoration does.
- Close the connection with its handle, after a running write ends.
- Run standalone writes in the same order as write transactions.

A write that starts another write on the same handle would wait for itself. Detect this case and
reject it immediately with a clear error. Before this work it failed after five seconds.

### File locks

Never open and close the database file or its `-shm` file directly in a process that has the
database open. On POSIX systems, that close releases every SQLite lock the process holds on the
file. A CLI command can then delete the write-ahead log that the server still uses, and later
server commits are lost. Read these files only through `readLiveDatabaseFile`, which keeps its
descriptors open.

The change check broke this rule before this work, and `main` contains the same code. A kept
connection makes the result worse, because it keeps writing to the deleted log.

### Reads

- Keep standalone reads off the writer connection so they never see uncommitted rows.
- Keep one connection for read transactions, because the client also replaces their connection.
- Open a temporary connection when that connection is busy. Nested and overlapping reads must keep working.
- A read nested in a write continues to see the last committed state.

### Other adapters

The adapter reports whether its writer connection is persistent. It passes a `PersistentWriter` to
the write operation, which names the connection and runs callbacks after a commit. Node WASM, browser and
custom adapters without that support keep the complete verification. Do not add a required
method to the public adapter hooks.

## Board contract

Apply these rules to adding, editing, gluing, ungluing and restacking. Keep squash waiting
because the server chooses its new cards and inventory.

- Show the change before sending the request.
- Replace the local value with the server response when it arrives.
- On failure, undo only this change and show the existing error message. Keep later edits to the same card.
- Send requests for the same card in the order they were made. New cards, stacking changes and glue changes each keep their order too, because they can affect cards the request does not name.
- Still send a waiting request after the user leaves the board or opens another namespace. Ask before the page unloads while a request waits.
- Ignore results that belong to an earlier board session.
- Keep polling paused while requests are pending.

A new card has no server identity until the reply arrives. Give it a temporary local identity
and mark it as pending. Do not allow selection, dragging, editing or gluing while it is pending.
Replace the temporary identity in one update so the card does not flicker. On failure, remove
the pending card and return its text to the composer unless the user has started another draft.

When several new cards fail, return their texts in the order they were written. Hold the text while
cards are selected. When an edit fails, open the card again with the lost text unless the user has
moved on to something else.

Restacking computes a local order that matches the server rule. Use the returned order as final.
Gluing shows a temporary group until the server names it. A test compares the local stacking and
glue rules with the server's results.

## Acceptance criteria

### Performance

| Measurement                             | Limit                                     |
| --------------------------------------- | ----------------------------------------- |
| Add or move a card, 121 prior actions   | Median of 25 ms or less                   |
| Add or move a card, 1,000 prior actions | At most 1.5 times the 121-action median   |
| Background change check                 | Median of 2 ms or less                    |
| First write after opening a workspace   | No slower than the current implementation |

Measure complete in-process requests on a local disk. Use the same warmed production build for
each comparison. Record the median, slowest sample and peak memory. Then confirm adding, editing
and moving cards in a browser.

The prototype is a gate. If it misses the first two limits, stop and revisit durable queued
publication or stored checkpoints before continuing.

### Correctness

Each row needs a test. Rejected operations must leave the database unchanged.

| Case                                                       | Required result                              |
| ---------------------------------------------------------- | -------------------------------------------- |
| Consecutive captured writes                                | No complete history read after the first     |
| First write on a connection                                | One complete history read, same refusals     |
| Commit from another connection or a CLI command            | Complete verification                        |
| Uncaptured write on the writer connection                  | Complete verification                        |
| Image upload that changes only its own row                 | Verified state kept                          |
| Image upload with any other change                         | Complete verification                        |
| First write after the background preparation               | No complete history read                     |
| Altered history found by the background preparation        | First write rejected                         |
| Schema change, migration, restoration or enrollment change | Complete verification or the current refusal |
| Rollback, handler error or failed commit                   | Verified state discarded                     |
| Protected history changed through another connection       | Complete verification rejects the next write |
| Ignored insert that hides a protected write                | Operation rejected                           |
| Local publication callback changes protected rows          | Operation rejected                           |
| Two overlapping writes on one handle                       | Both succeed in order                        |
| Write nested in a write                                    | Immediate rejection                          |
| Read during or inside a write                              | No uncommitted rows                          |
| Process ends before commit                                 | Next open verifies completely and continues  |
| Histories created with and without reuse                   | Identical stored history for the same input  |

## Reuse result

Reuse was measured on 2026-12-31 against `fcc779ed`. Both builds ran in the same session. Ranges
show the medians of two rounds of 20 samples. The 1,000-action value for the earlier build comes from
the prototype session.

| Measurement              | Before          | After              | Limit                 | Met |
| ------------------------ | --------------- | ------------------ | --------------------- | --- |
| Add card, 121 actions    | 110.3–110.5 ms  | 28.7–31.1 ms       | 25 ms                 | No  |
| Move card, 121 actions   | 112.1–113.9 ms  | 20.1–20.6 ms       | 25 ms                 | Yes |
| Add card, 1,000 actions  | 352.4 ms        | 29.7–32.2 ms       | 1.5 times 121 actions | Yes |
| Move card, 1,000 actions | 366.7 ms        | 26.7–30.3 ms       | 1.5 times 121 actions | Yes |
| Change check             | 11.4–11.5 ms    | 0.7–0.8 ms         | 2 ms                  | Yes |
| First write              | 212.4–217.6 ms  | 186.1–187.2 ms     | Before                | Yes |
| Two overlapping adds     | 5.1 s, 1 failed | 40–52 ms, 0 failed | Both succeed          | Yes |

Adding a card missed its limit by 4 to 6 ms in this session. The
[final measurements](../performance/operation-latency-performance.md) on an idle machine met every limit.
They added a card in 21.9 to 22.3 ms. The disk sync at commit took 4 to 9 ms for adds and
about 2 ms for moves in this session. The rest of the work is about the same for both.

A test makes 19 kinds of hidden change at three points in a write. SQLite refuses some of them itself.
Reuse refused every change that complete verification refused. It also refused two changes after
publication that complete verification accepted.

## Connection result

The connection contract alone was measured on 2026-12-31 with 121 actions. Ranges show two rounds of
20 samples.

| Measurement          | Before          | After            |
| -------------------- | --------------- | ---------------- |
| Add card             | 101.6–109.5 ms  | 95.8–108.5 ms    |
| Move card            | 105.3–105.4 ms  | 98.0–103.1 ms    |
| Change check         | 11.0–11.4 ms    | 0.7 ms           |
| First write          | 183.1–195.0 ms  | 180.8–203.4 ms   |
| Two overlapping adds | 5.1 s, 1 failed | 0.21 s, 0 failed |

Single edits stay slow until verified state is reused.

## Prototype result

The prototype was measured on 2026-12-31 on a copy of the workspace. Both builds ran in the
same session with a database on a local disk. Each value is a median of 20 samples. Ranges
show two rounds. The current build at 1,000 actions ran once in this session.

| Measurement                       | Current build   | Prototype          | Limit                 | Met |
| --------------------------------- | --------------- | ------------------ | --------------------- | --- |
| Add card, 121 actions             | 98.5–105.6 ms   | 24.3 ms            | 25 ms                 | Yes |
| Move card, 121 actions            | 99.5–105.2 ms   | 19.9–20.6 ms       | 25 ms                 | Yes |
| Add card, 1,000 actions           | 352.4 ms        | 30.1–31.2 ms       | 1.5 times 121 actions | Yes |
| Move card, 1,000 actions          | 366.7 ms        | 28.6–28.8 ms       | 1.5 times 121 actions | Yes |
| Change check, 121 actions         | 10.6–10.9 ms    | 0.6–0.7 ms         | 2 ms                  | Yes |
| First write, 121 actions          | 175.2–183.7 ms  | 175.1–176.1 ms     | Current build         | Yes |
| Two overlapping adds, 121 actions | 5.1 s, 1 failed | 41–44 ms, 0 failed | Both succeed          | Yes |

Adding a card has less than 1 ms to spare at 121 actions. A slower disk can exceed the limit.
Compiling about 180 statements costs about 6.5 ms, and the disk sync at commit costs about 4 ms.

The prototype changed three parts of this design.

- Image checks — These checks read every image manifest and upload ten times in each write. They caused most of the remaining growth. Four complete comparisons remain. The others use an exact count of written rows.
- Old history — Database triggers already refuse changes to completed history. Row counts and the schema version are therefore enough to protect old rows while state is reused.
- Remaining growth — The four image comparisons still grow with the number of actions. History itself adds almost nothing.

Thirty-two cases made a hidden change during a write, with and without reuse. Reuse refused every
change that complete verification refused. The boundary and migration hash cases changed no rows in
the prototype. Both change rows in the
[final tests](../../packages/kozane/src/lib/server/verified-state-reuse.test.ts).

## Alternatives considered

- Durable queue — Commit the edit and its captured rows, then publish in a worker. A failed check would appear after commit. It also needs a migration, a worker and coordination with every history reader.
- Memory queue — Rejected because a crash could keep an edit and lose its history.
- Stored checkpoint — Verify only history after a saved checkpoint. This could also speed up CLI commands and restarts. It needs a migration and rules for trusting checkpoints, so consider it as later work.
- UI changes only — The server would still take 110 ms per write and slow down as history grows.
