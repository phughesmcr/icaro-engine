# Browser check, 2026-12-09

A browser check of `dev` at `adc758a`, the merge of the TypeScript refactor
(#768, Waves 1 to 4 of `ts-refactor-plan.md`), which changed no behaviour on
purpose but touched every layer of `src/`. It covers both renderers, menus,
the HUD, audio, touch, fullscreen and the gamepad. A snapshot.

Nothing was fixed. The screenshots show LibreQuake only.

## Summary

- Both renderers boot Icaro's base and LibreQuake, start a map and draw the
  world, the view model and the HUD.
  `deno task smoke` passed all 28 steps on both.
- Menus open and list their items; sound effects play through a running
  `AudioContext`, and the map's music track loads.
- Touch works in the phone emulation: the overlay, the rotate prompt, FIRE
  (shells 25 to 23) and JUMP (the player rose from z 88 to 130).
- Fullscreen and the gamepad couldn't be checked here (see
  [Not verified](#not-verified)).
- The only console errors were two expected 404s, the probes for
  `id1/pak2.pak` and `id1/PAK2.PAK`, which LibreQuake doesn't have.

## Setup

- The desktop app's browser pane (Chromium) on an Apple Silicon Mac, with the
  `static` launch config's Vite server; `deno task smoke` (Playwright's
  Chromium) for the automated part.
- WebGPU (`?renderer=webgpu`) and WebGL2 (`?renderer=webgl`).
- LibreQuake from the data folder (`?base=librequake&map=lq_e1m1`) and, in
  the smoke test, Icaro's base.
- `dev` at `adc758a`. The one later commit on `dev` when this was written,
  `a94ed0e` (#769), only folds a change note into `../architecture-plan.md`.

## Smoke test

`deno task smoke` passed, 28 steps: on WebGPU and WebGL2, Icaro's base from
the built client (boot, map start, console, menu, HUD, paks cached, offline
reload), then LibreQuake from its own Vite (the attract demo, `lqdm2`, the
console, fog on and off, a change of map to `lq_e1m1` and its load). Its
first run failed before the LibreQuake half, because the browser pane's Vite
server was still running for this project (`Found another Vite dev process`);
the rerun, with the pane's server stopped, passed.

## WebGPU

`?base=librequake&map=lq_e1m1&renderer=webgpu` loaded and signed on:
`icaro.observe()` gave `lq_e1m1 t=1.9 hp=100 ...` and the renderer reported a
WebGPU backend. The network log shows the engine pak, LibreQuake's `pak0` and
`pak1` read in ranges (206), and the two `pak2` probes (404). Mean brightness
of an 84-pixel frame (`icaro.screen_rgba(84)`) was 14.4, which suits the dark
start of `lq_e1m1`.

## WebGL2

The same URL with `?renderer=webgl` reported a WebGL backend and drew the
map, the shotgun and the status bar (mean brightness 14.8, against WebGPU's
14.4).

![lq_e1m1 on WebGL2](browser-check-2026-12-09/webgl-lq_e1m1.jpg)

## Menus

`icaro.key("escape")` in game opened the main menu over the map, and
`icaro.observe()` listed it as `ui=menu:main` with Continue, Single Player,
Multiplayer, Options, Mods, Help, Quit and Launcher; the accessibility tree
had the same list as a `listbox`. A click on the game view closed it.

![The main menu on WebGPU](browser-check-2026-12-09/webgpu-menu.jpg)

## HUD

The status bar draws on both renderers, with health 100 and 25 shells, and
the ammo count followed the touch FIRE test down to 23 (see the
[touch shot](#touch)).

## Audio

- `soundinfo` reported 16 bit, stereo, 11025 Hz mixing.
- After a click on the page, three `play` commands
  (`weapons/rocket1i.wav`, `misc/menu1.wav`, `player/plyrjmp8.wav`) each
  started an `AudioBufferSourceNode` with a buffer, in a context whose state
  was `running`.
- `music/track06.ogg` loaded (206); `music_pause` and `music_resume` ran
  without error. `cd` is no longer a command, as #752 intended.
- Nothing was listened to: the pane gives no audio output to check.

## Touch

With `resize_window`'s mobile preset (375 by 812, five touch points,
`pointer: coarse`):

- The touch overlay drew (pause, SAVE, CON, the look arrow, WPN, DOWN, FIRE,
  JUMP) with a "Rotate your device" prompt, which Continue dismissed.
- Synthetic `TouchEvent`s on FIRE, held for 0.9 s, fired twice (shells 25 to
  23); on JUMP, the player rose from z 88 to 130.
- A mouse click on the view hid the overlay, as a mouse is meant to.

![Touch overlay in the phone emulation](browser-check-2026-12-09/mobile-touch.jpg)

## Fullscreen

A real click on the game view in the phone emulation didn't make anything
fullscreen (`document.fullscreenElement` stayed null, nothing logged), though
`document.fullscreenEnabled` was true. The request goes through
`Touch_RequestFullscreen` (`src/platform/browser/touch/touch.ts`) from
`in_web.ts`, only in game and only for a trusted gesture; the pane is an
embedded view and probably refuses it. Not counted as a failure.

## Gamepad

`navigator.getGamepads()` listed none: no controller was connected.

## Candidate follow-ups

None. The smoke test refuses to start its own Vite while another runs for the
project; stop the pane's `static` server before `deno task smoke`.

## Not verified

- Fullscreen and the gamepad (above).
- Hearing the sound: only that buffers started in a running context.
- Real phones and headsets: the mobile preset emulates touch points and the
  user agent, not a phone's GPU or CPU.
- Other browsers (Safari, Firefox) and other GPUs.
- Registered data (id1, the mission packs, the rerelease).
- Multiplayer: no room was hosted or joined, and no live WebTransport.
