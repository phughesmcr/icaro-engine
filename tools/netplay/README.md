# netplay

The multiplayer harness (`docs/architecture-plan.md`, Phase 9): one room
(`server/game_server.ts`) and 1 to 16 headless clients
(`server/headless_host.ts`), each in a process of its own with its own latency
and loss, run a script and report what each measured. They talk over a real
WebSocket on `127.0.0.1`; nothing listens on another address, and there is no
WebTransport. The room and the clients exit when the run ends, however it ends.

```bash
deno task netplay path/to/script.js
```

`--pak=<path>` mounts another data set at both ends; without it they use
LibreQuake (`deno task fetch-data`). The result is JSON on stdout.

Nothing the game or the servers run may import this folder.

## Scripts

A script is a local JS module. Its default export is one run description, or a
list of them, which run in turn (the output is then a list too). It runs with
the harness's permissions.

```js
const tap = (from, to, cmd) => [
  { at: from, cmd: "+" + cmd },
  { at: to, cmd: "-" + cmd },
];

export default {
  map: "lqdm1", // LibreQuake's first deathmatch map; default "start"
  coop: false, // the default: a deathmatch room
  seconds: 3, // the measured window
  settle: 1, // seconds from the last signon to the window, default 1
  seed: 3, // default 1; client i's net_fakeseed is seed + i
  runs: 3, // default 1; each run has a new room and new clients
  clients: [
    { join: tap(0, 1.5, "forward"), moves: tap(0, 1, "moveleft") },
    {
      profile: { lag: 100, jitter: 0, loss: 5 }, // all default 0
      moves: tap(0, 1, "moveright"),
    },
  ],
};
```

- `profile` sets the client's `net_fakelag`, `net_fakejitter` and
  `net_fakeloss` (`server/README.md`, "Testing a bad network") before it
  connects. `lag` is added each way: `100` adds 200 ms to the round trip. Loss
  takes only unreliable messages, and delays round up to the client's 72 Hz
  frame.
- `join` and `moves` are lists of `{ at, cmd }`: a console command and when to
  give it, in seconds. Anything the console takes works (`+attack`,
  `impulse 2`). A command is given on the first frame at or after `at`.
- Clients join one at a time, so client `i` has player slot `i`. `join` plays
  right after signon, before the next one connects (it ends 0.2 s after its last
  command). `moves` plays in the window, which all clients start together.
- **Spawns.** A room is deathmatch, which picks spawn points at random;
  `coop: true` makes it coop. On Icaro's base maps, coop gives clients that
  have not moved the same points in every run (`base/qc/README.md`, "More than
  one player"), so use it when runs must compare. On a map with fewer spawn
  points than players (LibreQuake's `start` in deathmatch, say), they telefrag
  each other: give a client a `join` that takes it away, and check `health` and
  `travelled` in the results, since a dead player records no prediction error.
  Players die in other ways too: a lone client walking forward from its spawn
  on LibreQuake's `start` died within half a second (cause not looked into).

## Results

Each run description gives
`{ map, seconds, settle, seed, runs, results }`, and `results` has one
`{ port, clients }` per run. Each client has:

| field             | what                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `name`            | `netplay<i>`                                                                                               |
| `profile`, `seed` | what it ran with                                                                                           |
| `seconds`         | the window's actual length                                                                                 |
| `predictionError` | `count`, `mean`, `p50`, `p95`, `max` (Quake units) per acknowledged move, and `dropped` records            |
| `remoteSteps`     | the same for how far each other player moved between snapshots, with `maxGap` in snapshots                 |
| `travelled`       | the path through the server's origins for this player: whether the script moved it                         |
| `health`          | health at the end of the window                                                                            |
| `bytes`           | `up`, `down`: WebSocket payload bytes, without WebSocket or TCP framing                                    |
| `loss`            | unreliable messages `sent` and `received`, `sentDropped` and `receivedDropped`, `up` and `down` in percent |

The counts cover the window only. `bytes` are counted at the socket, so
`down` includes what fake loss then threw away and `up` doesn't include what it
threw away before sending; in a lagged client they are also shifted by the lag.
The metrics themselves are `src/app/dev/netplay.ts`'s.

## Noise

The room and the clients run in real time. A seed fixes which of a
connection's messages are lost, counted from the connection's first, but not
which of them fall in the window, nor the timing of frames and ticks, so no two
runs are identical.

Measured 2026-12-04 on a 12-core Apple Silicon Mac, with the test's script
(`tests/net/netplay_run_test.js`: Icaro's base, `start`, 3 s, seed 3, two
clients on a clean connection and one at `lag: 100, loss: 5`): 20 runs on an
idle machine and 12 with `deno task test` looping beside them. Ranges over all
32 runs:

| per client            | clean (two clients)  | `lag: 100, loss: 5`  | two runs of a seed agree within |
| --------------------- | -------------------- | -------------------- | ------------------------------- |
| mean prediction error | 2.17 to 2.94 units   | 2.87 to 3.68 units   | 2 units                         |
| p95 prediction error  | 4.65 to 8.81 units   | 6.78 to 8.24 units   | not compared                    |
| max prediction error  | 6.48 to 16.88 units  | 7.04 to 18.67 units  | not compared                    |
| mean remote step      | 12.67 to 13.34 units | 13.84 to 14.32 units | 2 units                         |
| travelled             | 740 to 799 units     | 705 to 734 units     | 150 units                       |
| bytes up              | 6076 to 6200         | 5704 to 5828         | 10 %                            |
| bytes down            | 6539 to 6760         | 6633 to 6791         | 10 %                            |
| acknowledged moves    | 58 to 60             | 52 to 54             |                                 |
| unreliables lost up   | 0                    | 11 to 13 of ~198     | 5 messages                      |
| unreliables lost down | 0                    | 6 of ~59             | 4 messages                      |

The test holds two runs to the last column. A max is one event, so compare means
and medians over several `runs`, and give the seed, profile and run count with
every number. These ranges are this script's on this machine: a longer window, a
busier map or a slower machine needs its own.
