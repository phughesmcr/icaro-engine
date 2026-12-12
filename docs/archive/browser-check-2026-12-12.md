# Browser check, 2026-12-12

A browser check of `dev` at `98bbc16`, the merge of #1106, once all thirty
PRs of the full CSQC plan (`../design/csqc-full-design.md`) had merged. PRs 1
to 10 were checked together on 2026-12-10 (#1068). PRs 11 to 30, the
client's extension list (#1102) and PR 26's leftovers (#1105) had only been
checked one PR at a time. It covers both renderers, FTE's CSQC test mod,
Arcane Dimensions, Copper, LibreQuake and two netplay runs. A snapshot.

Nothing was fixed in this PR. The screenshots show LibreQuake only.

## Summary

- `deno task smoke` passed all 30 steps on WebGPU and WebGL2.
- Arcane Dimensions and Copper load their client programs as full CSQC and
  draw `start` on both renderers, with no console errors or warnings. AD's
  own HUD draws at `viewsize 100`.
- FTE's `quakec/csqctest`, compiled with fteqcc, runs on both renderers with
  no errors. Its server sends CSQC entities, and gunshots reach
  `CSQC_Parse_TempEntity`. But the world is black in its view:
  [csqctest's view](#fte-csqctest).
- Netplay through the new `multicast` path is clean. Two headless clients on
  `lqdm7` fired while they moved, one with 100 ms lag, 20 ms jitter and 5 %
  loss. A guest in a browser-hosted room played with the host page shown and
  then hidden.

## Setup

- Apple Silicon Mac. `deno task smoke` and `deno task dev-run --backend
  browser` use Playwright's Chromium. The interactive part used the user's
  Chrome 159 (Claude in Chrome) against the `static` launch config's Vite
  server.
- WebGPU (`--renderer webgpu`, `?renderer=webgpu`) and WebGL2.
- Data:
  - LibreQuake;
  - `librequake/csqctest` (FTE's test mod, built from FTEQW's
    `quakec/csqctest`);
  - id1 with Arcane Dimensions 1.8 (`ad`) and Copper 1.09 (`copper`).
- `dev` at `98bbc16`.

## Smoke test

`deno task smoke` passed all 30 steps.

- Icaro's base, from the built client: boot, map start, console, menu,
  HUD, paks cached and an offline reload.
- LibreQuake, from its own Vite server: the attract demo, `lqdm2`, the
  console, fog on and off, a change of map to `lq_e1m1` and its load.

## Content

A `dev-run` script started each of these on each renderer, stepped two
seconds and took a shot (csqctest also fired for one second). It kept the log
lines that mention errors, warnings or CSQC.

| Content | Map | Client program | Log | Frame |
| --- | --- | --- | --- | --- |
| LibreQuake | `lq_e1m1` | none | clean | world, view model, HUD |
| csqctest | `lq_e1m1` | full | `CSQC_Parse_TempEntity(2)` for each shot | black world (below) |
| Arcane Dimensions | `start` | full, with its own view | clean | world, view model, the welcome text |
| Copper | `start` | full, HUD only (no `CSQC_UpdateView`) | clean | world, view model |

The two renderers gave the same mean luminance to two decimal places for
every map: LibreQuake 11.84, csqctest 4.42, AD 49.40 and Copper 43.90.

The data folder's config sets `viewsize 120`, which hides the status bar, so
neither AD's nor Copper's HUD is in the scripted shots. In Chrome with
`viewsize 100`, AD's HUD drew its health (75) and shells (25) in both bottom
corners. Copper's HUD wasn't looked at with `viewsize 100`.

The csqctest game directory has no `music/`, so its tracks fall back to
LibreQuake's after a 404 for each format the client tries. These are
expected.

### FTE csqctest

![csqctest on lq_e1m1, WebGPU](browser-check-2026-12-12/csqctest-webgpu.jpg)

The program runs, draws its HUD and the view model (`RF_VIEWMODEL`, #1104),
and gets its temp entities. But its `renderscene` shows a black world, apart
from a faint shape at the top left. Its crosshair is drawn high, at about a
seventh of the screen.

- **Not a renderer problem.** WebGPU and WebGL2 give the same frame, in
  Playwright's Chromium and in Chrome.
- **Not new.** `dev-run` with `ref: "d9b45ce"`, the head of #1104 when it was
  tested, gives the same frame to the last digit of luminance.
- **The client program's view is the cause.** With `cl_nocsqc 1` and the map
  restarted, the same spot draws normally. `cg_nopred 1` and
  `cg_thirdPerson 1` don't change it.
- **What the program sees.** The view it sets is at the player's origin
  (968, 1456, 88), with no eye height, and its angles are 0 0 0, while the
  client's own view angles have a yaw of 80. csqctest builds its view from:
  - FTE's `view_angles` global (`fteextensions.qc`), which Icaro's client
    program doesn't have;
  - `getstatf(STAT_VIEWHEIGHT)` (stat 16), which Icaro's server doesn't send.

  Both would explain the position and angles. Neither obviously explains a
  black world, since a view from the player's origin at yaw 0 is still
  inside the room.

**Fixed in #1108.** `view_angles` was the cause: the program set
`VF_ANGLES` from it, so it drew from the player's origin at angles 0 0 0 (the
black frame) and its crosshair, projected from that view, sat high. The client now sets `view_angles` to the view's angles before every
call into the program, and `svc_clientdata` sets `STAT_VIEWHEIGHT` and
`STAT_IDEALPITCH` as Quakespasm-Spiked's `CL_SetStati` does. csqctest now
draws the corridor on both renderers (mean luminance 11.38, LibreQuake's is
11.84), with its view at z 110 (88 and the 22 of view height).

## Netplay

`deno task netplay` ran two runs, each with two clients on `lqdm7`. Each
client held `+attack` for five seconds while it moved forward, sideways and
back:

| Client | Link | Mean prediction error | p95 | Snapshots | Loss down | Health |
| --- | --- | --- | --- | --- | --- | --- |
| netplay0 | lag 100, jitter 20, loss 5 | 0.060 to 0.063 | 0.118 to 0.119 | 232 to 233 | 6.0 % | 100 |
| netplay1 | lag 50 | 0.060 | 0.109 | 299 to 301 | 0 % | 100 |

No prediction samples were dropped, and both clients moved 930 and 1,090
units.

`deno task netplay-browser` passed. A guest joined a room hosted in a page
over WebRTC (host candidates, UDP), with 100 ms lag and 5 % loss.

| Host page | Snapshots a second | Longest gap | Guest mean prediction error | Page errors |
| --- | --- | --- | --- | --- |
| Shown (10 s) | 41.6 | 76 ms | 0.074 | none |
| Hidden (60 s) | 41.0 | 82 ms | 0.076 | none |

The hidden host ran no animation frames and kept the server's time to the
wall clock (60.03 s in 60 s).

![lq_e1m1, WebGL2](browser-check-2026-12-12/lq_e1m1-webgl.jpg)

## Candidate follow-ups

- **csqctest's black world.** Find why its `renderscene` draws no world,
  then add FTE's `view_angles` global and send `STAT_VIEWHEIGHT`. Files:
  - `src/core/client/cl_csqc_view.ts` (`renderscene` and the view's
    properties);
  - `src/core/client/cl_csqc.ts` (the globals set before
    `CSQC_UpdateView`);
  - the server's stats in `src/core/server/sv_send.ts`.

  The references are FTEQW's `engine/client/pr_csqc.c` and QSS's
  `Quake/pr_ext.c`.
- **Copper's HUD**, with `viewsize 100`, and its `checkextension` answers:
  still the open issue on the [quakec](../wiki/quakec.md) page.

## Not verified

- Firefox and Safari: only Chromium-based browsers were used.
- Real phones and headsets, and live WebTransport (the rooms here are
  WebSocket and WebRTC on `127.0.0.1`).
- Audio: Playwright's sessions are muted. Sound wasn't listened to in Chrome.
- The parts of the CSQC plan that no content here exercises:
  - render targets, fonts, polygons, several scenes and custom skins
    (each was checked with a synthetic program in its own PR);
  - the `uri_*` builtins, `sendpacket` and the csprogs download;
  - console links.
- Registered content other than AD and Copper: the mission packs, Quoth and
  the rerelease.
