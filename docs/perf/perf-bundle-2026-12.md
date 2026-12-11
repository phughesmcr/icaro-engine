# Production bundle audit, 2026-12-02

Built; status and open work: [perf](../wiki/perf.md). Full text with history: `git show fe7b366:docs/perf/perf-bundle-2026-12.md`.

Step 6.9 of Phase 6 (`docs/archive/perf/perf-baseline-2026-12.md`). Measured on the
production client (`deno task client-build`) at `dev` `36aa065`, served from
`dist/` with gzip level 6, in Playwright's Chromium on one machine (real GPU).

## Summary

- **The intro page no longer waits for the engine.** `main.js` held every engine
  import, so the browser downloaded, parsed and ran about 590 KB gzip of
  JavaScript (the engine, the game and three.js) before the intro page's Play
  button could appear. `main.js` is now the intro half only. It imports
  `src/app/engine_start.js` dynamically, starts that download at once, and
  awaits it after `Intro_Gate`. The intro needs 25 KB gzip instead of 596 KB.
- **The game's first frame is not earlier.** It needs the same code, so the
  bytes before the first rendered frame are unchanged (597 KB). Median time to
  first frame is the same unthrottled (1259 ms before, 1218 after) and at 4× CPU
  (2930, 2946), and 5% lower on Slow 4G (6351, 6027), because the engine's
  download starts with the page. The −20% estimate for the critical path was not
  met: the code the first frame needs is the same code.
- **`libopenmpt` (549 KB gzip) is already lazy.** Only a tracker module (`.mod`,
  `.s3m`, `.xm`, `.it`, `.umx`) makes `bgm_tracker.ts` `import()` it.
  LibreQuake's music is `.ogg`: playing it fetches no `libopenmpt` and no
  worklet. `zip.js` (40 KB) and `nipplejs` (6 KB) are lazy too.
- **three.js ships whole.**
- **Offline play still works.** The engine chunk is in the service worker's
  precache (the build adds `modulepreload` links, which `build.js` turns into
  `SHELL`).

## Method

`vite build` through `deno task client-build --allow-dirty`; the served copy of
`dist/` plus the checkout's own `static/librequake` (LibreQuake, as on the local
dev host). Playwright Chromium (`channel: "chromium"`, WebGPU on), a fresh
context per run, CDP `Network` events for sizes (`encodedDataLength`) and
`Emulation.setCPUThrottlingRate` for 4×. "Slow 4G" is DevTools' 1.6 Mbit/s, 150
ms. "Intro ready" is the time from navigation to the intro page's Play button
being visible; "first frame" is `?map=lq_e1m1` until `cls.signon === 4` and the
renderer has drawn. Medians of 7 runs (5 on Slow 4G), one fresh browser context
per run.

## Before and after

JavaScript the page fetches before the intro page is usable, then before the
first game frame (gzip level 6, wire bytes):

| Path                          | Before              | After               |
| ----------------------------- | ------------------- | ------------------- |
| Intro page (critical path JS) | 596,366 B (4 files) | 25,023 B (3 files)  |
| First game frame (`lq_e1m1`)  | 596,366 B (4 files) | 597,423 B (5 files) |
| All JS and wasm in `dist`     | 1,215 KB (11 files) | 1,216 KB (13 files) |

Timing, median of 7 runs (5 on Slow 4G), `intro ready` / `first frame`:

| Condition              | Before         | After          |
| ---------------------- | -------------- | -------------- |
| Localhost, no throttle | 156 / 1259 ms  | 111 / 1218 ms  |
| Localhost, CPU 4×      | 330 / 2930 ms  | 285 / 2946 ms  |
| Slow 4G, CPU 4×        | 4044 / 6351 ms | 1533 / 6027 ms |

The intro appears 62% sooner on Slow 4G, because it no longer shares the link
with 570 KB of engine code that it doesn't need yet, and its script doesn't wait
for that code to be compiled. Unthrottled it is 45 ms sooner. A player who
presses Play at once waits for the engine as before; the download has been going
for as long as the intro has been showing. The first frame is unchanged within
the run-to-run spread, except on Slow 4G (a few hundred ms sooner). Single runs
spread by up to 700 ms in the pak fetches, so treat differences of that size as
noise.

Chunks (raw / gzip level 6):

| Chunk                                                                               | Before              | After               |
| ----------------------------------------------------------------------------------- | ------------------- | ------------------- |
| `index` (entry)                                                                     | 888,643 / 291,403   | 63,486 / 22,755     |
| `engine_start`                                                                      | -                   | 825,847 / 269,481   |
| `three`                                                                             | 1,111,627 / 299,674 | 1,111,627 / 299,674 |
| `libopenmpt.worklet`                                                                | 1,809,062 / 553,024 | same                |
| `zip-core-external.min`                                                             | 112,998 / 40,239    | same                |
| `zip-module` (wasm)                                                                 | 55,126 / 21,277     | same                |
| `nipplejs`                                                                          | 20,780 / 6,152      | same                |
| `bgm_tracker_worklet`                                                               | 4,353 / 1,426       | same                |
| `preload-helper`, `rolldown-runtime`, `host_tick_worker`, `__vite-browser-external` | under 2 KB each     | same                |
| `chase` (facade, 58 B)                                                              | -                   | 58 / 96             |

The `index` chunk that remains (60 KB of mapped source) holds `userdata` (12
KB), `url_config`, `intro`, `librequake`, `sys`, the desktop adapter and the
storage port, plus `cd_audio`, `bgm_tracker` and `net_framing`, which the engine
shares with them.
