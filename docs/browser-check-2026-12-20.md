# Browser check of `dev` at aea1225 (2026-12-20)

Commit checked: `aea1225` (merge of PR #1549), after PRs #1531 to #1549 restructured
`src/server`. None of them had a browser or multiplayer run before this.

## Summary

**No regression found.** Smoke passed on both renderers, and every scripted and
interactive check below behaved as it did at `8f30661` (the commit before #1531), where I
could compare. Single-player signon, movement, swimming, pushers (also right after a
`changelevel`), level changes, pause, save and load, and a two-player room (join, move,
leave and rejoin into the held slot, `changelevel`, `name`, `color`, `say`) all worked,
with no console errors beyond the two expected `pak2.pak` 404 probes.

One thing to watch, not a regression: the first join of a fresh session failed once
with "No direct connection to the host" (see Multiplayer).

## Setup

- Browser: Playwright Chromium (headless, `dev-run` and `smoke`) on an Apple Silicon Mac;
  the desktop app's Browser pane for the interactive part. The pane was **not shown** to a
  person (`show_pane` said the session was not open in a window), so its pages were
  background pages (`visibilityState: hidden`): timers ran, frames were throttled.
- GPU backend: WebGPU (pane, `dev-run --renderer webgpu`) and WebGL2 (`dev-run --renderer
  webgl`), both through Chromium's ANGLE/Metal. No other GPU or browser.
- Data: LibreQuake only (`~/.quake/librequake`). No id or commercial data was used.
- Commit: `aea1225` (`origin/dev`); baseline for comparisons `8f30661` through `dev-run`'s `ref`.
- Servers: `static` (Vite, auto port) and `lobby` (4433) from `.claude/launch.json`.
- Steps run: `deno install`; `deno task smoke`; `deno task dev-run` scripts on both
  renderers (lockstep, and `icaro.attach("realtime")` for prediction); then the pane.
- Screenshots are in `docs/browser-check-2026-12-20/`: `*-e1m1.png` (a `lq_e1m1` frame) and
  `*-swim.png` (underwater in `lq_e1m2`), each from WebGL and WebGPU. The pane's own
  screenshots can't be saved to a file, so the pane checks are text only.

## Smoke test

`deno task smoke`: 30 checks `ok`, exit 0, WebGPU then WebGL2 (base, attract demo,
`lqdm2`, fog on and off, two map changes on LibreQuake). No console, page, 404 or GPU
validation errors.

## Single-player signon

- Launcher: "Play LibreQuake" started the attract demo, `Escape` then Single Player > New
  Game entered `start` (the hub map) with `LQ Player entered the game`.
- `?map=lq_e1m1&skill=1&agent=realtime`: in game with `ui=game`, no menu, `lq_e1m1` signed on.
- Server side (`serverEval`, both renderers): `svs.clients[0].signon.stage === 3`,
  `owed === false`, `spawned === true`; `cls.signon === 4` (`SIGNONS`); protocol 1015.
- Console: only two `Failed to load resource ... 404`, which are the `pak2.pak` and `PAK2.PAK`
  probes after the last pak (documented as expected in `tools/dev/README.md`).

## Movement

- `lq_e1m1`: 72 tics `forward` moved the player 179 units along the floor, and 36 tics more with `jump`
  left it airborne 32 units up; identical numbers on both renderers.
- Realtime, with prediction on: 150 acknowledged moves of walking and jumping gave a
  maximum prediction error of 0.02 units and a maximum view correction of 0.09, on both
  renderers; at `8f30661` the same in one run and 0.84 and 0.16 in the other.
- Swimming (`lq_e1m2`, player placed at 128 -391 -160):
  `waterlevel` 3, swam 210 units forward and rose 44 on `jump`; same at `8f30661`.
  See `webgpu-swim.png`.
- Stairs and slopes: `icaro.goto` to each level's exit walked 588 tics through `lq_e1m1`
  before the walk graph reported a secret door; `lq_e0m1` and `lq_e1m3` report "no path
  from here". All three results are the same at `8f30661`. I did not trace heights, so
  stair and slope contact specifically is **not** isolated (see Not verified).

## Pushers

- Realtime riding, prediction on, with the player placed above an untargeted plat so
  that it rises under them (`edicts set` for the placement, the first 0.4 s of records
  dropped as the placement's own jump):
  - `lq_e1m1` plat #39: rode 133 to 216 units; 480 acknowledged moves, max error 0.05,
    0 corrections above 1 unit, none above 4.
  - `lq_e0m2` plat #238, reached by **`changelevel` from `lq_e1m1`**: rode 109 to 376 units;
    480 moves, max error 0.04 to 0.08, max view correction 0.01.
  - Same numbers at `8f30661` (max error 0.03 to 0.08), on both renderers. No overshoot or
    snapback at the stops, before or after the level change.
- Lockstep, server side (`sp.js`): plat #39 on `lq_e1m1` and #238 on `lq_e0m2` carry the
  rider with constant offset while moving (`lq_e1m1` and again after changing back to it);
  train #199 on `lq_e0m2` moved on 39 of 40 samples after the `changelevel`; two of four
  untargeted doors on `lq_e0m2` opened when walked into. My door
  placement is crude, so doors that did not move (all six tried on `lq_e1m1`) are not a finding.
- Rotating brush: none. A scan of 36 LibreQuake maps for `door_rotating`, `func_rotate*` and
  `func_bob*` found none, so that path was **not exercised**.

## Level changes

Console `changelevel lq_e0m2` and back, `restart`, and a level exit by placing the player
inside `trigger_changelevel` on `lq_e1m1` and pressing attack at the intermission:
each time `signon.stage === 3`, `owed === false`, the map name was the new one, and no
errors were logged. In the pane, `changelevel lq_e0m2` and `restart` after loading a save
gave prediction error 0.00 and 0.01 p95 with walking after each.

## Pause

- Console `pause`: `sv.paused` true, "paused the game" printed, the player and the clock
  stood still for 3 s; `pause` again resumed ("unpaused"), the clock ran. Same in lockstep.
- Menu: opening the main menu in single player held the clock (`t` constant) and closing it
  resumed; walking worked at once.
- The `Pause` key can't be sent through `icaro.key`, so that route was **not** tried.

## Save and load

- Lockstep: `save bc1` while standing, 90 tics of running, `load bc1`: the player came back at
  the saved origin to the unit (998.6, 1624, 88), `signon.stage === 3`.
- Pane, through the menu: Single Player > Save > slot 1, ran 190 units, Load > slot 1: the player was at
  the saved position (1048, 1624, 88); walking after the load kept prediction error at 0.00.

## Multiplayer (two pane tabs, `lobby` on 4433)

Host: Multiplayer > New Game > begin game (code shown, private). Joiner: the room link in a second tab.

- Join: the very first attempt of the session (host in `start`, joiner in a second tab) showed
  the "No direct connection to the host" menu; **Try again** connected. The retry and seven more
  joins, fresh tabs, `sessionStorage` cleared and rejoins, all succeeded in 0.2 to 0.5 s
  (8 of 8 after the first). One failure in 9 attempts, not compared with `8f30661`; see Candidate follow-ups.
- Both players in `start`, each listed the other (`status`: #1 HostA, #2 LQ Player); both moved
  (host 300 units, joiner 100); the joiner's `netstats` showed `pred error` 0.00, `remote step`
  mean 0.22, ping 12 ms, loss 0%.
- `name JoinerB`, `color`, and `say hello from joiner`: the host's `status` listed JoinerB;
  the chat line was echoed on the joiner and I did not read it on the host.
- Leave and rejoin into the held slot, watched from the host by a recorder polling every
  250 ms from before the reload (`lqdm1`, open floor, joiner facing 20 and holding
  `forward,attack`, confirmed moving: -397,-146 to -217,-116 in 0.6 s):
  - The reload made `status` show `held, 20 s left`. The body slid on from -217 to -111
    with decaying steps (-193, -144, -114, -111), stopped, and then did not move for the
    8 s until the joiner moved: no stale `forward`.
  - Rejoin took the slot back (`status` time restarted at `0:00:00`, same slot #2). The
    joiner came back at the same spot facing 20, with `held` empty both at once and 2.5 s later.
  - The joiner then turned to 100; the host's view of its facing went 20 to 100 within
    0.3 s. No stale angle.
  - An earlier run in `start` (joiner facing 90 held `forward`, into a wall) gave the same
    held and resume picture but proves less, since the body could not move.
- `disconnect` then a fresh join (secret removed, so a new player) into slot 2: it
  spawned at the DM spawn (672,-512), facing 120 rather than the old 200, `held` empty, still
  for 4 s on the host. That is the `lastcmd` slot-reuse reset, as seen from outside. (The old
  body stayed listed in the host's entity list, at its last place, for about 6 s after the
  `disconnect` before the new join; I did not check what the baseline does.)
- `changelevel lqdm1` with two players: both signed on in `lqdm1`, spawned at DM spawns
  (host 432,368,184; joiner 672,-512,-8), walked, kept their names; joiner pred error 0.02
  mean over 1024 moves; the host saw the joiner at the position it walked to, facing 120.
- Not run: leaving during an intermission, the held slot taken by a stranger when the room is
  full, joining while a level change is in progress.

## Candidate follow-ups

None is a regression of #1531 to #1549.

1. Join reliability: one "No direct connection to the host" on the first join of the session
   (WebRTC between two tabs of the pane, host in a Worker with a hidden page), 7 of 7 after.
   Repro: host from Multiplayer > New Game on the `static` and `lobby` servers, open the
   `?room=` link in a second tab straight away. Not compared with `8f30661`, not repeated from a
   cold start. The path is `src/platform/browser/net/rtc_lobby.ts` and the admission code in
   `src/server/client_messages.ts` / `src/server/signon.ts`; the message says it is the
   connection and not the server, so I would look at the lobby and ICE first.
2. A rotating brush and a train-riding player were not tested for lack of content; a
   test map would let the pusher stop (`pusher_stop.ts`) on rotation be checked.

## Not verified

- Real GPUs, Safari, Firefox, phones, headsets; only Chromium on this Mac's GPU.
- Registered data (id1, mission packs, rerelease).
- Anything that needs a visible page: the pane was hidden, so frame pacing, audio and
  how the picture looked during multiplayer were not judged; the pane screenshots were seen
  but can't be committed.
- Prediction over a real network (loopback and a local lobby only; ping 12 ms).
- Stairs and slopes as a separate case (no z trace); rotating pushers; the `Pause` key; doors opened by buttons; a level exit through the
  attract demo; `ICARO_EXT_PACKET` admission and ping clamping beyond a normal session.
- `color` and `say` as received by the host; the pane profile's `name` and `color` were changed
  by the multiplayer steps and reset to `LQ Player` and `0 0` (the original colour is unknown).
- WebGPU for the multiplayer pane tabs: the pane used its default (WebGPU); the scripted
  checks covered both renderers.
