# Operation latency

Adding a card in a running server now takes about 22 ms, down from about 100 ms. Moving a card takes
about 18 ms. The time no longer grows much with the length of the action history.

The server used to read and verify the whole action history in every write. It now remembers what it
verified on its own connection and checks only the new action. The
[operation latency specification](../plans/operation-latency-specification.md) defines when it may do so.

## Measurements

The baseline is `fcc779ed`. The final build is `d116ae30`. Both were measured on 2026-12-31 with Node
26.15.1 on Linux. The builds took turns on an otherwise idle machine. Each value is the median of 20
requests, and ranges show separate runs.

| Measurement              | Before          | After              | Limit                 |
| ------------------------ | --------------- | ------------------ | --------------------- |
| Add card, 121 actions    | 97.6–101.1 ms   | 21.9–22.3 ms       | 25 ms                 |
| Move card, 121 actions   | 99.9–102.5 ms   | 17.6–18.0 ms       | 25 ms                 |
| Add card, 1,000 actions  | 354.9 ms        | 27.0 ms            | 1.5 times 121 actions |
| Move card, 1,000 actions | 363.3 ms        | 23.5–24.1 ms       | 1.5 times 121 actions |
| Change check             | 10.9–11.1 ms    | 0.6–0.7 ms         | 2 ms                  |
| First write, 121 actions | 181.3–187.6 ms  | 163.3–176.1 ms     | Before                |
| Two overlapping moves    | 5.1 s, 1 failed | 35–37 ms, 0 failed | Both succeed          |
| Peak memory, 121 actions | 218–219 MiB     | 212–213 MiB        | None                  |

The final build met every limit in this session. The slowest add took 30.8 ms with 121 actions and 39.0 ms
with 1,000 actions.

The margin for adding a card is small. An earlier session on the same machine measured 28.7 to 31.1 ms
for an earlier commit with the same reuse design. Its baseline was also slower, at about 110 ms.

## Uploads, server starts and long histories

A later change keeps verified history across image uploads, prepares it after a server start and compares
stored image records once in each edit. The baseline is `f1ad6943` and the final build is `27f645f9`. Both
were measured on 2027-01-01 on the same machine. The ranges show two runs of each build. Edit after upload
is the median of 10 requests.

| Measurement                  | Actions | Before          | After        |
| ---------------------------- | ------- | --------------- | ------------ |
| Add card after an upload     | 121     | 87.8–105.1 ms   | 21.0–25.6 ms |
| Add card after an upload     | 1,000   | 305.6–343.2 ms  | 25.1–30.4 ms |
| Add card after an upload     | 2,500   | 1,284–1,352 ms  | 25.9–32.5 ms |
| First write, 5 s after start | 121     | 163.4–192.0 ms  | 42.2–53.1 ms |
| First write, 5 s after start | 1,000   | 537.2–626.3 ms  | 41.1–52.3 ms |
| First write, 5 s after start | 2,500   | 1,457–1,477 ms  | 42.0–48.7 ms |
| Move card                    | 121     | 18.4–26.9 ms    | 19.1–20.0 ms |
| Move card                    | 1,000   | 28.5–37.7 ms    | 19.8–21.1 ms |
| Move card                    | 2,500   | 40.0–42.3 ms    | 25.6–30.6 ms |
| Add card                     | 121     | 22.0–31.7 ms    | 25.6–30.6 ms |
| Add card                     | 2,500   | 39.6–45.3 ms    | 29.7–32.9 ms |

Adding a card with 121 actions did not become faster. It also exceeded the 25 ms limit in this session, as
did one of the two baseline runs. Each first write is a single sample per run.

The preparation runs between other requests. It held them up for at most 138 ms at a time with 1,000 or
2,500 actions.

Another test process was probably still stopping during the first pair of runs. The ranges leave that pair
out. The [raw samples](benchmarks/operation-latency-2027-01-01.json) include it and mark it as disturbed.

## First writes and CLI commands

A first write used to read the whole history several times. It now reads the history once and then follows
the same steps as later writes. The baseline is `da5214bd`. Both builds were measured in one session on
2027-01-01 with Node 26.15.1 on the same machine.

| Measurement                       | Actions | Before   | After    |
| --------------------------------- | ------- | -------- | -------- |
| First write on a connection       | 121     | 156.4 ms | 143.0 ms |
| First write on a connection       | 1,000   | 523.5 ms | 339.6 ms |
| Whole `kozane namespace create`   | 121     | 553 ms   | 573 ms   |
| Whole `kozane namespace create`   | 1,000   | 981 ms   | 758 ms   |

The gain grows with the history. A whole command did not become faster with 121 actions. About 300 ms of
each command is spent starting Node and loading modules, which this change does not affect.

## Remaining costs

A write in the first seconds after a server start still verifies the complete history. It took about
0.14 s with 121 actions and 0.34 s with 1,000 actions. Any change from another connection also causes one complete
verification. In one check, the first server write after a CLI command took 82 ms with 126 actions, and the
next took 19 ms. Each CLI command opens its own connection, so its first write pays the same cost.

The `main` branch does not record action history. It added a card in 3.8 ms and moved one in 2.9 ms in
one run on its own workspace. Card operations on this branch are
therefore still slower than on `main`.

## Limits of these results

The benchmark sends complete requests to the built server in one process. It includes the database sync at
commit. It excludes the network and browser rendering. The board shows most card changes before the
server answers, and that part has not been measured in a browser.

The 121-action workspace is a copy of a development workspace. The 1,000-action workspace is generated by
the benchmark and moves one card repeatedly. The [raw samples](benchmarks/operation-latency-2026-12-31.json)
contain every run.

## Reproduce

Build each revision, keep other work idle and run the same script against each package.

```sh
pnpm build
node --expose-gc scripts/benchmark-operation-latency.mjs --actions=121,1000,2500 --output=tmp/latency.json
```

Pass `--package` to measure another built checkout and `--workspace` to measure a copy of your own workspace.
