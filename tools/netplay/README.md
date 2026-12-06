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

## Browser-hosted room

`browser.ts` (Phase 9 step 9.6) plays a room hosted in a browser: a host page
(`?listen=4`) and a guest page, each in a headless Chromium of its own, over
WebRTC, with Vite and a lobby on `127.0.0.1` and LibreQuake's `lqdm1`. That
lobby is named by `?server=`, so each page first asks about it, and the tool
presses Y. The guest sets `net_fakelag 100` and `net_fakeloss 5` (seed 3) from
the console, then connects by room code.

```bash
deno task netplay-browser
```

It needs Node, Playwright's Chromium (`deno task smoke`) and LibreQuake, so it
is not in `deno task test-net`; it is a task of its own, not a `netplay`
script, because Playwright runs under Node. A run takes about two minutes and exits nonzero
if a check fails. `--seconds=<s>` is the first window (default 10) and
`--hidden=<s>` the second (default 60).

The JSON on stdout has the shape of a script's result ("Results" below), with
the guest as its only client, and:

- `hostShown`, `hostHidden.snapshots`: what the guest received: snapshots per
  second, the longest gap between two, and how far the server's time moved.
- `hostHidden`: the second window (audit finding S2), with another tab in front
  of the host page. `client` is the guest again; `host` says the page stayed
  hidden, how many animation frames it ran, and its server seconds per second.
- `candidatePair`: the kind of ICE candidates the connection used.
- `pageErrors`: uncaught errors in either page.

The run fails if the guest disconnects, dies, doesn't move or has no move
acknowledged, if the server's time moves less than 90 % of the wall clock or
two snapshots are more than 2 s apart, or if the host page was not hidden or
kept animating.

Differences from the headless clients: `bytes` are data channel payloads,
without DTLS, SCTP or the lobby's socket; the guest walks a small square
(0.4 s a side) from where it spawned, and the host stands still, so
`remoteSteps` are zero.

Hiding covers desktop headless Chromium only: another browser, a minimised or
covered window of a real one, and any phone are not covered (9.15). The host's
Chromium is started by the script and attached with `noDefaults`, because
Playwright otherwise makes every page act focused and it never reports hidden.

Measured 2026-12-04, four runs of seed 3 on a 12-core Apple Silicon Mac:

| guest                 | host shown (10 s)      | host hidden (60 s)       |
| --------------------- | ---------------------- | ------------------------ |
| mean prediction error | 2.84 to 3.18 units     | 5.01 to 6.23 units       |
| p95 prediction error  | 9.0 to 10.3 units      | 11.2 to 15.2 units       |
| max prediction error  | 16.5 to 21.5 units     | 24.4 to 38.8 units       |
| bytes up              | 17040 to 17160         | 101580                   |
| bytes down            | 53549 to 55112         | 106274 to 117268         |
| snapshots per second  | 40.4 to 41.6           | 19.0                     |
| longest snapshot gap  | 65 to 102 ms           | 168 to 169 ms            |
| server time           | keeps the wall clock's | 1.000 s per wall second  |

A hidden host ticks at 20 Hz (`HOSTHIDDEN_TICK_MS`), so the guest gets half the
snapshots, and its measured error is higher.

Don't take these prediction errors as what a player on a real 100 ms link sees:
they were measured while `net_fakelag` still matched the host's
acknowledgements to newer moves than the host had, which raises the error
(found by 9.5 on the headless clients; not separated from the rest here, and
not rerun since the fix).

