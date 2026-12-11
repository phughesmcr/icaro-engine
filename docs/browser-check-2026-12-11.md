# Browser check, 2026-12-11

A browser check of `dev` at `7364042`, the merge of #993. That commit finishes
two series: the TypeScript renames of every area of `src/` (#895 to #993,
which changed no behaviour on purpose) and the QuakeSpasm-Spiked particle
work (#939 to #987: scripted particles, decals, rain, fog and the skyroom).
It covers both renderers, Arcane Dimensions, the mission packs' HUDs, a
QuakeSpasm-Spiked demo, the adaptive particle cap and a room hosted in the
server Worker. A snapshot.

Nothing was fixed in this PR. The one bug found is being fixed separately
(see [Candidate follow-ups](#candidate-follow-ups)). The screenshot shows
LibreQuake only.

## Summary

- `deno task smoke` passed every step on WebGPU and WebGL2.
- Arcane Dimensions 1.8 loads, plays `ad_sepulcher` and `start` on both
  renderers with no console errors or warnings, its scripted particles live
  (5,477 to 6,743 after three seconds, about 34,000 once its rain had built up).
- The mission packs' HUDs draw their own weapons, ammo and items on both
  renderers.
- QuakeSpasm-Spiked's demo `tests/core/client/fixtures/qss_midmap.dem`
  (protocol 999, FTE replacement deltas) plays to its end on both renderers.
  The HUD matches what the headless test checks (health 100, ammo 20).
- A room hosted in the server Worker (`?listen=4`): the host predicts, with a
  mean prediction error of 0.01 units (95th percentile 0.10) over three
  seconds of walking, turning and jumping.
- One bug: with no audio output, every sound prints
  `CL_ParseStartSoundPacket: sound_num N not precached` on screen.

## Setup

- The desktop app's browser pane (Chromium) on an Apple Silicon Mac, with the
  `static` launch config's Vite server; `deno task smoke` and
  `deno task dev-run --backend browser` (Playwright's Chromium) for the
  scripted part.
- WebGPU and WebGL2.
- Data: LibreQuake, id1, Arcane Dimensions 1.8 (`ad/`), Scourge of Armagon
  (`hipnotic/`) and Dissolution of Eternity (`rogue/`) from the data folder.
- `dev` at `7364042`.

## Smoke test

`deno task smoke` passed on WebGPU and WebGL2: Icaro's base from the built
client (boot, map start, console, menu, HUD, paks cached, the server Worker,
offline reload), then LibreQuake from its own Vite (the attract demo,
`lqdm2`, the console, fog on and off, a change of map to `lq_e1m1` and its
load).

## Arcane Dimensions

`dev-run` sessions on each renderer (`base: "id1", game: "ad"`) loaded
`ad_sepulcher`, ran 3 seconds and loaded `start`. The log had no errors,
warnings or failed builtins once the music probes were left out (each
track is looked for in every format, and none is installed). `sprintf` and
the other QuakeC extensions AD calls raised nothing. The world, its fires and
the gibs drew the same on both renderers (mean luminance 37.0 and 36.7 on
`ad_sepulcher`, 49.4 on `start`).

`r_particledesc` is `classic`, `r_part_adaptive` 1 and `r_particlecap` 0, the
defaults. Live scripted particles: 5,477 and 6,743 on WebGPU (two runs) and 6,722 on WebGL2 after
3 seconds of lockstep; about 34,000 in real time with the rain built up (the
WebGL2 phone check below).

`dev-run`'s sessions start at `viewsize 120`, so their shots have no status
bar, on id1 as on AD. That is the session's setting, not AD's: the smoke test
checks the HUD.

## Mission packs

`hip1m1` and `r1m1`, at `viewsize 100`, after `impulse 9` and `give h 200`,
on both renderers. The status bar shows Scourge of Armagon's laser cannon
and proximity gun slots, and Dissolution of Eternity's lava nails,
multi rockets and plasma, with each pack's item icons. No errors.

## QuakeSpasm-Spiked demo

The fixture was handed to `clPlayDemoFromData` on a page with LibreQuake's
`lq_e1m1` loaded, then stepped 12 seconds. It played to its end on both
renderers with no errors, and the two renderers' frames were the same to
within 0.01 of mean luminance.

![The QSS demo on WebGPU, with the sound messages at the top](browser-check-2026-12-11/qss-demo-webgpu.png)

The two lines at the top are the bug under
[Candidate follow-ups](#candidate-follow-ups).

## Server Worker and host prediction

- Single player from the menu (Single Player, New Game) with
  `?serverworker=1`: the page runs no server (`sv.active` false) and the game
  plays. Single player is not predicted, by design (`clServerInStep`).
- The pane's origin had `host_serverworker 0` saved from earlier sessions, so
  without the URL parameter the server ran on the page. The cvar is archived,
  so that is the saved choice working.
- `?serverworker=1&listen=4&map=lqdm1`: four players, the server in the
  Worker and `clServerInStep` false, so the host predicts. After three
  seconds of walking, turning and jumping in real time, `netstats` showed
  prediction error mean 0.01 and 95th percentile 0.10 units, view correction
  mean 0.00, and the predicted origin moved with the player.

## Adaptive particle cap

The `mobile` preset (375 x 812, touch) on WebGL2, `ad_sepulcher`:
`vidState.touchPrimary` is true and `r_part_adaptive` is 1, so the cap is on.
The page held 120 frames a second with about 34,000 particles live, so the
cap rightly stayed off. A device slow enough to make it step down wasn't
available here.

## glReadPixels warning

A WebGL2 `glReadPixelsRobustANGLE` warning was reported on `dev` during the
rename work. It didn't appear here: not while playing on WebGL2, not after
`icaro.screen_rgba`, and not in the `dev-run` logs. It most likely comes from
a screen readback by a tool, which Chromium reports as a GPU stall.

## Candidate follow-ups

- **"not precached" messages with no audio output**
  (`src/core/client/cl_parse.ts`, the start-sound and local-sound parsers;
  `src/core/sound/snd_dma.ts` `sPrecacheSound`; `AGENT_NOISE` in
  `src/core/agent/agent_core.ts`). `sPrecacheSound` returns null when there is
  no audio output (`nosound 1`, a muted or headless browser, or before a
  gesture unlocks audio), and the parsers then print a line per sound, which
  shows in the notify area. id's `cl_parse.c` prints nothing there. A fix is
  in progress in its own PR.
- **LibreQuake's missing `sound/player/slimbrn2.wav`**: `start` prints
  "Couldn't load sound/player/slimbrn2.wav". Content, not engine.

## Not verified

- A device slow enough for the adaptive cap to step down; real phones and
  headsets.
- Safari and Firefox; a GPU other than the Mac's.
- A room with a second, remote player while the host moves (the
  `netplay-browser` tool covers a guest, with the host standing still).
- Live WebTransport, and a lobby other than none.
- The 2021 rerelease and other mods than AD.
- Audio: every session here ran muted or without audio output.
