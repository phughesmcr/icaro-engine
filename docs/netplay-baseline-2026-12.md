# Netplay baseline, December 2026 (Phase 9, step 9.5)

Built; status and open work: [netplay](wiki/netplay.md). Full text with history: `git show fe7b366:docs/netplay-baseline-2026-12.md`.

What netplay does before any of 9.8 to 9.15, as measured by the harness
(`tools/netplay/README.md`) on LibreQuake deathmatch maps. The gaps are the
design note's (`archive/multiplayer-design-2026-12.md`).

**Read this first:**

- Every table is from a room with the `deathmatch` cvar
  **registered by the harness**, which production rooms did not do when these
  were measured: on these maps their players telefragged each other (finding 1
  below). Rooms now register it, and the harness no longer has the option or
  the `stock` cell.
- Latency and loss are applied **at the client's WebSocket** (`impair:
  "socket"`), not by the `net_fakelag` cvars, which distort prediction (finding
  2). This departs from decision 5.
- `lag` is each way: lag 100 adds about 200 ms of round trip.

## Method

- Code: `b1c168a` (on `dev` `8558101`). Apple M4 Pro, Deno 2.9.8, room and
  clients on one Mac that other sessions were also using (load average 0.8 to
  7.3).
- Matrix: `tools/netplay/scenarios/baseline.js`, 128 cells, no failed runs.
  `lqdm7` (a few cells on `lqdm2`), 2, 4 and 8 clients, lag 0, 50, 100 and 200,
  profiles clean, bad (jitter 20, loss 5), jitter only and loss only, rooms at
  `sys_ticrate` 0.05 (20 Hz) and 0.0139 (72 Hz).
- Seeds: `1000 + 100 × run`. Runs: movement 3 (9.6 s), inputs 2 (24 s), lift 5.
  A range is the lowest to highest run (or cell, where it says so). Spawn points
  are not seeded.
- A client that died, had its records overwritten or had too few acks is left
  out and counted in the row's note.
- Noise floor: the reference cell (4 clients, lag 0, clean, 20 Hz), run four
  times across the sweep, has prediction error p95 4.2 to 5.9 per run.

Rerun (about three and a half hours; resumable, appends to the results file):

```bash
deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno --allow-sys=loadavg tools/netplay/scenarios/baseline.js results.jsonl
```

Add `--report` to print the report's tables from the file, `--list` for the
cells and `--only=<regex>` for some of them.

### Limits

- Socket loss drops unreliable frames, standing for WebTransport and WebRTC
  datagrams. A real WebSocket would stall instead. Nothing here ran on a real
  network, WebTransport or WebRTC.
- Headless clients at 66 to 70 frames per second; nothing was looked at in a
  browser.
- "One behind" is the harness's simulation of drawing one snapshot late, not
  engine code.
- Prediction error is measured per acknowledged move. What the view does with a
  correction (the snap) is not measured.
- The largest errors (30 to 90 units) were unexplained outliers; use p95 and p99.
  Re-measured at the 60 Hz tick (#1004), they were mostly the client sticking
  on angled walls, fixed in #1006; the few that remain are in
  [netplay](wiki/netplay.md#open-issues).
- The lift cells run on `lqdm11` patched to spawn one player on a `func_plat`.

## Results

### G11, lifts: confirmed

One client riding a `func_plat`, 5 runs, every ack off by more than 1 unit:

| room  | speed 100 | speed 150 | speed 400 |
| ----- | --------- | --------- | --------- |
| 20 Hz | 5.2       | 7.8       | 20.7      |
| 72 Hz | 1.6       | 2.4       | 6.3       |

Mean error, units, lag 0 (lag 100 is the same at speeds 100 and 150): about the
lift's speed times one server tick, so latency does not matter. Doors were not
measured. By decision 8, G11 gets a row.

## Thresholds for 9.8 to 9.13

Each is a cell mean over its runs, from the same scenario, and lies outside
today's run-to-run range. Rerun the same cells before and after on one machine.

| step | cells | today | done when |
| ---- | ----- | ----- | --------- |
| 9.8  | `input`, 20 Hz, clean, 2/4/8 clients, every lag | impulse 29 %, tap 25 % | every impulse, tap and held jump arrives (100 %) |
| 9.8  | `input`, 20 Hz, loss only | impulse 31 %, tap 21 % | impulse and tap at least 85 %, pooled over the lags (today's 72 Hz room: 93 and 97 %, its worst cell 90 %) |
| 9.9  | `move`, 20 Hz, clean, every lag | per-frame step p95 13 to 18, up to 72 % of frames still | p95 at most 7 units per client frame, at most 5 % still |
| 9.9  | the same, bad | 14 to 21, up to 74 % still | p95 at most 8, at most 10 % still |
| 9.10 | `move`, 20 Hz, clean, lag 100, 2/4/8 | error p95 4.9 to 5.1 | p95 at most 1.5 units |
| 9.11 | `move`, 72 Hz (apart from G2), jitter only, lag 100 | p95 5.0, 12 % of acks over 4 units | p95 at most 1.5, at most 3 % over 4 units; after 9.10, the same at 20 Hz |
| 9.11 | the same, bad (loss alone costs p95 0.9 and 2.6 %) | p95 5.1 to 5.3, 13 to 15 % over 4 units | p95 at most 2, at most 5 % over 4 units |
| 9.13 | `move`, 8 clients, 20 Hz | 2.8 to 4.3 KB/s down per client, 2.0 to 2.2 up | default rate: down stays in that range; a lower `rate`: down at most 1.1 times it |

- **9.9** is measured on the **per-frame drawn step** (the report's "today"
  column reads whatever the engine draws). The step per snapshot that the plan
  names is the server's movement, which interpolation cannot change.
- **9.11, "no snap larger than its bound":** no bound can be set from this
  baseline. 9.11 has to add a measure of the drawn view's correction; p99 error
  today is 6 to 16 units.
- **9.12** needs no number: its counters are tested directly.
- **9.13, "without stalls"** needs a longest gap between snapshots, which the
  harness does not report yet. The move flood limit must pass about 72 moves a
  second with the bunching that jitter causes.

## Gaps ranked

1. **G1:** most weapon switches and jump taps are lost on a 20 Hz room (9.8).
2. **Dedicated rooms ignored deathmatch** (finding 1, since fixed).
3. **G3:** remote players move in 20 Hz jumps at any real latency (9.9).
4. **G4:** jitter mispredicts; the snap is unmeasured (9.11).
5. **G2:** about 5 units of error at p95 on a 20 Hz room, always (9.10).
6. **G11:** riding a lift is off by speed times tick, always (needs a row).
7. G5, G10 and G7 (9.12, 9.13), then G8.

The order is by what a player would notice, which is a judgement: no one
play-tested these.

## Other findings

1. **A dedicated room never registered `deathmatch`** (since fixed).
   `apps/room-server/game_server.ts` set the cvar's value only, so QuakeC's
   `cvar("deathmatch")` read 0. On LibreQuake every player spawned on
   `info_player_start` and they killed each other: in the `stock` cell all 12
   clients died.
2. **`net_fakelag` distorts prediction** (since fixed, #614: a delayed move is
   recorded with the sequence the driver sends it with, and each ack is held
   back with the snapshot it came on; the cvar numbers in the table below
   predate the fix). It queues a move above the driver,
   but `clSendMove` records `cls.netcon.sendSequence` before the driver
   advances it, so acks map to newer moves. 4 clients, clean:

   | room, impairment | error p95 at lag 0 / 100 / 200 | client ping, ms, at lag 100 |
   | ---------------- | ------------------------------ | --------------------------- |
   | 20 Hz, socket    | 4.7 / 4.9 / 4.8                | 218 to 224                  |
   | 20 Hz, cvars     | 4.6 / 6.6 / 9.4                | 41 to 46                    |
   | 72 Hz, socket    | 0.6 / 0.6 / 0.9                | 216 to 224                  |
   | 72 Hz, cvars     | 0.5 / 1.0 / 4.1                | 45 to 46                    |

   Any lagged prediction or ping number taken with the cvars is affected.
   After the fix, rerun at lag 200, 4 clients, clean, `cvars` against `socket`:
   error p95 5.4 against 4.8 at 20 Hz (0.5 against 1.5 at 72 Hz, where the
   socket also meets finding 3), client ping 426 to 446 ms against 415 to 423.
3. **The WebSocket server drops snapshots at high latency and tick rate**
   (since raised: the limit is now 60).
   `WS_MAX_UNACKED_PACKETS = 20` was about 280 ms at 72 Hz: at a 400 ms round
   trip, acks fell from about 65 a second to 46 (clean) and one-behind drawing
   was still in 15 % of frames.