**Addresses.** Vite and the lobby listen on `127.0.0.1` only, the lobby is
`server/lobby_server.ts`'s request handler without its WebTransport listener,
and it gives no outside STUN server; neither Chromium can resolve an outside
name. WebRTC itself is Chromium's: while a run
lasts, it binds UDP sockets on every interface and announces `.local` names by
mDNS, as any page with a peer connection does. None of
`--allow-loopback-in-peer-connection` (with mDNS names off) and
`--force-webrtc-ip-handling-policy` (`default_public_interface_only` or
`disable_non_proxied_udp`) limited them to loopback.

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
- `flood` sends that many empty moves in each frame of the window, besides the
  client's own, to test the room's flood limit.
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
`{ port, room, flooded, clients }` per run (`flooded`: the clients whose moves the
room's flood limit has refused). Each client has:

| field             | what                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `name`            | `netplay<i>`                                                                                               |
| `profile`, `seed` | what it ran with                                                                                           |
| `seconds`         | the window's actual length                                                                                 |
| `predictionError` | `count`, `mean`, `p50`, `p95`, `max` (Quake units) per acknowledged move, and `dropped` records            |
| `viewCorrection`  | per predicted frame, how far a correction moved the drawn view beyond the player's own movement, same fields|
| `replayCorrection` | the same before the view's smoothing: how far the frame's replay moved what the last view showed |
| `remoteSteps`     | the same for how far each other player moved between snapshots, with `maxGap` in snapshots                 |
| `travelled`       | the path through the server's origins for this player: whether the script moved it                         |
| `health`          | health at the end of the window                                                                            |
| `snapshots`       | `count` of new server snapshots seen, and `maxGapMs`, the longest the window went without one (its ends count; to a client frame, 14 ms)        |
| `choked`          | snapshots the server said it held back (`rate`, or a backed-up transport). A client sets its `rate` with a `join` command: `{ at: 0, cmd: "rate 2000" }`                             |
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

## For the baseline (step 9.5)

More that a script can ask for. All are off unless asked.

| script field          | what                                                                                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ticrate`             | the room's `-ticrate`: seconds per server frame, 0.05 by default                                                                                                                                                               |
| `impair`              | where profiles are applied: `"cvars"` (default, as above) or `"socket"`                                                                                                                                                        |
| client `probe`        | `{ every }`: sends an impulse or a jump every `every` seconds, which must exceed the round trip plus a server frame. For a player standing still, with no `moves`; needs an axe and a shotgun (LibreQuake, not Icaro's base) |

The two differ in where they act. `"cvars"` holds a move above the transport
driver: the client records the sequence it goes with when it is sent, and holds
each ack back with the snapshot it came on. Each delay still ends on a client
frame, and the driver's own counts (such as the WebSocket server's unacked
packet limit) see a client that reads on time. `"socket"` (`impair.ts`) holds
and drops WebSocket frames below the driver, and its `lag` isn't rounded up. A
WebSocket would stall rather than lose a frame: its `loss` stands for the
datagram transports'. The two are close, not equal: at 20 Hz, 4 clients and
`lag: 100` or `200`, error p95 was 5.5 and 5.4 units with the cvars against
5.0 and 4.8 with the socket, and ping about 16 to 20 ms higher, so use
`"socket"` where that matters. The prediction and ping numbers taken with the cvars in
`docs/netplay-baseline-2026-12.md` (finding 2) predate that recording and are
too high and too low respectively.

Results also give `room` per run (`seconds`, `ticks`, `cpuMs`, `tickMeanMs`,
`tickP95Ms`, `tickMaxMs`: the whole process's CPU time over the window, and the
wall time inside the server frame; `room_preload.ts` also reports `tickP99Ms` and
the room's memory, for `tools/room/room_bench.js`), and per client:

| field    | what                                                                                                                                                  |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `errors` | every prediction error behind `predictionError`                                                                                                       |
| `corrections` | every frame's value behind `viewCorrection`                                                                                                           |
| `replays` | every frame's value behind `replayCorrection` |
| `ping`   | the client's own round trip estimate, ms (`CL_CalcPing`)                                                                                              |
| `frames` | client frames in the window                                                                                                                           |
| `drawn`  | units another moving player moved on screen per frame: `extrapolated` (as drawn, whatever `cl_predict_players` selects) and `interpolated` (worked out: one server frame behind), `metrics.ts` |
| `inputs` | with a `probe`: `impulse`, `tap`, `hold` as `sent` and `arrived` (seen in the server's state), and `effects`, seconds to each, -1 if never             |

`scenarios/baseline.js` is the Phase 9 baseline's matrix; its header says how to
run it and print its tables. `scenarios/movers.js` measures prediction on a lift
and at a pair of sliding doors; its header says how to run it.
