# Netplay baseline, December 2026 (Phase 9, step 9.5)

What netplay does before any of 9.8 to 9.15, as measured by the harness
(`tools/netplay/README.md`) on LibreQuake deathmatch maps. The gaps are the
design note's (`archive/multiplayer-design-2026-12.md`).

**Read this first:**

- Every table except the `stock` row is from a room with the `deathmatch` cvar
  **registered by the harness**, which production rooms did not do when these
  were measured: on these maps their players telefragged each other (finding 1
  below). Rooms now register it, and the harness no longer has the option or
  the `stock` cell.
- Latency and loss are applied **at the client's WebSocket** (`impair:
  "socket"`), not by the `net_fakelag` cvars, which distort prediction (finding
  2). This departs from decision 5; keeping it is the maintainer's call.
- `lag` is each way: lag 100 adds about 200 ms of round trip.

## Method

- Code: `b1c168a` (on `dev` `8558101`). Apple M4 Pro, Deno 2.9.8, room and
  clients on one Mac that other sessions were also using (load average 0.8 to
  7.3, per row in the cost table).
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

Rerun (about 2 hours; resumable, appends to the results file):

```bash
deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno --allow-sys=loadavg tools/netplay/scenarios/baseline.js results.jsonl
```

Add `--report` to print the appendix's tables from the file, `--list` for the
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
- The largest errors (30 to 90 units) are unexplained outliers; use p95 and p99.
- The lift cells run on `lqdm11` patched to spawn one player on a `func_plat`.

## Results

### G1, input edges: confirmed

Share that took effect on the server, over all `lqdm7` cells (2, 4 and 8
clients, lag 0 to 200; the loss-only and 72 Hz rows are 4 clients only):

| room  | profile   | impulse            | jump tap, one frame | jump held 100 ms |
| ----- | --------- | ------------------ | ------------------- | ---------------- |
| 20 Hz | clean     | 391/1344 (29 %)    | 170/672 (25 %)      | 672/672          |
| 20 Hz | bad       | 398/1344 (30 %)    | 229/672 (34 %)      | 672/672          |
| 20 Hz | loss only | 119/384 (31 %)     | 40/192 (21 %)       | 192/192          |
| 72 Hz | clean     | 378/384 (98 %)     | 190/192 (99 %)      | 192/192          |
| 72 Hz | loss only | 359/384 (93 %)     | 186/192 (97 %)      | 192/192          |

At 20 Hz about seven impulses in ten never happen, with no loss at all. A faster
room hides most of it. At 72 Hz without loss all arrive at lag 0, and a few
vanish once the delay line is in use (94/96 at lags 50 to 200), which may be the
harness bunching moves rather than the room.

### G2, server and client step differently: confirmed

Prediction error p95 in units, clean, `lqdm7`:

| room  | lag 0      | lag 50     | lag 100    | lag 200    | acks over 1 unit |
| ----- | ---------- | ---------- | ---------- | ---------- | ---------------- |
| 20 Hz | 4.7 to 4.9 | 4.4 to 4.9 | 4.9 to 5.1 | 4.8 to 4.9 | 50 to 55 %       |
| 72 Hz | 0.6 to 0.7 | 0.5 to 0.6 | 0.6        | 0.9        | 1 to 5 %         |

Ranges are across 2, 4 and 8 clients. The error does not grow with latency and
mostly goes away when the server's step is close to the client's.

For decision 4 (b), a faster room: at 72 Hz each client downloads 2.5 to 3.5
times as much, jitter still costs about 5 units (G4), and at lag 200 the
WebSocket server's 20 unacked packet limit drops about 30 % of snapshots
(finding 3).

### G3, remote players step: confirmed, and they are mostly not extrapolated

How far a moving player (100 units/s or more) moves on screen per client frame,
p95 in units, at 20 Hz. Even motion would be about 4.4.

| profile, lag    | today        | frames not moving | one behind  | frames not moving |
| --------------- | ------------ | ----------------- | ----------- | ----------------- |
| clean, 0        | 13.1 to 13.6 | 2 %               | 5.9 to 6.4  | 1 to 3 %          |
| clean, 50 to 200| 17.3 to 18.2 | 71 to 72 %        | 5.3 to 6.5  | 1 to 2 %          |
| bad, 0          | 14.2 to 14.3 | 1 to 2 %          | 6.6 to 6.7  | 4 to 6 %          |
| bad, 50 to 200  | 18.0 to 21.1 | 71 to 74 %        | 5.7 to 6.9  | 4 to 6 %          |

The design note says remote players are extrapolated as in QW. Above a short
round trip they are not. Found by reading, and consistent with the table rather than
instrumented: `CL_SetPlayerInfo` stamps `msgtime` from the time the
snapshot **arrived** (`cl_pred.ts`, `host_timing.realtime - msec`), while QW's
`CL_ParsePlayerinfo` (`cl_ents.c`) stamps `state_time` from `parsecounttime`,
the time the acknowledged command was **sent**. `CL_SetUpPlayerPrediction`, as
in QW, takes the latency off the current time. QW's stamp is as far back, so the
two cancel; an arrival stamp isn't, so the interval to predict comes out
negative and the player stays where the last snapshot put it. At lag 50 and up, 71 % of
frames are still: one jump every 3.5 frames. 9.9 should settle this deviation,
whether it interpolates (decision 6) or not. Found here, not changed.

### G4, inferred acks: symptom confirmed, cause not isolated

4 clients, `lqdm7`, over lags 0 to 200:

| room  | profile     | error p95  | acks over 4 units |
| ----- | ----------- | ---------- | ----------------- |
| 20 Hz | clean       | 4.4 to 4.9 | 8 to 9 %          |
| 20 Hz | jitter only | 6.9 to 7.4 | 12 to 14 %        |
| 20 Hz | loss only   | 6.3 to 6.6 | 10 to 12 %        |
| 72 Hz | clean       | 0.5 to 0.9 | 0.2 to 1.2 %      |
| 72 Hz | jitter only | 4.9 to 5.0 | 12 %              |
| 72 Hz | loss only   | 0.8 to 1.2 | 1.6 to 2.9 %      |

Latency alone costs little. At 72 Hz, jitter is what breaks prediction, by
about one 13.9 ms move of travel, and loss costs far less. At 20 Hz, on top of
G2's error, loss alone raises it nearly as much as jitter does. That fits a replay that starts from a guessed move, but jitter also
bunches moves on the server, which keeps only the newest (G1), and the harness
does not separate the two. The view snap was not measured.

### G11, lifts: confirmed

One client riding a `func_plat`, 5 runs, every ack off by more than 1 unit:

| room  | speed 100 | speed 150 | speed 400 |
| ----- | --------- | --------- | --------- |
| 20 Hz | 5.2       | 7.8       | 20.7      |
| 72 Hz | 1.6       | 2.4       | 6.3       |

Mean error, units, lag 0 (lag 100 is the same at speeds 100 and 150): about the
lift's speed times one server tick, so latency does not matter. Doors were not
measured. By decision 8, G11 gets a row.

### Cost

`lqdm7`, per client, over all lags and profiles (lowest to highest run):

| room  | clients | down, KB/s  | up, KB/s   | room CPU, % of a core | CPU ms per tick |
| ----- | ------- | ----------- | ---------- | --------------------- | --------------- |
| 20 Hz | 2       | 1.4 to 1.9  | 2.0 to 2.2 | 2.6 to 5.2            | 1.3 to 2.6      |
| 20 Hz | 4       | 1.7 to 2.9  | 1.9 to 2.1 | 2.9 to 6.3            | 1.5 to 3.2      |
| 20 Hz | 8       | 2.8 to 4.3  | 2.0 to 2.2 | 5.0 to 7.6            | 2.6 to 3.9      |
| 72 Hz | 2       | 3.6 to 6.6  | 2.0 to 2.2 | 5.6 to 8.0            | 0.8 to 1.1      |
| 72 Hz | 4       | 4.6 to 10.1 | 2.0 to 2.2 | 5.6 to 10.5           | 0.8 to 1.5      |
| 72 Hz | 8       | 6.8 to 14.8 | 2.0 to 2.2 | 7.8 to 12.5           | 1.1 to 1.8      |

This agrees with `archive/always-on-hosting.md` (e1m1 and `start`, bots, the same
machine): 1.3 to 2.6 KB/s down per player at 4, 2.2 KB/s up, 2.6 to 5.0 % of a
core for 4 bots and 3.8 to 6.2 % for 8.

### The other gaps (not measured; checked by reading)

- **G5, no diagnostics: confirmed.** No `showpackets`, `showdrop` or netgraph.
- **G7: confirmed in part.** `net_messagetimeout` is 300 and the ping is
  `sv.time` minus a float the client sends. For floods,
  `SV_ReadClientMessage` does read at most 10 messages per client per frame;
  there is no limit on moves over time.
- **G8, no spectators: confirmed.**
- **G9, no fake latency: closed** by #597, with the caveat in finding 2.
- **G10, no `rate`: confirmed.**
- **G12:** not a gap; not measured.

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
   `server/game_server.ts` set the cvar's value only, so QuakeC's
   `cvar("deathmatch")` read 0. On LibreQuake every player spawned on
   `info_player_start` and they killed each other: in the `stock` cell all 12
   clients died. Rechecked with `dev` `8f79df9` (#605's spawn selection
   included) merged: `stock` again lost all 12, and the reference cell gave p95
   5.0 (4.5 to 5.5).
2. **`net_fakelag` distorts prediction** (since fixed, #614: a delayed move is
   recorded with the sequence the driver sends it with, and each ack is held
   back with the snapshot it came on; the cvar numbers in the table below
   predate the fix). It queues a move above the driver,
   but `CL_SendMove` records `cls.netcon.sendSequence` before the driver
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
3. **The WebSocket server drops snapshots at high latency and tick rate.**
   `WS_MAX_UNACKED_PACKETS = 20` is about 280 ms at 72 Hz: at a 400 ms round
   trip, acks fall from about 65 a second to 46 (clean) and one-behind drawing
   is still in 15 % of frames.

## Appendix: the report

As printed by `--report` from the sweep's results.


### Prediction error (units)

| map | clients | lag | profile | Hz | clients counted | mean (runs) | p50 | p95 (runs) | p99 | max | >1 % | >4 % | >16 % | acks/s | client ping ms | note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lqdm7 | 4 | 0 | clean | 20 | 11/12 | 1.58 (1.44–1.69) | 0.9 | 4.6 (4.3–4.9) | 9.4 | 32 | 48 | 8.8 | 0.8 | 20 | 17–20 | reference-start, 1 died |
| lqdm7 | 2 | 0 | clean | 20 | 6/6 | 1.81 (1.43–2.09) | 1.2 | 4.7 (4.3–5.3) | 16.5 | 58 | 52 | 8.5 | 1.2 | 20 | 17–20 |  |
| lqdm7 | 2 | 0 | bad | 20 | 6/6 | 2.36 (2.16–2.50) | 1.7 | 7.9 (7.6–8.6) | 16.2 | 36 | 55 | 17.9 | 1.1 | 18 | 36–43 |  |
| lqdm7 | 2 | 50 | clean | 20 | 6/6 | 1.87 (1.62–2.21) | 1.5 | 4.9 (4.6–4.9) | 15.6 | 35 | 55 | 9.7 | 1.0 | 20 | 118–120 |  |
| lqdm7 | 2 | 50 | bad | 20 | 6/6 | 2.23 (1.85–2.69) | 0.9 | 7.9 (7.3–11.8) | 17.9 | 37 | 49 | 15.5 | 1.9 | 18 | 140–144 |  |
| lqdm7 | 2 | 100 | clean | 20 | 5/6 | 1.87 (1.77–1.91) | 1.5 | 5.1 (5.1–5.8) | 11.6 | 34 | 55 | 10.1 | 0.9 | 20 | 217–220 | 1 died |
| lqdm7 | 2 | 100 | bad | 20 | 5/6 | 2.26 (1.86–2.46) | 1.7 | 7.5 (7.2–7.8) | 12.9 | 59 | 56 | 15.3 | 0.7 | 18 | 237–245 | 1 died |
| lqdm7 | 2 | 200 | clean | 20 | 6/6 | 1.76 (1.42–2.15) | 1.3 | 4.9 (4.1–6.5) | 8.3 | 90 | 53 | 8.2 | 0.6 | 20 | 417–419 |  |
| lqdm7 | 2 | 200 | bad | 20 | 6/6 | 2.23 (1.99–2.44) | 1.5 | 7.2 (7.0–7.5) | 16.4 | 73 | 55 | 14.7 | 1.2 | 18 | 435–445 |  |
| lqdm7 | 4 | 0 | clean | 20 | 10/12 | 1.64 (1.51–1.73) | 1.2 | 4.7 (4.2–5.5) | 8.9 | 27 | 53 | 8.0 | 0.5 | 20 | 18–20 | 2 died |
| lqdm7 | 4 | 0 | bad | 20 | 11/12 | 2.22 (2.09–2.34) | 1.5 | 7.7 (7.6–7.8) | 16.1 | 38 | 54 | 15.8 | 1.1 | 18 | 36–45 | 1 died |
| lqdm7 | 4 | 50 | clean | 20 | 11/12 | 1.53 (1.51–1.56) | 1.0 | 4.4 (4.2–4.9) | 7.6 | 18 | 50 | 8.0 | 0.4 | 20 | 117–121 | 1 died |
| lqdm7 | 4 | 50 | bad | 20 | 10/12 | 2.07 (1.79–2.47) | 1.3 | 7.3 (6.6–8.1) | 12.4 | 51 | 53 | 15.4 | 0.6 | 18 | 137–143 | 2 died |
| lqdm7 | 4 | 100 | clean | 20 | 11/12 | 1.64 (1.56–1.70) | 1.2 | 4.9 (4.9–5.1) | 8.4 | 32 | 52 | 8.8 | 0.6 | 20 | 218–224 | 1 died |
| lqdm7 | 4 | 100 | bad | 20 | 9/12 | 2.21 (2.08–2.35) | 1.4 | 7.6 (7.5–7.7) | 16.1 | 58 | 54 | 16.7 | 1.0 | 18 | 239–242 | 3 died |
| lqdm7 | 4 | 200 | clean | 20 | 11/12 | 1.58 (1.53–1.63) | 1.0 | 4.8 (4.5–5.0) | 8.2 | 31 | 50 | 8.7 | 0.5 | 20 | 416–420 | 1 died |
| lqdm7 | 4 | 200 | bad | 20 | 10/12 | 1.94 (1.77–2.10) | 1.2 | 7.3 (6.9–7.5) | 12.5 | 38 | 52 | 13.5 | 0.8 | 19 | 434–448 | 2 died |
| lqdm7 | 8 | 0 | clean | 20 | 23/24 | 1.67 (1.66–1.69) | 1.1 | 4.9 (4.7–5.3) | 10.0 | 39 | 52 | 8.4 | 0.9 | 20 | 17–21 | 1 died |
| lqdm7 | 8 | 0 | bad | 20 | 21/24 | 2.07 (1.92–2.20) | 1.2 | 7.5 (6.7–8.1) | 16.2 | 36 | 52 | 14.4 | 1.1 | 19 | 37–45 | 3 died |
| lqdm7 | 8 | 50 | clean | 20 | 24/24 | 1.64 (1.59–1.71) | 1.2 | 4.8 (4.7–4.9) | 8.0 | 61 | 52 | 9.0 | 0.5 | 20 | 118–121 |  |
| lqdm7 | 8 | 50 | bad | 20 | 21/24 | 2.04 (1.96–2.12) | 1.4 | 7.3 (7.0–7.4) | 12.2 | 37 | 54 | 14.9 | 0.7 | 19 | 136–145 | 3 died |
| lqdm7 | 8 | 100 | clean | 20 | 21/24 | 1.74 (1.67–1.84) | 1.3 | 5.1 (4.9–5.5) | 13.8 | 57 | 53 | 9.2 | 0.9 | 20 | 217–222 | 3 died |
| lqdm7 | 8 | 100 | bad | 20 | 20/24 | 2.09 (2.04–2.16) | 1.3 | 7.2 (7.1–7.4) | 13.8 | 42 | 53 | 15.5 | 0.8 | 19 | 236–244 | 4 died |
| lqdm7 | 8 | 200 | clean | 20 | 21/24 | 1.69 (1.66–1.72) | 1.2 | 4.9 (4.9–5.0) | 8.8 | 59 | 52 | 8.8 | 0.7 | 20 | 417–423 | 3 died |
| lqdm7 | 8 | 200 | bad | 20 | 22/24 | 2.10 (2.03–2.22) | 1.4 | 7.5 (7.2–7.8) | 16.1 | 35 | 53 | 14.8 | 1.1 | 19 | 430–447 | 2 died |
| lqdm7 | 2 | 0 | clean | 72 | 5/6 | 0.22 (0.14–0.27) | 0.1 | 0.6 (0.5–0.7) | 1.1 | 30 | 1 | 0.4 | 0.3 | 64 | 21–26 | 1 died |
| lqdm7 | 2 | 0 | bad | 72 | 5/6 | 1.27 (1.22–1.36) | 0.2 | 5.2 (5.2–5.4) | 9.8 | 34 | 25 | 14.9 | 0.6 | 42 | 33–37 | 1 died |
| lqdm7 | 2 | 50 | clean | 72 | 5/6 | 0.20 (0.19–0.24) | 0.1 | 0.5 (0.4–0.7) | 3.4 | 29 | 2 | 0.8 | 0.1 | 67 | 115–117 | 1 died |
| lqdm7 | 2 | 50 | bad | 72 | 6/6 | 1.01 (0.96–1.09) | 0.1 | 5.1 (5.0–5.3) | 8.3 | 37 | 21 | 11.8 | 0.3 | 43 | 134–138 |  |
| lqdm7 | 2 | 100 | clean | 72 | 5/6 | 0.17 (0.16–0.19) | 0.1 | 0.6 (0.5–0.6) | 1.1 | 5 | 1 | 0.3 | 0.0 | 65 | 217–225 | 1 died |
| lqdm7 | 2 | 100 | bad | 72 | 6/6 | 1.23 (1.06–1.33) | 0.2 | 5.3 (5.2–5.4) | 9.5 | 34 | 24 | 14.7 | 0.7 | 42 | 229–237 |  |
| lqdm7 | 2 | 200 | clean | 72 | 4/6 | 0.33 (0.28–0.37) | 0.1 | 0.9 (0.9–1.0) | 4.1 | 30 | 5 | 1.1 | 0.3 | 46 | 414–418 | 2 died |
| lqdm7 | 2 | 200 | bad | 72 | 5/6 | 1.15 (1.07–1.31) | 0.2 | 5.3 (5.0–5.5) | 7.4 | 19 | 26 | 13.2 | 0.3 | 31 | 433–439 | 1 died |
| lqdm7 | 4 | 0 | clean | 72 | 11/12 | 0.20 (0.16–0.26) | 0.1 | 0.6 (0.5–0.7) | 0.9 | 33 | 1 | 0.2 | 0.1 | 64 | 19–27 | 1 died |
| lqdm7 | 4 | 0 | bad | 72 | 12/12 | 1.17 (1.09–1.21) | 0.1 | 5.3 (5.1–5.4) | 9.0 | 35 | 23 | 14.7 | 0.3 | 42 | 31–38 |  |
| lqdm7 | 4 | 50 | clean | 72 | 10/12 | 0.24 (0.20–0.29) | 0.1 | 0.5 (0.5–0.6) | 3.3 | 35 | 1 | 0.7 | 0.2 | 67 | 114–121 | 2 died |
| lqdm7 | 4 | 50 | bad | 72 | 10/12 | 1.15 (1.02–1.33) | 0.1 | 5.2 (5.1–5.5) | 9.3 | 19 | 24 | 14.4 | 0.3 | 43 | 129–138 | 2 died |
| lqdm7 | 4 | 100 | clean | 72 | 11/12 | 0.25 (0.21–0.32) | 0.1 | 0.6 (0.6–0.6) | 2.5 | 36 | 2 | 0.8 | 0.2 | 66 | 216–224 | 1 died |
| lqdm7 | 4 | 100 | bad | 72 | 11/12 | 1.10 (1.06–1.16) | 0.1 | 5.2 (5.1–5.3) | 9.1 | 37 | 22 | 13.3 | 0.4 | 43 | 231–238 | 1 died |
| lqdm7 | 4 | 200 | clean | 72 | 12/12 | 0.30 (0.29–0.32) | 0.1 | 0.9 (0.8–0.9) | 4.2 | 29 | 4 | 1.2 | 0.1 | 46 | 416–419 |  |
| lqdm7 | 4 | 200 | bad | 72 | 9/12 | 0.99 (0.91–1.10) | 0.2 | 4.9 (4.6–5.0) | 6.3 | 17 | 23 | 10.6 | 0.4 | 32 | 432–439 | 3 died |
| lqdm7 | 8 | 0 | clean | 72 | 21/24 | 0.23 (0.23–0.24) | 0.1 | 0.7 (0.7–0.7) | 1.1 | 34 | 1 | 0.2 | 0.1 | 62 | 16–22 | 3 died |
| lqdm7 | 8 | 0 | bad | 72 | 19/24 | 1.11 (1.08–1.18) | 0.2 | 5.2 (5.1–5.2) | 8.1 | 34 | 23 | 13.4 | 0.3 | 43 | 30–38 | 5 died |
| lqdm7 | 8 | 50 | clean | 72 | 23/24 | 0.28 (0.25–0.30) | 0.1 | 0.6 (0.6–0.7) | 3.9 | 36 | 2 | 0.9 | 0.2 | 66 | 116–118 | 1 died |
| lqdm7 | 8 | 50 | bad | 72 | 22/24 | 1.14 (1.10–1.18) | 0.2 | 5.2 (5.2–5.2) | 9.5 | 19 | 23 | 13.3 | 0.5 | 43 | 132–139 | 2 died |
| lqdm7 | 8 | 100 | clean | 72 | 21/24 | 0.22 (0.21–0.24) | 0.1 | 0.6 (0.6–0.6) | 2.5 | 32 | 2 | 0.6 | 0.0 | 65 | 216–220 | 3 died |
| lqdm7 | 8 | 100 | bad | 72 | 22/24 | 1.11 (1.06–1.16) | 0.2 | 5.1 (5.1–5.2) | 8.4 | 33 | 23 | 13.2 | 0.3 | 43 | 232–239 | 2 died |
| lqdm7 | 8 | 200 | clean | 72 | 22/24 | 0.34 (0.29–0.36) | 0.1 | 0.9 (0.8–1.0) | 4.3 | 35 | 5 | 1.4 | 0.2 | 46 | 412–421 | 2 died |
| lqdm7 | 8 | 200 | bad | 72 | 19/24 | 1.08 (1.03–1.13) | 0.2 | 5.0 (4.8–5.1) | 7.3 | 25 | 25 | 11.2 | 0.4 | 31 | 429–442 | 5 died |
| lqdm7 | 4 | 0 | clean | 20 | 12/12 | 1.79 (1.65–1.95) | 1.2 | 5.0 (4.4–5.9) | 12.8 | 39 | 54 | 9.6 | 1.0 | 20 | 18–20 | reference-middle |
| lqdm7 | 4 | 0 | jitter | 20 | 12/12 | 2.10 (2.00–2.17) | 1.6 | 7.4 (6.9–7.6) | 11.8 | 54 | 55 | 14.1 | 0.8 | 20 | 36–41 |  |
| lqdm7 | 4 | 0 | loss | 20 | 11/12 | 1.77 (1.66–1.87) | 1.1 | 6.3 (6.0–6.5) | 11.0 | 38 | 51 | 10.4 | 0.6 | 18 | 19–22 | 1 died |
| lqdm7 | 4 | 50 | jitter | 20 | 10/12 | 1.98 (1.75–2.10) | 1.4 | 7.0 (6.6–7.3) | 16.3 | 33 | 54 | 12.6 | 1.2 | 20 | 136–141 | 2 died |
| lqdm7 | 4 | 50 | loss | 20 | 12/12 | 1.92 (1.78–2.17) | 1.4 | 6.6 (5.8–7.6) | 16.1 | 32 | 54 | 11.6 | 1.4 | 18 | 117–122 |  |
| lqdm7 | 4 | 100 | jitter | 20 | 12/12 | 1.91 (1.90–1.91) | 1.4 | 6.9 (6.6–7.3) | 8.7 | 55 | 54 | 12.2 | 0.5 | 20 | 235–243 |  |
| lqdm7 | 4 | 100 | loss | 20 | 12/12 | 1.85 (1.66–2.00) | 1.4 | 6.3 (5.3–6.8) | 12.9 | 37 | 54 | 10.9 | 0.8 | 18 | 217–221 |  |
| lqdm7 | 4 | 200 | jitter | 20 | 11/12 | 2.04 (1.89–2.25) | 1.5 | 7.3 (7.1–7.3) | 16.2 | 35 | 54 | 13.9 | 1.1 | 20 | 433–442 | 1 died |
| lqdm7 | 4 | 200 | loss | 20 | 11/12 | 1.90 (1.83–2.01) | 1.4 | 6.6 (6.5–6.8) | 13.6 | 35 | 53 | 11.1 | 0.9 | 19 | 416–422 | 1 died |
| lqdm7 | 4 | 0 | jitter | 72 | 11/12 | 1.01 (0.90–1.07) | 0.1 | 4.9 (4.8–5.0) | 6.3 | 27 | 22 | 11.9 | 0.3 | 45 | 31–37 | 1 died |
| lqdm7 | 4 | 0 | loss | 72 | 12/12 | 0.41 (0.31–0.51) | 0.1 | 0.8 (0.7–1.4) | 5.7 | 36 | 4 | 2.9 | 0.5 | 59 | 19–28 |  |
| lqdm7 | 4 | 50 | jitter | 72 | 9/12 | 0.98 (0.86–1.10) | 0.2 | 5.0 (4.9–5.1) | 6.2 | 17 | 20 | 12.2 | 0.2 | 45 | 130–137 | 3 died |
| lqdm7 | 4 | 50 | loss | 72 | 10/12 | 0.33 (0.31–0.35) | 0.1 | 0.8 (0.7–1.0) | 5.1 | 17 | 4 | 2.5 | 0.1 | 61 | 114–118 | 2 died |
| lqdm7 | 4 | 100 | jitter | 72 | 11/12 | 1.00 (0.99–1.01) | 0.2 | 5.0 (4.9–5.1) | 6.1 | 17 | 21 | 12.3 | 0.2 | 45 | 233–237 | 1 died |
| lqdm7 | 4 | 100 | loss | 72 | 11/12 | 0.35 (0.34–0.36) | 0.1 | 0.9 (0.8–0.9) | 5.2 | 18 | 4 | 2.6 | 0.1 | 60 | 216–222 | 1 died |
| lqdm7 | 4 | 200 | jitter | 72 | 10/12 | 1.04 (0.99–1.11) | 0.2 | 5.0 (5.0–5.0) | 6.0 | 17 | 23 | 12.0 | 0.3 | 35 | 431–437 | 2 died |
| lqdm7 | 4 | 200 | loss | 72 | 9/12 | 0.35 (0.33–0.38) | 0.1 | 1.2 (1.1–1.2) | 4.5 | 20 | 6 | 1.6 | 0.1 | 43 | 415–419 | 3 died |
| lqdm2 | 4 | 0 | clean | 20 | 12/12 | 1.55 (1.52–1.59) | 1.3 | 4.3 (4.2–4.4) | 7.6 | 16 | 55 | 7.1 | 0.0 | 20 | 17–21 |  |
| lqdm2 | 4 | 0 | bad | 20 | 12/12 | 2.15 (2.11–2.22) | 1.7 | 7.5 (7.0–7.8) | 11.0 | 18 | 58 | 15.4 | 0.3 | 18 | 38–47 |  |
| lqdm2 | 4 | 100 | clean | 20 | 12/12 | 1.58 (1.51–1.65) | 1.3 | 4.7 (4.3–5.3) | 7.7 | 26 | 53 | 7.6 | 0.3 | 20 | 217–220 |  |
| lqdm2 | 4 | 100 | bad | 20 | 12/12 | 2.11 (2.01–2.21) | 1.6 | 7.6 (7.1–7.8) | 10.0 | 18 | 55 | 16.3 | 0.2 | 18 | 234–246 |  |
| lqdm2 | 4 | 0 | clean | 72 | 12/12 | 0.17 (0.16–0.19) | 0.1 | 0.5 (0.5–0.6) | 0.8 | 16 | 0 | 0.1 | 0.0 | 65 | 17–25 |  |
| lqdm2 | 4 | 0 | bad | 72 | 12/12 | 1.18 (1.14–1.22) | 0.2 | 5.2 (5.2–5.3) | 7.2 | 18 | 25 | 14.9 | 0.1 | 42 | 34–39 |  |
| lqdm2 | 4 | 100 | clean | 72 | 12/12 | 0.22 (0.21–0.24) | 0.1 | 0.6 (0.6–0.7) | 2.2 | 17 | 2 | 0.5 | 0.0 | 64 | 217–223 |  |
| lqdm2 | 4 | 100 | bad | 72 | 12/12 | 1.21 (1.15–1.31) | 0.2 | 5.4 (5.3–5.5) | 9.7 | 18 | 24 | 14.4 | 0.2 | 42 | 234–240 |  |
| lqdm7 | 4 | 0 | clean | 20 | 10/12 | 1.33 (1.22–1.42) | 0.6 | 4.6 (4.6–4.8) | 7.7 | 28 | 41 | 7.8 | 0.4 | 20 | 18–21 | cvars, 2 died |
| lqdm7 | 4 | 100 | clean | 20 | 10/12 | 2.29 (2.13–2.34) | 1.2 | 6.6 (6.5–7.1) | 12.3 | 31 | 53 | 24.0 | 0.8 | 20 | 41–46 | cvars, 2 died |
| lqdm7 | 4 | 200 | clean | 20 | 9/12 | 3.21 (3.10–3.27) | 2.4 | 9.4 (8.9–10.0) | 17.0 | 30 | 63 | 35.2 | 1.8 | 19 | 34–40 | cvars, 3 died |
| lqdm7 | 4 | 0 | clean | 72 | 12/12 | 0.23 (0.18–0.32) | 0.1 | 0.5 (0.5–0.6) | 0.9 | 34 | 1 | 0.3 | 0.2 | 64 | 29–30 | cvars |
| lqdm7 | 4 | 100 | clean | 72 | 10/12 | 0.45 (0.42–0.47) | 0.2 | 1.0 (0.9–1.4) | 4.9 | 16 | 5 | 2.1 | 0.0 | 63 | 45–46 | cvars, 2 died |
| lqdm7 | 4 | 200 | clean | 72 | 12/12 | 0.80 (0.74–0.86) | 0.3 | 4.1 (4.0–4.2) | 6.4 | 18 | 14 | 5.5 | 0.1 | 57 | 44–46 | cvars |
| lqdm7 | 4 | 0 | clean | 20 | 0/12 | 0.00 (0.00–0.00) | 0.0 | 0.0 (0.0–0.0) | 0.0 | 0 | 0 | 0.0 | 0.0 | 0 | - | stock, 12 died |
| lqdm7 | 4 | 0 | clean | 20 | 11/12 | 1.46 (1.39–1.58) | 0.7 | 5.0 (4.7–5.7) | 10.1 | 33 | 42 | 9.3 | 0.9 | 19 | 19–21 | reference-end, 1 died |

### Remote players on screen (units per client frame, while moving)

| map | clients | lag | profile | Hz | clients that saw | frames | per snapshot p50 | ideal | today p95 (clients) | today stalled % | one behind p95 (clients) | one behind stalled % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lqdm7 | 2 | 0 | clean | 20 | 6 | 1335 | 10.7 | 4.5 | 13.1 (12.1–14.7) | 2 | 5.9 (5.4–6.8) | 3 |
| lqdm7 | 2 | 0 | bad | 20 | 6 | 1795 | 10.4 | 4.4 | 14.3 (12.5–17.0) | 1 | 6.7 (5.5–8.4) | 6 |
| lqdm7 | 2 | 50 | clean | 20 | 6 | 1541 | 13.3 | 4.3 | 17.7 (16.6–18.2) | 71 | 5.7 (5.1–6.5) | 1 |
| lqdm7 | 2 | 50 | bad | 20 | 6 | 1235 | 11.1 | 4.4 | 21.1 (18.2–27.3) | 72 | 6.9 (5.6–9.1) | 5 |
| lqdm7 | 2 | 100 | clean | 20 | 5 | 1071 | 9.7 | 3.9 | 17.3 (16.6–18.1) | 72 | 5.3 (5.0–5.5) | 1 |
| lqdm7 | 2 | 100 | bad | 20 | 4 | 849 | 7.8 | 4.4 | 18.0 (17.2–18.7) | 73 | 5.7 (5.5–6.2) | 4 |
| lqdm7 | 2 | 200 | clean | 20 | 6 | 1703 | 10.4 | 4.3 | 17.5 (16.6–18.2) | 72 | 5.7 (5.2–6.6) | 2 |
| lqdm7 | 2 | 200 | bad | 20 | 6 | 1740 | 11.7 | 4.4 | 18.3 (17.2–19.9) | 73 | 6.2 (5.5–7.9) | 4 |
| lqdm7 | 4 | 0 | clean | 20 | 10 | 6497 | 11.4 | 4.5 | 13.6 (12.4–18.8) | 2 | 6.3 (5.6–9.4) | 1 |
| lqdm7 | 4 | 0 | bad | 20 | 11 | 7206 | 9.6 | 4.3 | 14.2 (12.6–16.2) | 2 | 6.6 (5.6–9.3) | 6 |
| lqdm7 | 4 | 50 | clean | 20 | 11 | 7126 | 10.4 | 4.4 | 18.2 (16.9–19.6) | 71 | 6.5 (5.4–7.0) | 1 |
| lqdm7 | 4 | 50 | bad | 20 | 10 | 6366 | 12.0 | 4.4 | 18.3 (16.7–20.4) | 71 | 6.9 (5.3–8.2) | 5 |
| lqdm7 | 4 | 100 | clean | 20 | 11 | 9646 | 10.2 | 4.3 | 17.7 (17.0–19.1) | 71 | 6.2 (5.4–7.7) | 1 |
| lqdm7 | 4 | 100 | bad | 20 | 9 | 6654 | 11.8 | 4.4 | 18.9 (17.9–19.9) | 73 | 6.9 (5.8–9.8) | 5 |
| lqdm7 | 4 | 200 | clean | 20 | 11 | 6606 | 10.9 | 4.3 | 17.6 (16.6–19.0) | 71 | 6.0 (5.3–7.0) | 1 |
| lqdm7 | 4 | 200 | bad | 20 | 10 | 4305 | 13.7 | 4.4 | 19.4 (17.4–28.6) | 74 | 6.6 (5.7–8.6) | 6 |
| lqdm7 | 8 | 0 | clean | 20 | 23 | 35733 | 12.0 | 4.5 | 13.3 (12.4–14.0) | 2 | 6.4 (5.8–7.9) | 1 |
| lqdm7 | 8 | 0 | bad | 20 | 21 | 32075 | 12.7 | 4.4 | 14.2 (13.2–16.2) | 1 | 6.6 (5.7–10.1) | 4 |
| lqdm7 | 8 | 50 | clean | 20 | 24 | 45108 | 10.4 | 4.3 | 17.9 (17.3–18.6) | 71 | 6.2 (5.8–6.7) | 1 |
| lqdm7 | 8 | 50 | bad | 20 | 21 | 33831 | 11.8 | 4.3 | 18.2 (17.5–20.2) | 71 | 6.4 (5.7–8.7) | 5 |
| lqdm7 | 8 | 100 | clean | 20 | 21 | 37745 | 11.4 | 4.3 | 18.0 (17.5–18.8) | 72 | 6.0 (5.6–6.6) | 1 |
| lqdm7 | 8 | 100 | bad | 20 | 20 | 30229 | 12.3 | 4.3 | 18.2 (17.9–19.5) | 73 | 6.3 (5.6–8.2) | 4 |
| lqdm7 | 8 | 200 | clean | 20 | 21 | 32354 | 11.5 | 4.3 | 17.8 (17.2–18.7) | 72 | 6.0 (5.4–7.8) | 1 |
| lqdm7 | 8 | 200 | bad | 20 | 22 | 32111 | 12.0 | 4.4 | 18.5 (17.7–21.0) | 73 | 6.5 (5.6–8.1) | 4 |
| lqdm7 | 2 | 0 | clean | 72 | 5 | 1072 | 3.2 | 4.5 | 8.8 (7.5–10.8) | 0 | 5.8 (5.3–6.7) | 1 |
| lqdm7 | 2 | 0 | bad | 72 | 5 | 1002 | 4.0 | 4.5 | 11.3 (8.3–16.1) | 5 | 7.3 (5.7–9.1) | 1 |
| lqdm7 | 2 | 50 | clean | 72 | 5 | 791 | 3.2 | 4.5 | 8.2 (4.9–13.1) | 1 | 8.2 (4.7–13.6) | 1 |
| lqdm7 | 2 | 50 | bad | 72 | 4 | 886 | 3.5 | 4.4 | 9.9 (9.2–10.5) | 23 | 6.0 (5.4–6.7) | 0 |
| lqdm7 | 2 | 100 | clean | 72 | 5 | 1437 | 3.3 | 4.2 | 6.9 (5.3–9.0) | 1 | 6.3 (5.3–8.9) | 0 |
| lqdm7 | 2 | 100 | bad | 72 | 6 | 810 | 4.1 | 4.6 | 12.0 (10.0–14.8) | 25 | 7.3 (5.8–9.0) | 1 |
| lqdm7 | 2 | 200 | clean | 72 | 4 | 751 | 2.7 | 4.3 | 9.2 (5.8–11.2) | 36 | 6.5 (5.9–7.2) | 25 |
| lqdm7 | 2 | 200 | bad | 72 | 5 | 1054 | 4.4 | 4.6 | 17.0 (13.5–20.9) | 49 | 12.1 (10.6–17.0) | 21 |
| lqdm7 | 4 | 0 | clean | 72 | 11 | 7324 | 3.1 | 4.3 | 9.0 (7.5–10.0) | 0 | 5.9 (5.6–6.3) | 0 |
| lqdm7 | 4 | 0 | bad | 72 | 12 | 10953 | 2.5 | 4.3 | 10.1 (9.6–11.0) | 4 | 6.3 (5.7–7.1) | 1 |
| lqdm7 | 4 | 50 | clean | 72 | 10 | 5000 | 3.7 | 4.6 | 7.3 (5.7–9.2) | 1 | 6.4 (5.5–8.4) | 0 |
| lqdm7 | 4 | 50 | bad | 72 | 10 | 8257 | 2.9 | 4.4 | 10.4 (9.4–11.4) | 23 | 7.0 (5.5–8.5) | 1 |
| lqdm7 | 4 | 100 | clean | 72 | 11 | 5836 | 2.7 | 4.5 | 7.9 (6.2–9.0) | 1 | 6.5 (5.6–7.4) | 0 |
| lqdm7 | 4 | 100 | bad | 72 | 11 | 5720 | 3.6 | 4.2 | 10.9 (9.9–13.8) | 23 | 6.9 (5.7–8.3) | 1 |
| lqdm7 | 4 | 200 | clean | 72 | 12 | 7717 | 3.4 | 4.2 | 13.0 (10.1–16.6) | 32 | 8.6 (6.0–12.4) | 15 |
| lqdm7 | 4 | 200 | bad | 72 | 9 | 5189 | 4.1 | 4.4 | 16.5 (14.5–18.3) | 47 | 11.5 (10.1–14.4) | 19 |
| lqdm7 | 8 | 0 | clean | 72 | 21 | 34629 | 3.2 | 4.4 | 9.2 (8.8–10.1) | 0 | 6.5 (5.8–8.8) | 0 |
| lqdm7 | 8 | 0 | bad | 72 | 19 | 31279 | 3.4 | 4.3 | 10.2 (9.4–11.3) | 4 | 6.4 (5.8–7.7) | 1 |
| lqdm7 | 8 | 50 | clean | 72 | 23 | 33680 | 3.3 | 4.3 | 8.2 (5.9–9.2) | 1 | 6.1 (5.6–7.7) | 0 |
| lqdm7 | 8 | 50 | bad | 72 | 22 | 37068 | 3.4 | 4.3 | 10.4 (9.9–13.3) | 24 | 7.0 (5.9–7.5) | 1 |
| lqdm7 | 8 | 100 | clean | 72 | 21 | 32156 | 3.2 | 4.3 | 8.4 (7.4–8.8) | 1 | 6.1 (5.7–7.1) | 0 |
| lqdm7 | 8 | 100 | bad | 72 | 22 | 35329 | 3.4 | 4.3 | 10.1 (9.4–11.2) | 24 | 6.5 (5.7–7.6) | 1 |
| lqdm7 | 8 | 200 | clean | 72 | 22 | 40437 | 3.4 | 4.3 | 13.9 (9.8–17.5) | 33 | 9.7 (7.9–13.5) | 15 |
| lqdm7 | 8 | 200 | bad | 72 | 19 | 26811 | 4.1 | 4.3 | 16.8 (13.2–20.5) | 48 | 12.0 (8.7–14.9) | 21 |
| lqdm7 | 4 | 0 | jitter | 20 | 12 | 8060 | 11.3 | 4.4 | 13.9 (13.0–14.9) | 2 | 6.2 (5.6–7.1) | 1 |
| lqdm7 | 4 | 0 | loss | 20 | 11 | 6297 | 11.2 | 4.7 | 14.4 (12.6–18.0) | 3 | 7.2 (5.8–11.5) | 4 |
| lqdm7 | 4 | 50 | jitter | 20 | 10 | 6854 | 9.0 | 4.2 | 17.7 (17.0–19.8) | 72 | 6.2 (5.4–8.8) | 1 |
| lqdm7 | 4 | 50 | loss | 20 | 12 | 8248 | 8.3 | 4.4 | 18.8 (17.1–20.4) | 68 | 6.6 (5.7–7.9) | 5 |
| lqdm7 | 4 | 100 | jitter | 20 | 12 | 7699 | 11.0 | 4.3 | 18.4 (16.9–19.8) | 71 | 6.4 (5.5–7.7) | 1 |
| lqdm7 | 4 | 100 | loss | 20 | 12 | 9096 | 12.0 | 4.3 | 18.8 (17.5–20.1) | 74 | 6.3 (5.7–7.7) | 6 |
| lqdm7 | 4 | 200 | jitter | 20 | 11 | 8702 | 11.3 | 4.3 | 18.0 (17.3–19.7) | 72 | 6.1 (5.5–7.0) | 1 |
| lqdm7 | 4 | 200 | loss | 20 | 11 | 8171 | 12.8 | 4.3 | 18.4 (17.7–18.9) | 74 | 5.9 (5.6–6.4) | 6 |
| lqdm7 | 4 | 0 | jitter | 72 | 11 | 6234 | 3.6 | 4.3 | 10.0 (9.2–11.5) | 3 | 6.9 (5.7–8.3) | 0 |
| lqdm7 | 4 | 0 | loss | 72 | 12 | 7180 | 3.2 | 4.4 | 9.2 (7.4–11.6) | 1 | 6.8 (5.5–8.8) | 0 |
| lqdm7 | 4 | 50 | jitter | 72 | 9 | 5367 | 3.6 | 4.4 | 10.1 (9.5–11.3) | 21 | 6.2 (5.5–8.1) | 0 |
| lqdm7 | 4 | 50 | loss | 72 | 10 | 7073 | 3.1 | 4.2 | 8.9 (8.6–9.3) | 5 | 6.2 (5.6–7.6) | 0 |
| lqdm7 | 4 | 100 | jitter | 72 | 11 | 7760 | 3.7 | 4.4 | 9.9 (9.5–10.3) | 20 | 6.2 (5.5–7.5) | 0 |
| lqdm7 | 4 | 100 | loss | 72 | 11 | 6045 | 3.3 | 4.4 | 9.1 (7.9–9.6) | 5 | 6.8 (5.5–8.0) | 0 |
| lqdm7 | 4 | 200 | jitter | 72 | 10 | 6475 | 3.7 | 4.4 | 15.1 (13.9–16.7) | 44 | 9.9 (8.1–11.0) | 15 |
| lqdm7 | 4 | 200 | loss | 72 | 9 | 7244 | 3.4 | 4.4 | 14.9 (11.7–22.6) | 36 | 10.4 (6.6–17.3) | 15 |
| lqdm2 | 4 | 0 | clean | 20 | 12 | 8815 | 8.8 | 4.5 | 12.7 (12.3–13.1) | 1 | 6.2 (5.9–6.6) | 2 |
| lqdm2 | 4 | 0 | bad | 20 | 12 | 8712 | 8.9 | 4.4 | 13.5 (12.4–14.3) | 2 | 6.2 (5.3–6.9) | 6 |
| lqdm2 | 4 | 100 | clean | 20 | 12 | 13108 | 8.9 | 4.1 | 17.5 (17.1–18.0) | 72 | 5.5 (5.4–5.8) | 1 |
| lqdm2 | 4 | 100 | bad | 20 | 12 | 9661 | 9.1 | 4.3 | 18.4 (17.1–19.6) | 74 | 6.2 (5.6–7.2) | 5 |
| lqdm2 | 4 | 0 | clean | 72 | 12 | 9612 | 2.6 | 4.3 | 7.7 (6.4–9.1) | 0 | 6.1 (5.5–6.5) | 0 |
| lqdm2 | 4 | 0 | bad | 72 | 12 | 9185 | 3.4 | 4.3 | 9.9 (9.5–11.3) | 4 | 6.2 (5.7–7.4) | 1 |
| lqdm2 | 4 | 100 | clean | 72 | 12 | 9829 | 2.2 | 4.4 | 7.7 (6.2–8.3) | 3 | 6.2 (5.8–7.1) | 0 |
| lqdm2 | 4 | 100 | bad | 72 | 12 | 11482 | 3.0 | 4.3 | 10.3 (9.8–10.9) | 23 | 6.3 (5.7–7.2) | 1 |

### Cost

| map | clients | lag | profile | Hz | down B/s per client (runs) | up B/s (runs) | room CPU % of a core (runs) | CPU ms/tick | tick wall p95 ms | ticks/s | client frames/s | load avg | note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lqdm7 | 4 | 0 | clean | 20 | 1640–2643 | 2026–2034 | 5.8–6.6 | 2.93–3.33 | 1.78–2.20 | 19.7 | 65.6 | 1.2–1.5 | reference-start |
| lqdm7 | 2 | 0 | clean | 20 | 1474–1761 | 2029–2038 | 5.0–5.2 | 2.56–2.64 | 1.64–1.72 | 19.6 | 65.7 | 1.2–1.2 |  |
| lqdm7 | 2 | 0 | bad | 20 | 1591–1864 | 1996–2028 | 4.3–5.1 | 2.18–2.60 | 1.45–1.73 | 19.6 | 68.1 | 1.6–1.7 |  |
| lqdm7 | 2 | 50 | clean | 20 | 1525–1731 | 2091–2109 | 4.4–4.8 | 2.27–2.43 | 1.30–1.51 | 19.6 | 67.9 | 1.6–1.7 |  |
| lqdm7 | 2 | 50 | bad | 20 | 1455–1808 | 1991–2042 | 4.3–4.5 | 2.22–2.30 | 1.22–1.44 | 19.5 | 68.3 | 1.2–1.4 |  |
| lqdm7 | 2 | 100 | clean | 20 | 1569–1740 | 2136–2150 | 3.9–4.3 | 1.98–2.20 | 1.23–1.45 | 19.6 | 69.3 | 1.0–1.2 |  |
| lqdm7 | 2 | 100 | bad | 20 | 1417–1859 | 1983–2043 | 2.6–4.0 | 1.31–2.03 | 1.10–1.40 | 19.6 | 68.4 | 1.2–3.5 |  |
| lqdm7 | 2 | 200 | clean | 20 | 1651–1929 | 2110–2142 | 3.9–4.7 | 2.02–2.40 | 1.33–1.47 | 19.6 | 68.7 | 2.4–3.7 |  |
| lqdm7 | 2 | 200 | bad | 20 | 1617–1905 | 1966–2021 | 4.5–4.8 | 2.31–2.43 | 1.37–1.57 | 19.5 | 67.9 | 1.7–2.2 |  |
| lqdm7 | 4 | 0 | clean | 20 | 1977–2368 | 2032–2038 | 5.6–6.1 | 2.82–3.07 | 1.69–2.00 | 19.6 | 65.8 | 1.3–1.7 |  |
| lqdm7 | 4 | 0 | bad | 20 | 1900–2821 | 1992–2016 | 5.9–6.3 | 2.98–3.21 | 1.88–1.98 | 19.6 | 68.1 | 1.4–1.7 |  |
| lqdm7 | 4 | 50 | clean | 20 | 1677–2734 | 2096–2098 | 5.9–6.0 | 3.00–3.09 | 1.77–1.99 | 19.6 | 67.7 | 1.1–1.2 |  |
| lqdm7 | 4 | 50 | bad | 20 | 2064–2180 | 1937–2014 | 5.5–6.0 | 2.83–3.04 | 1.46–1.89 | 19.5 | 66.8 | 0.9–1.0 |  |
| lqdm7 | 4 | 100 | clean | 20 | 2277–2695 | 2105–2109 | 4.8–5.8 | 2.44–2.98 | 1.42–1.59 | 19.6 | 68.1 | 0.9–1.3 |  |
| lqdm7 | 4 | 100 | bad | 20 | 2058–2715 | 1954–2008 | 4.7–5.9 | 2.42–3.02 | 1.66–1.88 | 19.6 | 67.7 | 1.1–1.3 |  |
| lqdm7 | 4 | 200 | clean | 20 | 1872–2311 | 2121–2137 | 5.3–5.7 | 2.68–2.92 | 1.59–1.69 | 19.6 | 68.8 | 1.0–1.2 |  |
| lqdm7 | 4 | 200 | bad | 20 | 1769–2021 | 1992–2012 | 5.2–5.5 | 2.63–2.81 | 1.57–1.58 | 19.6 | 68.3 | 0.9–1.1 |  |
| lqdm7 | 8 | 0 | clean | 20 | 3022–3618 | 2038–2041 | 7.4–7.6 | 3.78–3.88 | 2.08–2.24 | 19.7 | 65.9 | 1.0–1.1 |  |
| lqdm7 | 8 | 0 | bad | 20 | 3037–3312 | 2003–2010 | 7.4–7.6 | 3.76–3.89 | 2.18–2.33 | 19.6 | 68.4 | 1.4–1.5 |  |
| lqdm7 | 8 | 50 | clean | 20 | 3581–4000 | 2105–2113 | 6.3–7.4 | 3.19–3.75 | 1.96–2.23 | 19.7 | 68.1 | 1.4–1.8 |  |
| lqdm7 | 8 | 50 | bad | 20 | 2973–3654 | 2005–2013 | 6.5–7.4 | 3.33–3.80 | 1.94–2.12 | 19.6 | 68.7 | 1.5–1.7 |  |
| lqdm7 | 8 | 100 | clean | 20 | 3037–4254 | 2142–2144 | 7.1–7.6 | 3.63–3.89 | 2.11–2.19 | 19.6 | 69.2 | 1.6–1.9 |  |
| lqdm7 | 8 | 100 | bad | 20 | 2813–3661 | 2005–2013 | 5.0–6.6 | 2.55–3.36 | 1.38–1.93 | 19.6 | 68.6 | 2.0–5.0 |  |
| lqdm7 | 8 | 200 | clean | 20 | 3137–3259 | 2141–2151 | 5.7–6.9 | 2.88–3.51 | 1.62–2.15 | 19.7 | 69.3 | 2.2–3.7 |  |
| lqdm7 | 8 | 200 | bad | 20 | 2951–3502 | 1995–2015 | 6.3–6.5 | 3.21–3.34 | 1.88–2.09 | 19.6 | 68.5 | 1.5–1.9 |  |
| lqdm7 | 2 | 0 | clean | 72 | 4879–6104 | 2090–2106 | 7.8–8.0 | 1.12–1.14 | 0.80–1.05 | 70.0 | 67.8 | 1.3–1.7 |  |
| lqdm7 | 2 | 0 | bad | 72 | 5059–6378 | 1991–2067 | 7.1–7.4 | 1.02–1.07 | 0.71–0.79 | 70.1 | 68.7 | 1.3–1.6 |  |
| lqdm7 | 2 | 50 | clean | 72 | 4914–6381 | 2129–2151 | 7.0–7.4 | 0.98–1.06 | 0.74–0.95 | 70.7 | 69.1 | 1.4–1.5 |  |
| lqdm7 | 2 | 50 | bad | 72 | 4863–6593 | 2016–2055 | 7.0–7.6 | 0.97–1.07 | 0.74–0.76 | 71.3 | 69.0 | 1.4–1.5 |  |
| lqdm7 | 2 | 100 | clean | 72 | 5776–6649 | 2127–2132 | 6.8–7.4 | 0.96–1.05 | 0.70–0.72 | 71.0 | 68.9 | 1.1–1.2 |  |
| lqdm7 | 2 | 100 | bad | 72 | 5324–5801 | 2011–2065 | 6.6–6.8 | 0.93–0.95 | 0.69–0.71 | 71.2 | 69.1 | 1.2–1.5 |  |
| lqdm7 | 2 | 200 | clean | 72 | 3643–4389 | 2128–2137 | 5.7–6.8 | 0.80–0.95 | 0.63–0.68 | 71.2 | 68.9 | 1.1–1.2 |  |
| lqdm7 | 2 | 200 | bad | 72 | 3620–4390 | 1990–2046 | 5.6–6.1 | 0.79–0.86 | 0.63–0.66 | 71.2 | 68.4 | 1.1–1.4 |  |
| lqdm7 | 4 | 0 | clean | 72 | 7289–8801 | 2099–2120 | 7.7–8.6 | 1.09–1.22 | 0.97–1.07 | 70.4 | 68.2 | 1.2–1.3 |  |
| lqdm7 | 4 | 0 | bad | 72 | 8385–10118 | 2018–2040 | 8.6–9.7 | 1.21–1.36 | 0.95–1.02 | 71.1 | 68.9 | 1.3–2.1 |  |
| lqdm7 | 4 | 50 | clean | 72 | 6515–7205 | 2138–2144 | 8.7–9.3 | 1.24–1.31 | 0.95–0.99 | 70.9 | 69.2 | 1.4–1.9 |  |
| lqdm7 | 4 | 50 | bad | 72 | 6911–10074 | 2013–2042 | 9.1–10.5 | 1.28–1.47 | 0.95–1.13 | 71.2 | 68.8 | 0.8–1.1 |  |
| lqdm7 | 4 | 100 | clean | 72 | 6793–8310 | 2131–2140 | 7.4–10.0 | 1.03–1.41 | 0.93–1.11 | 71.2 | 69.0 | 0.9–1.8 |  |
| lqdm7 | 4 | 100 | bad | 72 | 6601–7873 | 2017–2033 | 8.8–9.2 | 1.23–1.29 | 0.92–1.01 | 71.2 | 68.9 | 1.4–1.6 |  |
| lqdm7 | 4 | 200 | clean | 72 | 5396–5717 | 2125–2130 | 7.0–7.1 | 0.98–0.99 | 0.82–0.85 | 71.4 | 68.8 | 1.3–1.5 |  |
| lqdm7 | 4 | 200 | bad | 72 | 4623–5216 | 1996–2015 | 7.4–7.8 | 1.04–1.09 | 0.81–0.88 | 71.4 | 68.4 | 1.3–1.7 |  |
| lqdm7 | 8 | 0 | clean | 72 | 11565–12911 | 2085–2092 | 11.8–12.5 | 1.65–1.75 | 1.28–1.33 | 71.3 | 67.5 | 1.4–1.5 |  |
| lqdm7 | 8 | 0 | bad | 72 | 11049–13065 | 2027–2033 | 11.6–11.7 | 1.60–1.62 | 1.23–1.29 | 72.2 | 69.1 | 1.2–1.6 |  |
| lqdm7 | 8 | 50 | clean | 72 | 10375–11961 | 2135–2141 | 11.8–11.9 | 1.63–1.65 | 1.27–1.34 | 72.1 | 69.1 | 1.1–1.6 |  |
| lqdm7 | 8 | 50 | bad | 72 | 10921–14824 | 2022–2033 | 9.1–11.3 | 1.27–1.57 | 1.16–1.28 | 72.3 | 69.2 | 1.5–1.7 |  |
| lqdm7 | 8 | 100 | clean | 72 | 11096–12140 | 2136–2139 | 10.9–11.6 | 1.52–1.62 | 1.22–1.28 | 71.9 | 69.1 | 1.4–1.5 |  |
| lqdm7 | 8 | 100 | bad | 72 | 11715–13088 | 2013–2040 | 8.8–11.0 | 1.22–1.53 | 0.95–1.22 | 72.0 | 69.2 | 1.2–1.5 |  |
| lqdm7 | 8 | 200 | clean | 72 | 8852–9101 | 2145–2156 | 7.8–9.3 | 1.09–1.29 | 0.78–1.07 | 71.8 | 69.5 | 3.3–6.0 |  |
| lqdm7 | 8 | 200 | bad | 72 | 6843–7347 | 2008–2031 | 8.7–9.3 | 1.20–1.29 | 1.02–1.05 | 72.1 | 68.9 | 3.0–3.9 |  |
| lqdm7 | 4 | 0 | clean | 20 | 2335–2608 | 2022–2036 | 5.1–6.4 | 2.58–3.24 | 1.76–2.10 | 19.6 | 65.5 | 2.3–2.4 | reference-middle |
| lqdm7 | 4 | 0 | jitter | 20 | 1854–2419 | 2104–2114 | 4.6–5.8 | 2.36–2.97 | 1.82–1.98 | 19.6 | 68.1 | 2.5–2.8 |  |
| lqdm7 | 4 | 0 | loss | 20 | 1671–2304 | 1912–1945 | 4.2–5.4 | 2.12–2.75 | 0.88–1.82 | 19.6 | 65.6 | 2.3–4.3 |  |
| lqdm7 | 4 | 50 | jitter | 20 | 1820–2725 | 2109–2135 | 4.0–5.2 | 2.02–2.64 | 1.49–1.94 | 19.6 | 68.5 | 5.7–7.0 |  |
| lqdm7 | 4 | 50 | loss | 20 | 2194–2435 | 1972–2030 | 2.9–5.6 | 1.50–2.88 | 0.70–2.05 | 19.6 | 68.3 | 5.8–7.3 |  |
| lqdm7 | 4 | 100 | jitter | 20 | 1878–2750 | 2104–2135 | 3.1–5.5 | 1.59–2.81 | 1.56–1.84 | 19.6 | 68.4 | 3.8–5.3 |  |
| lqdm7 | 4 | 100 | loss | 20 | 2025–2794 | 2026–2058 | 2.9–3.7 | 1.46–1.89 | 0.51–0.83 | 19.6 | 69.5 | 3.6–4.1 |  |
| lqdm7 | 4 | 200 | jitter | 20 | 2156–2882 | 2132–2136 | 3.1–3.2 | 1.57–1.62 | 0.63–0.64 | 19.6 | 69.0 | 5.2–5.6 |  |
| lqdm7 | 4 | 200 | loss | 20 | 1937–2530 | 2034–2050 | 2.9–3.1 | 1.49–1.58 | 0.61–0.67 | 19.7 | 69.6 | 3.4–4.0 |  |
| lqdm7 | 4 | 0 | jitter | 72 | 6452–7885 | 2154–2161 | 5.6–5.9 | 0.77–0.82 | 0.50–0.69 | 72.3 | 69.8 | 3.2–3.3 |  |
| lqdm7 | 4 | 0 | loss | 72 | 6482–8506 | 1993–2031 | 6.3–7.2 | 0.90–1.02 | 0.74–0.99 | 70.3 | 68.4 | 2.7–5.6 |  |
| lqdm7 | 4 | 50 | jitter | 72 | 6728–8194 | 2131–2148 | 6.3–8.8 | 0.87–1.23 | 0.68–1.02 | 71.7 | 69.2 | 4.0–4.8 |  |
| lqdm7 | 4 | 50 | loss | 72 | 7226–8548 | 2030–2044 | 8.6–9.6 | 1.22–1.35 | 1.00–1.02 | 71.0 | 69.2 | 3.0–3.8 |  |
| lqdm7 | 4 | 100 | jitter | 72 | 7780–8697 | 2129–2136 | 7.4–9.4 | 1.04–1.33 | 0.97–1.03 | 71.3 | 68.9 | 2.1–2.6 |  |
| lqdm7 | 4 | 100 | loss | 72 | 7056–7726 | 2020–2040 | 7.4–9.2 | 1.04–1.28 | 0.91–0.96 | 71.2 | 69.0 | 2.6–3.0 |  |
| lqdm7 | 4 | 200 | jitter | 72 | 4596–5454 | 2118–2122 | 6.8–8.1 | 0.95–1.13 | 0.81–0.87 | 71.5 | 68.6 | 2.0–2.7 |  |
| lqdm7 | 4 | 200 | loss | 72 | 5250–6987 | 2010–2022 | 7.0–7.9 | 0.97–1.11 | 0.78–0.86 | 71.4 | 68.7 | 1.7–1.8 |  |
| lqdm2 | 4 | 0 | clean | 20 | 2364–2384 | 2031–2034 | 6.0–6.2 | 3.06–3.15 | 1.56–1.68 | 19.6 | 65.7 | 1.8–2.0 |  |
| lqdm2 | 4 | 0 | bad | 20 | 2253–2551 | 1996–2015 | 4.7–5.8 | 2.39–2.94 | 1.43–1.67 | 19.6 | 68.2 | 1.5–1.6 |  |
| lqdm2 | 4 | 100 | clean | 20 | 2820–2953 | 2133–2138 | 5.0–5.2 | 2.56–2.65 | 1.50–1.57 | 19.6 | 69.1 | 1.0–1.4 |  |
| lqdm2 | 4 | 100 | bad | 20 | 2388–2767 | 1994–2010 | 5.0–5.0 | 2.52–2.58 | 1.46–1.59 | 19.6 | 68.1 | 0.9–1.1 |  |
| lqdm2 | 4 | 0 | clean | 72 | 8208–9167 | 2101–2113 | 8.8–9.3 | 1.25–1.31 | 0.86–0.92 | 70.3 | 68.1 | 0.8–1.0 |  |
| lqdm2 | 4 | 0 | bad | 72 | 7750–9077 | 1988–2032 | 8.5–9.1 | 1.22–1.28 | 0.86–0.87 | 70.2 | 68.1 | 0.9–1.1 |  |
| lqdm2 | 4 | 100 | clean | 72 | 8795–9582 | 2098–2101 | 8.0–8.4 | 1.15–1.20 | 0.88–0.90 | 69.7 | 67.9 | 1.3–1.7 |  |
| lqdm2 | 4 | 100 | bad | 72 | 9655–10136 | 1980–2002 | 7.7–8.5 | 1.10–1.22 | 0.86–0.90 | 69.8 | 67.7 | 1.4–1.7 |  |
| lqdm7 | 4 | 0 | clean | 20 | 1672–2540 | 1944–1953 | 6.0–6.1 | 3.07–3.14 | 1.77–2.15 | 19.6 | 63.0 | 1.2–1.3 | cvars |
| lqdm7 | 4 | 100 | clean | 20 | 2211–2401 | 1945–1949 | 5.4–5.8 | 2.79–2.98 | 1.83–1.90 | 19.5 | 62.9 | 1.2–1.4 | cvars |
| lqdm7 | 4 | 200 | clean | 20 | 1819–2476 | 1947–1952 | 5.3–5.8 | 2.68–2.97 | 1.74–1.99 | 19.5 | 63.0 | 1.1–1.3 | cvars |
| lqdm7 | 4 | 0 | clean | 72 | 5835–8585 | 2040–2047 | 7.4–9.2 | 1.11–1.39 | 1.03–1.14 | 66.2 | 66.0 | 1.4–1.8 | cvars |
| lqdm7 | 4 | 100 | clean | 72 | 6746–8157 | 2027–2040 | 8.4–8.7 | 1.28–1.32 | 1.01–1.06 | 65.7 | 65.7 | 1.8–2.2 | cvars |
| lqdm7 | 4 | 200 | clean | 72 | 7228–8380 | 2028–2034 | 7.5–8.3 | 1.15–1.26 | 0.96–0.98 | 65.6 | 65.7 | 1.7–1.9 | cvars |
| lqdm7 | 4 | 0 | clean | 20 | 7044–7398 | 1866–1873 | 8.5–8.7 | 4.37–4.48 | 1.47–1.54 | 19.4 | 62.7 | 1.2–1.4 | stock |
| lqdm7 | 4 | 0 | clean | 20 | 1765–2698 | 1941–1944 | 5.1–5.5 | 2.59–2.80 | 1.48–1.63 | 19.6 | 62.7 | 1.1–1.4 | reference-end |

### Inputs that took effect

| map | clients | lag | profile | Hz | impulse | jump tap, one frame | jump held 100 ms | to effect ms, p50 / max |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lqdm7 | 2 | 0 | clean | 20 | 17/48 (35 %; runs 33–38) | 5/24 (21 %; runs 8–33) | 24/24 (100 %; runs 100–100) | 45 / 76 |
| lqdm7 | 2 | 0 | bad | 20 | 14/48 (29 %; runs 29–29) | 12/24 (50 %; runs 42–58) | 24/24 (100 %; runs 100–100) | 60 / 118 |
| lqdm7 | 2 | 50 | clean | 20 | 12/48 (25 %; runs 25–25) | 5/24 (21 %; runs 8–33) | 24/24 (100 %; runs 100–100) | 135 / 180 |
| lqdm7 | 2 | 50 | bad | 20 | 11/48 (23 %; runs 21–25) | 11/24 (46 %; runs 42–50) | 24/24 (100 %; runs 100–100) | 161 / 247 |
| lqdm7 | 2 | 100 | clean | 20 | 12/48 (25 %; runs 25–25) | 3/24 (13 %; runs 8–17) | 24/24 (100 %; runs 100–100) | 243 / 278 |
| lqdm7 | 2 | 100 | bad | 20 | 14/48 (29 %; runs 29–29) | 8/24 (33 %; runs 25–42) | 24/24 (100 %; runs 100–100) | 260 / 304 |
| lqdm7 | 2 | 200 | clean | 20 | 11/48 (23 %; runs 21–25) | 6/24 (25 %; runs 25–25) | 24/24 (100 %; runs 100–100) | 443 / 478 |
| lqdm7 | 2 | 200 | bad | 20 | 16/48 (33 %; runs 25–42) | 7/24 (29 %; runs 25–33) | 24/24 (100 %; runs 100–100) | 465 / 525 |
| lqdm7 | 4 | 0 | clean | 20 | 23/96 (24 %; runs 23–25) | 15/48 (31 %; runs 25–38) | 48/48 (100 %; runs 100–100) | 44 / 77 |
| lqdm7 | 4 | 0 | bad | 20 | 30/96 (31 %; runs 27–35) | 10/48 (21 %; runs 13–29) | 48/48 (100 %; runs 100–100) | 62 / 146 |
| lqdm7 | 4 | 50 | clean | 20 | 30/96 (31 %; runs 25–38) | 18/48 (38 %; runs 29–46) | 48/48 (100 %; runs 100–100) | 136 / 179 |
| lqdm7 | 4 | 50 | bad | 20 | 19/96 (20 %; runs 15–25) | 20/48 (42 %; runs 33–50) | 48/48 (100 %; runs 100–100) | 164 / 269 |
| lqdm7 | 4 | 100 | clean | 20 | 18/96 (19 %; runs 13–25) | 15/48 (31 %; runs 25–38) | 48/48 (100 %; runs 100–100) | 238 / 283 |
| lqdm7 | 4 | 100 | bad | 20 | 20/96 (21 %; runs 15–27) | 14/48 (29 %; runs 25–33) | 48/48 (100 %; runs 100–100) | 262 / 328 |
| lqdm7 | 4 | 200 | clean | 20 | 35/96 (36 %; runs 27–46) | 9/48 (19 %; runs 8–29) | 48/48 (100 %; runs 100–100) | 442 / 487 |
| lqdm7 | 4 | 200 | bad | 20 | 20/96 (21 %; runs 17–25) | 18/48 (38 %; runs 17–58) | 48/48 (100 %; runs 100–100) | 460 / 528 |
| lqdm7 | 8 | 0 | clean | 20 | 58/192 (30 %; runs 29–31) | 23/96 (24 %; runs 23–25) | 96/96 (100 %; runs 100–100) | 47 / 82 |
| lqdm7 | 8 | 0 | bad | 20 | 71/192 (37 %; runs 33–41) | 26/96 (27 %; runs 27–27) | 96/96 (100 %; runs 100–100) | 62 / 150 |
| lqdm7 | 8 | 50 | clean | 20 | 69/192 (36 %; runs 35–36) | 26/96 (27 %; runs 27–27) | 96/96 (100 %; runs 100–100) | 139 / 182 |
| lqdm7 | 8 | 50 | bad | 20 | 64/192 (33 %; runs 31–35) | 34/96 (35 %; runs 31–40) | 96/96 (100 %; runs 100–100) | 165 / 242 |
| lqdm7 | 8 | 100 | clean | 20 | 51/192 (27 %; runs 26–27) | 25/96 (26 %; runs 19–33) | 96/96 (100 %; runs 100–100) | 238 / 285 |
| lqdm7 | 8 | 100 | bad | 20 | 54/192 (28 %; runs 21–35) | 35/96 (36 %; runs 29–44) | 96/96 (100 %; runs 100–100) | 262 / 394 |
| lqdm7 | 8 | 200 | clean | 20 | 55/192 (29 %; runs 28–29) | 20/96 (21 %; runs 17–25) | 96/96 (100 %; runs 100–100) | 437 / 481 |
| lqdm7 | 8 | 200 | bad | 20 | 65/192 (34 %; runs 30–38) | 34/96 (35 %; runs 33–38) | 96/96 (100 %; runs 100–100) | 462 / 530 |
| lqdm7 | 4 | 0 | loss | 20 | 27/96 (28 %; runs 25–31) | 12/48 (25 %; runs 25–25) | 48/48 (100 %; runs 100–100) | 48 / 119 |
| lqdm7 | 4 | 0 | clean | 72 | 96/96 (100 %; runs 100–100) | 48/48 (100 %; runs 100–100) | 48/48 (100 %; runs 100–100) | 49 / 79 |
| lqdm7 | 4 | 0 | loss | 72 | 92/96 (96 %; runs 94–98) | 46/48 (96 %; runs 96–96) | 48/48 (100 %; runs 100–100) | 61 / 109 |
| lqdm7 | 4 | 50 | loss | 20 | 42/96 (44 %; runs 38–50) | 8/48 (17 %; runs 13–21) | 48/48 (100 %; runs 100–100) | 147 / 211 |
| lqdm7 | 4 | 50 | clean | 72 | 94/96 (98 %; runs 98–98) | 48/48 (100 %; runs 100–100) | 48/48 (100 %; runs 100–100) | 148 / 177 |
| lqdm7 | 4 | 50 | loss | 72 | 91/96 (95 %; runs 90–100) | 46/48 (96 %; runs 96–96) | 48/48 (100 %; runs 100–100) | 148 / 188 |
| lqdm7 | 4 | 100 | loss | 20 | 27/96 (28 %; runs 27–29) | 5/48 (10 %; runs 8–13) | 48/48 (100 %; runs 100–100) | 240 / 323 |
| lqdm7 | 4 | 100 | clean | 72 | 94/96 (98 %; runs 96–100) | 47/48 (98 %; runs 96–100) | 48/48 (100 %; runs 100–100) | 249 / 277 |
| lqdm7 | 4 | 100 | loss | 72 | 86/96 (90 %; runs 85–94) | 46/48 (96 %; runs 96–96) | 48/48 (100 %; runs 100–100) | 255 / 293 |
| lqdm7 | 4 | 200 | loss | 20 | 23/96 (24 %; runs 4–44) | 15/48 (31 %; runs 21–42) | 48/48 (100 %; runs 100–100) | 444 / 503 |
| lqdm7 | 4 | 200 | clean | 72 | 94/96 (98 %; runs 98–98) | 47/48 (98 %; runs 96–100) | 48/48 (100 %; runs 100–100) | 460 / 555 |
| lqdm7 | 4 | 200 | loss | 72 | 90/96 (94 %; runs 92–96) | 48/48 (100 %; runs 100–100) | 48/48 (100 %; runs 100–100) | 460 / 549 |

### Riding a lift

| map | clients | lag | profile | Hz | lift speed | runs | clients counted | height travelled | mean | p95 | max | >1 % | >4 % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lqdm11 | 1 | 0 | clean | 20 | 100 | 5 | 5/5 | 242 | 5.20 | 5.4 | 5.4 | 100 | 100.0 |
| lqdm11 | 1 | 100 | clean | 20 | 100 | 5 | 5/5 | 221 | 5.20 | 5.4 | 5.5 | 100 | 100.0 |
| lqdm11 | 1 | 0 | clean | 72 | 100 | 5 | 5/5 | 244 | 1.56 | 1.6 | 3.0 | 100 | 0.0 |
| lqdm11 | 1 | 100 | clean | 72 | 100 | 5 | 5/5 | 226 | 1.60 | 2.8 | 3.1 | 100 | 0.0 |
| lqdm11 | 1 | 0 | clean | 20 | 150 | 5 | 5/5 | 210 | 7.80 | 8.0 | 8.0 | 100 | 100.0 |
| lqdm11 | 1 | 100 | clean | 20 | 150 | 5 | 5/5 | 180 | 7.79 | 8.0 | 8.0 | 100 | 100.0 |
| lqdm11 | 1 | 0 | clean | 72 | 150 | 5 | 5/5 | 219 | 2.35 | 2.5 | 4.5 | 100 | 2.6 |
| lqdm11 | 1 | 100 | clean | 72 | 150 | 5 | 5/5 | 188 | 2.43 | 4.4 | 4.8 | 100 | 8.6 |
| lqdm11 | 1 | 0 | clean | 20 | 400 | 5 | 5/5 | 207 | 20.74 | 21.2 | 21.3 | 100 | 100.0 |
| lqdm11 | 1 | 0 | clean | 72 | 400 | 5 | 5/5 | 217 | 6.26 | 6.6 | 12.0 | 100 | 100.0 |

failed runs in the file: 0
