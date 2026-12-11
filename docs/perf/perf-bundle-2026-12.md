# Production bundle audit, 2026-12-02

Step 6.9 of Phase 6 (`docs/archive/perf/perf-baseline-2026-12.md`). Measured on the
production client (`deno task client-build`) at `dev` `36aa065`, served from
`dist/` with gzip level 6, in Playwright's Chromium on one machine (real GPU). A
snapshot: check claims against the code before relying on them.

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
- **three.js ships whole, and nothing in the owned files changes that.** See
  "three.js" below.
- **Offline play still works.** The new chunk is in the service worker's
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
per run. The scripts are in the session notes folder of the step 6.9 session
(`p6-9/`), not in the repository.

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

## What the intro loads, and when

After: `index.html` links the entry script and `modulepreload` links for
`preload-helper`, `engine_start`, `rolldown-runtime` and `three`. All five
download in parallel (the engine chunk and three take about 40 ms each on
localhost). The entry chunk runs, draws the intro, and calls
`import("./src/app/engine_start.js")` at once; the preloaded files satisfy it. A
player who skips the intro page (Play pressed before) pays no extra hop.

## three.js

- **Both backends ship**, and must: `WebGPURenderer` falls back to its own
  `WebGLBackend` (`GLSLNodeBuilder`) when WebGPU is missing, and
  `?renderer=webgl` forces it. Splitting them would be an upstream change.
- **The node/TSL material system ships whole** (`NodeMaterial`,
  `MeshStandardNodeMaterial`, `ShadowNode`, `ComputeNode`, ...).
  `WebGPURenderer` builds every material from nodes, and three declares
  `./src/nodes/**/*` as having side effects.
- **How much tree-shaking drops.** The three build files total 3.89 MB (core
  1.47, webgpu 1.35, tsl 1.07); the `three` chunk is 1.11 MB minified. The
  source maps give: `three.webgpu.js` 415 KB, `three.core.js` 380 KB,
  `three.tsl.js` 307 KB of output.
- **Aliasing to `three/src/` instead of `build/`** (an experiment in a temporary
  config, not kept) gave 1,114,421 B against 1,111,627 B: no gain. The `build/`
  files are already the right unit.

## Service worker

- `SHELL` after the build holds the entry, `preload-helper`, `engine_start`,
  `rolldown-runtime`, `three`, the two Worker assets and the icons: the engine
  and three.js are precached at install, as before (a lazy chunk the build
  didn't link would not be). The new `icaro-engine-preload` plugin in
  `vite.config.ts` is what puts `engine_start` and its static imports there.
- `CACHE_NAME` gets a new build id each build, as before; `icaro-v2` is not
  bumped, so the music cache and the purge-on-activate rule are untouched.
- Offline: after one visit and a reload, the page reloaded with the network off
  served `index`, `engine_start`, `three` and the rest from the worker, and
  showed the intro page. As before this step, an offline Play fails at the paks
  (the worker never caches them), which is by design.

## Left out: deferrals that need a deeper change

None of these is reachable from `main.js` alone. Raw bytes of the module in the
`engine_start` chunk; at the chunk's ratio (3.06) gzip is about a third:

| Module(s)                                                         | Raw     | Why it can't move here                                                                                                         |
| ----------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `games/quake/agent/agent.ts`, `games/quake/agent/nav.ts`          | 55.3 KB | `Agent_Lockstep` runs in the frame loop and `icaro` calls return values synchronously: lazy loading changes the API.           |
| `net_webtransport`, `net_webrtc`, `net_websocket`, `net_rtclobby` | 49.6 KB | registered before `Host_Init` by `NET_RegisterBrowserTransports`: needs a lazy transport registry in `src/app/net_browser.ts`. |
| `touch.ts`, `touch_editor.ts`, `touch_layout.ts`                  | 35.7 KB | imported statically by `in_web.ts`; only touch devices need them.                                                              |
| `webmcp.ts`                                                       | 6.3 KB  | `WebMCP_Frame` runs every frame (the cvar can turn it on).                                                                     |

About 146 KB raw (about 48 KB gzip, 8% of the engine and three) in all.
`menu.ts` (40 KB) and the HUD are needed on the first frame, which draws a menu
over the attract demo. `three` is the other large block, and `src/render/` is
not part of this step.

Other findings:

- `chase.ts` is imported dynamically by `core/client/view.ts` and statically by
  `cl_host.ts`, so Rolldown warns (`INEFFECTIVE_DYNAMIC_IMPORT`) and emits a
  58-byte facade chunk. Dropping the dynamic import in `view.ts` (a `src/core/`
  change) removes it.
- `tools/browser/lib.js` and its README say `main.js` exposes `cls`, `cl` and
  `renderer`; it is now `src/app/engine_start.js` (the `window` globals are the
  same).
- The Phase 6 harness (6.0) can add a production-bundle mode that records
  `introReady` and `firstFrame` as above.

## Not verified

- A real phone, or any GPU but this machine's; Safari and Firefox (dynamic
  `import()` and `modulepreload` are baseline features, but not run).
- A deploy: `wrangler` and the real CDN's HTTP/2 or HTTP/3 behaviour. The
  numbers use a local server with gzip, not brotli.
- Tracker music (`libopenmpt` and the AudioWorklet): LibreQuake has no tracker
  module, so only the code path was read, and the `libopenmpt.worklet` and
  `bgm_tracker_worklet` chunks have the same hashes as before.
- The desktop (Electron) host, which loads `dist/` from disk.
