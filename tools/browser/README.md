# Browser smoke test and performance harness

Playwright drives Chromium: the smoke test first against the built client with
Icaro's own base, then, like the performance harness, against the Vite dev
server with LibreQuake. Both scripts run under Deno. Playwright and Vite are
`npm:` packages.

The developer tools' browser sessions (`tools/dev/browser_backend.js`,
`tools/dev/README.md`) are built on this folder's `lib.js` too.

A script of your own on `lib.js` that steps the game in lockstep
(`icaro.attach("lockstep")`, `icaro.step`, `icaro.goto`) opens the page with
`?agent=realtime`. A page opened with `?agent=lockstep` starts frozen, so
`loadMap`'s wait for frames never ends. Without `?agent` the agent has no link to the server's
Worker, and a lockstep step throws rather than stand the game still.

Setup, once:

```bash
deno install
```

```bash
deno run -A playwright install chromium
```

```bash
deno task fetch-data
```

`fetch-data` is for LibreQuake: the smoke test's base run doesn't need it.

For LibreQuake, each run starts its own Vite from this checkout on a free
`127.0.0.1` port and stops it afterwards. Its data folder is a temporary one
holding only a link to your LibreQuake, so id's data in `~/.quake/id1/` doesn't
change what the launcher does; the harness needs LibreQuake in the data folder
(`deno task fetch-data`). To use a server you already run, set
`ICARO_URL=http://127.0.0.1:8137`. On that local host the launcher counts the
server's LibreQuake (`librequake/` in the data folder, `$ICARO_DATA` or
`~/.quake/`) as installed, so the game reads it from there by URL: nothing is
downloaded into the browser profile or fetched from the network. A page without
`?map=` shows the launcher once, and the script presses its main button (it
names `base=librequake`, since a bare first visit offers Icaro's base). Failure
screenshots and perf JSON go to `tools/browser/out/` (gitignored).

## Smoke test: `deno task smoke`

### Icaro's base

Runs first, and needs no game data and no network. It builds the client as it is
deployed (`deno task client-build --allow-dirty`, which overwrites
`apps/web/dist/`; uncommitted changes are built, but `git add` a new
file first: the build fails, naming it, if the bundle holds a file git doesn't
track) and serves `dist/` with `vite preview` from an empty data folder.
`ICARO_URL` doesn't apply to it. A base that can't be built, or a server that
doesn't answer with its pak, stops the whole run.

For each backend, in a browser context of its own with the service worker on:

1. **Boot** `?base=icaro`: Play is pressed once the worker controls the page.
2. **`map start`**, typed into the console.
3. **Console** opened and closed (`version`).
4. **Menu:** Escape to the main menu and back.
5. **HUD:** `give h 50` must change the pixels at the bottom of the screen,
   which don't change by themselves.
6. The worker has stored the base pak and the engine pak.

Then the server is stopped, and each backend's page is **reloaded offline**: it
answers "no" to "Continue your last game?", and `map start` must play with both
paks answered by the service worker. Any problem fails a base step at once.

### LibreQuake

Without LibreQuake in the data folder this part is skipped, and the last line of
the output says so; the base run's result stands. In CI (`CI` set) it fails
instead, so a broken fetch can't pass a pull request.

For each backend (`?renderer=webgpu`, then `?renderer=webgl`):

1. **Attract demo:** the page with no map, as a player first sees it. The first
   demo's map (`lq_e1m4`) has worldspawn fog, the case where #346's WebGPU
   validation error showed.
2. **`?map=lqdm2`.** Then `fog 0.05 0.3 0.3 0.3` and `fog 0`, typed into the
   console (the backquote key opens it). Each must change the fog density the
   `fog` command reports, and on WebGPU neither may create a render pipeline:
   the scene keeps one fog node, so turning fog on or off changes uniforms only.
3. **`map lq_e1m1`** typed into the console (a map change).
4. **`?map=lq_e1m1`** in a new page.

### What counts, and what fails

A map counts as loaded when the client is fully signed on to it (`cls`, `cl` and
`renderer` are on `window` for debugging; this is what the agent API calls
ready) and three.js has rendered 30 more frames with draw calls since. The
console's state comes from the agent API (`icaro.observe()` says `ui=console`).
It also fails when `?renderer=webgpu` falls back to WebGL2.

It fails on:

- any `console.error`;
- any uncaught page error;
- any failed request or HTTP error, except the 404s below;
- any WebGPU validation, out-of-memory or internal error, or device loss. An
  init script listens for `uncapturederror` on every `GPUDevice`, because Chrome
  stops logging them to the console after a few. WebGPU warnings in the console
  count too.

Allowed 404s (`ALLOWED_404` in `lib.js`), exact paths, each a probe for data
LibreQuake or the base doesn't have:

| Path                              | Who asks                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| `/static/pak0.pak`                | `intro.ts` `introLocalPaks`: on a local development host, looks for a developer's own id1 data |
| `/static/librequake/id1/pak2.pak` | `game_files.ts` `comAddPakSequence`: LibreQuake ships pak0 and pak1, so pak2 ends the sequence        |
| `/static/librequake/id1/PAK2.PAK` | `comAddPakSequence`: its upper-case retry of the missing name                                  |
| `/static/icaro/id1/pak1.pak`      | `comAddPakSequence`: the base is one pak (offline, `sw.js` gives this 404)                     |
| `/static/icaro/id1/PAK1.PAK`      | `comAddPakSequence`: its upper-case retry                                                      |

Options: `SMOKE_RENDERERS=webgl` (comma-separated), `HEADED=1` (show the
window), `CHANNEL=chrome` (the installed Google Chrome instead of Playwright's
Chromium), `SWIFTSHADER=1` (software Vulkan, for machines without a GPU).

**In CI** (`browser-smoke` job in `.github/workflows/runtime.yml`, run on a pull
request only when it changes a file the browser build, dev server or smoke test
reads; the list is in the `scope` job) the runner has no GPU, so both backends
run on SwiftShader at 640×360. The job fetches LibreQuake and installs Deno,
which the base run uses for `client-build`; no QuakeC compiler is needed
(`progs.dat` is committed).

## Performance harness: `deno task perf`

Local only; it needs a real GPU. It also reports the GPU's own frame time (see
"GPU time" below). It measures `lq_e1m1`, `lqdm2` and `lqdm4` (the heavy map,
see below) on WebGPU and WebGL2, for two profiles, on three paths.

Those are the reference content, LibreQuake. `--base` and `--game` (or
`PERF_BASE`, `PERF_GAME`) measure another base (`id1`, `rerelease`, `librequake`
or `icaro`) or game directory from the data folder:

```bash
PERF_MAPS=ad_tears deno task perf --base id1 --game ad
```

There `PERF_MAPS` is required, combat and the sustained run default to its first
map, and the demo path runs only with `PERF_DEMOS`. Their 404s don't count as
problems (other content has optional files nobody has listed; Icaro's base keeps
LibreQuake's fixed list). Never commit registered content's data, or publish
pictures of it.

| Profile    | Viewport               | Device pixel ratio            | CPU               |
| ---------- | ---------------------- | ----------------------------- | ----------------- |
| `high-end` | 1440×900               | 2 (`PERF_DPR`), `?dpr=native` | as is             |
| `low-end`  | 915×412, mobile, touch | 1, `?dpr=1`                   | 4× throttle (CDP) |

| Path     | What it does                                                                                                                                                                                                                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spin`   | At the map's spawn point (`god`, `notarget`) the camera turns one yaw revolution every 480 frames (`PERF_FRAMES`). A static view: no combat, no dynamic lights, no particles.                                                                                                                                                          |
| `combat` | The same spin on `lq_e1m1` (`PERF_COMBAT_MAPS`) with `impulse 9` (all weapons), `impulse 7` (rocket launcher) and `+attack` held, at `host_framerate` 1/72 (one tic a frame, so the same number of rockets are fired at any frame rate): rockets, explosions (dynamic lights, particles), smoke trails and what they hit.              |
| `demo`   | A demo shipped in LibreQuake's `pak0.pak` (`demo1` to `demo3`; `PERF_DEMOS`, default `demo3`, a deathmatch on `lqdm3`) played as `timedemo`: one demo message per drawn frame, so the path is the same at any frame rate. It has moving entities (55 to 839 per demo) but **no particles** in any frame sampled (`demo1` every frame). |

**The low-end profile is an approximation, not a real device.** CDP's CPU
throttle slows only the page's main thread: not the GPU, the GPU process or the
compositor. The GPU is still this machine's. Treat its numbers as a relative
signal between commits, not as what a phone would do. (The `gpu` fields show how
much of a frame the GPU's own work is, on this machine.)

### Method

Each run opens a fresh page (so a fresh renderer) on one backend, with the CPU
throttle already on, loads the map (or the attract demo, then `timedemo`), sets
`god`, `notarget`, `host_maxfps 0` and `r_part_adaptive 0`, and makes these
passes over the path:

1. **Warm-up:** shader and pipeline compiles. Not recorded.
2. **Timed:** frame times, and main-thread time from CDP
   `Performance.getMetrics` before and after. Nothing else runs on the page.
3. **GPU:** `r_gputime 1`, then the same path again (repeated until there are
   enough values), collecting the GPU's frame time (below). Timing queries cost
   a little, so frame times are only taken from the timed pass, which runs with
   `r_gputime 0`. It comes before the census pass because after a CDP trace the
   engine gets far fewer read-backs.
4. **Census:** a V8 trace of the GC events and a scene census every 30 frames.
   Tracing and walking the scene cost time, so this pass is **not** timed.

Frame time is the interval between consecutive `requestAnimationFrame`
timestamps, with Chromium's vsync and frame-rate limit off
(`--disable-gpu-vsync --disable-frame-rate-limit`) and `host_maxfps 0`. It is
wall-clock time per frame, so it includes GPU time when the GPU holds the next
frame back. The demo path has a few hitches (single frames of 0.1 to 1.8 s at
the 4× throttle, even after the warm-up pass; the cause is not known): read its
median and p95, not its worst frame or its mean.

### GPU time

The engine's `r_gputime` cvar (`src/render/gpu_time.ts`; 0 by default) times
the GPU with three r187's timer queries: WebGPU `timestamp-query` and WebGL2
`EXT_disjoint_timer_query_webgl2`. With it on, `scr_showfps`'s corner shows
`N.NN ms gpu`, averaged over the same 3/4 second window as the fps, on the line
above it. Without a timer query on the device it shows `gpu n/a` and prints a
message once. With it off nothing is queried or resolved.

What it measures: the GPU's time inside the frame's render passes, summed (the
clear, world, blend, warp and gamma passes). It is not the whole frame's GPU
cost: it leaves out copies outside passes and the compositor, and Chrome rounds
timer queries (values come in about 0.01 ms steps). It is not the frame's
latency, and it is not comparable between the two backends.

Timing is on for one frame at a time: a value arrives a few frames after its
frame, and frames drawn while a read-back is still out aren't timed (roughly one
in two to three is). The harness records one value per arrival.

The `gpu` field of a result, from the GPU pass:

| Field                         | Meaning                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `samples`                     | Frames with a GPU time                                                                 |
| `medianMs`, `p95Ms`, `meanMs` | The GPU's frame time over those samples                                                |
| `passes`                      | Passes over the path it took to get the samples                                        |
| `frameMedianMs`               | Median frame time of the last GPU pass: what turning `r_gputime` on costs, not a speed |

`gpu` is `null` when the device can't time the GPU (as on a machine where Chrome
has no `timestamp-query`), and with `PERF_GPU=0`. The page exposes the counters
as `gpu_time` (`status`, `samples`, `total_ms`, `last_ms`).

Read the values with these caveats:

- Compare them between runs on one machine, not between backends or machines.
  The sum of the passes can exceed the frame's wall-clock time (high-end on the
  dev Mac: WebGL `lq_e1m1` about 5 ms GPU against a 3 ms frame, WebGPU about 2.5
  ms against 1.1 ms), so it is not a busy fraction of the frame. The cause isn't
  established (overlapping passes, timer intervals that include waiting, or
  timed frames costing more than untimed ones).
- The same frame reads higher when the frame rate is capped: WebGPU `lq_e1m1`
  read about 1.6 ms uncapped and 6.8 ms at `host_maxfps 60`. The harness runs
  uncapped.
- The low-end profile draws 915x412 at DPR 1, about 14 times fewer pixels than
  high-end, and its CPU throttle leaves the GPU idle. Its WebGPU values are a
  fraction of a ms and its WebGL values 3.5 to 6.4 ms; neither is a model of a
  real low-end GPU.
- SwiftShader (`SWIFTSHADER=1`) reports timer values on both backends, but they
  don't track the frame (about 22 ms GPU for a 9 ms frame in a trial). Don't use
  them.

### Production bundle

`deno task perf --prod` (or `PERF_MODE=prod`) runs `vite build` into a new
folder in the system temp directory (`--outDir`, `--sourcemap false`; the build
options are on the command line, so `vite.config.ts` is read as it is), links
`apps/web/`'s `static/`, `manifest.webmanifest` and `sw.js` into it and builds Icaro's
two paks into it (the page loads them by URL; the Worker's build copies and
writes them, `tools/client-build/build.js`), and serves
it with `vite preview` on a free port. The folder is removed when the run ends.
`ICARO_URL` overrides this: the harness then tests that server, whatever it
serves. The report's `server.mode` says which it was, and for `prod` lists the
scripts, styles and wasm with raw and gzip sizes (`server.assets`) and the build
time (`server.buildMs`).

### JSON

`tools/browser/out/perf-<time>.json`, or `PERF_OUT` (absolute or relative to the
working directory; the folder is created). A report has `startedAt`, `commit`,
`dirty` (local changes in `src/` or `apps/web/src/main.ts`), `content` (the base and game),
`browser`, `machine`, `server`, `method` (what each field means), `profiles` and
`results`: one per profile, backend and path. Each result has:

| Field                                                                   | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile`, `renderer`, `path`, `map`, `demo`                            | What was run (`demo` is null off the demo path; the demo's map is `map`).                                                                                                                                                                                                                                                                                                                                                         |
| `frames`, `medianMs`, `p95Ms`, `worstMs`, `meanMs`, `fps`               | Frame times of the timed pass.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `p99Ms`, `slowFrames`                                                   | The 99th percentile, and the frames longer than 1.5 medians.                                                                                                                                                                                                                                                                                                                                                                      |
| `engineFrames`                                                          | Frames three.js rendered in the timed pass: more than `frames` means the page drew frames the loop didn't see.                                                                                                                                                                                                                                                                                                                    |
| `drawCalls`, `triangles`                                                | Average per frame from `renderer.info`. Draw calls are not comparable across backends: WebGPU issues one per merged `BatchedMesh` range, WebGL2 one `multiDraw` per batch.                                                                                                                                                                                                                                                        |
| `gpu`                                                                   | The GPU's time per frame in the GPU pass; see "GPU time".                                                                                                                                                                                                                                                                                                                                                                         |
| `main.taskMs`, `main.scriptMs`, `main.layoutMs`, `main.styleMs`         | Main-thread time per frame of the timed pass: `TaskDuration` (all tasks), `ScriptDuration`, `LayoutDuration`, `RecalcStyleDuration`. Under the CPU throttle, so scaled by it.                                                                                                                                                                                                                                                     |
| `gc.frames`, `gc.minor`, `gc.major`, `gc.ms`, `gc.freedKBPerFrame`      | The census pass's V8 `MinorGC` (scavenge) and `MajorGC` events: counts, total time, and bytes freed per frame (a lower bound for what the page allocated, and the heap's own noise).                                                                                                                                                                                                                                              |
| `heap.afterLoadGcMB`, `heap.afterRunGcMB`                               | JS heap in use (`JSHeapUsedSize`) after `HeapProfiler.collectGarbage`, after the load and after the passes. Excludes pak `ArrayBuffer`s and GPU memory. On the demo path the load includes the attract demo.                                                                                                                                                                                                                      |
| `load.ms`, `load.requests`, `load.transferMB`                           | Navigation to "map signed on and 30 frames drawn" (demo: attract demo playing and 120 frames drawn), under the profile's throttle; the page's finished requests and their body and header bytes.                                                                                                                                                                                                                                  |
| `load.phases`                                                           | The engine's User Timing entries (`icaro:*`, `src/platform/perf_marks.ts`) for the load: `engine-start` (time since navigation: module download and parse), `paks`, `host-init`, and for the map `map-models` (`map-bsp` is the world's share), `map-sounds`, `map-newmap` (lightmaps and world build), `map-warmup` (shader and pipeline compile). `startMs` is since navigation, `ms` a measure's duration; under the throttle. |
| `census`                                                                | Scene census at the spawn point (spin, combat) or the first frame (demo); see below.                                                                                                                                                                                                                                                                                                                                              |
| `censusMean`, `censusPeak`                                              | Field-wise mean and maximum of the census pass's samples.                                                                                                                                                                                                                                                                                                                                                                         |
| `frameMs`                                                               | Every frame's time, with `PERF_STAMPS=1` only.                                                                                                                                                                                                                                                                                                                                                                                    |
| `backend`, `adapter`, `devicePixelRatio`, `pixelRatio`, `drawingBuffer` | What drew the frames; `backend` is what ran, so a fallback shows.                                                                                                                                                                                                                                                                                                                                                                 |
| `problems`                                                              | Console errors, page errors, failed requests and WebGPU errors, as in the smoke test. Any makes the run exit 1.                                                                                                                                                                                                                                                                                                                   |

Census fields: `objects` (every object in the scene graph), `visibleObjects`,
`batchedMeshes` and `visibleBatchedMeshes` (the world's `BatchedMesh`es, and
those `rSetWorldBatchVisibility` leaves visible), `meshes` and `visibleMeshes`
(plain `Mesh`es: entities, water, sky), `sprites`, `lights`, `particles` (the
live count of `points.ts`'s one `Sprite`), `entities` (`cl.numEntities`),
`drawCalls` and `triangles` (the last frame's), `geometries` and `textures`
(`renderer.info.memory`). "Visible" means the object and all its ancestors are.
The census doesn't see dynamic lights (`clDlights` isn't exposed to the page).

Numbers vary between runs on the same machine, and more when other work runs on
it: on an M4 Pro the high-end medians moved by up to 1 ms between two runs. To
compare two commits, run each more than once, interleaved, and compare like with
like (same machine, same power state, nothing else running).

### Options

Environment variables (comma-separated where plural):

| Variable                                        | Default                | Meaning                                             |
| ----------------------------------------------- | ---------------------- | --------------------------------------------------- |
| `PERF_BASE`                                     | `librequake`           | Base, as `--base`                                   |
| `PERF_GAME`                                     | none                   | Game directory, as `--game`                         |
| `PERF_MAPS`                                     | `lq_e1m1,lqdm2,lqdm4`  | Maps for the spin path (required on other content)  |
| `PERF_COMBAT_MAPS`                              | `lq_e1m1`              | Maps for the combat path (other content: first map) |
| `PERF_DEMOS`                                    | `demo3`                | Demos for the demo path (other content: none)       |
| `PERF_PATHS`                                    | `spin,demo,combat`     | Paths to run (other content: no `demo` unasked)     |
| `PERF_RENDERERS`                                | `webgpu,webgl`         | Backends                                            |
| `PERF_PROFILES`                                 | `high-end,low-end`     | Profiles                                            |
| `PERF_MODE`                                     | `dev`                  | `dev` (Vite dev server) or `prod` (see above)       |
| `PERF_DPR`                                      | `2`                    | The high-end profile's device pixel ratio           |
| `PERF_FRAMES`                                   | `480`                  | Frames per revolution (spin and combat)             |
| `PERF_STAMPS`                                   | off                    | `1` adds `frameMs` to each result                   |
| `PERF_GPU`                                      | on                     | `0` skips the GPU pass (`gpu` is `null`)            |
| `PERF_OUT`                                      | `out/perf-<time>.json` | Output file                                         |
| `PERF_DEVICE`                                   | none                   | `android`: a phone over USB (see below)             |
| `PERF_UNCAPPED`                                 | on                     | Device mode: `0` skips the `vid_vsync 0` pass       |
| `PERF_SUSTAIN`                                  | off                    | Seconds of sustained combat, instead of the paths   |
| `PERF_SUSTAIN_MAP`                              | `lqdm4`                | Its map (other content: the first of `PERF_MAPS`)   |
| `PERF_SERVERS`                                  | none                   | `worker`: measure the server Worker (see below) |
| `PERF_ROUNDS`                                   | `1`                    | Rounds of `PERF_SERVERS`                            |
| `PERF_RTT_SAMPLES`                              | `30`                   | Jumps timed per run (round trip)                    |
| `PERF_PACED`                                    | off                    | Desktop: `1` keeps vsync and the frame-rate limit   |
| `HEADED`, `CHANNEL`, `SWIFTSHADER`, `ICARO_URL` | as for the smoke test  |                                                     |

Flags: `--prod`, the same as `PERF_MODE=prod` (`deno task perf --prod`), and
`--base` and `--game` (above).

### A real phone: `PERF_DEVICE=android`

The same passes in Chrome on an Android phone attached over USB. Setup:

1. On the phone, enable Developer options and USB debugging, and accept this
   computer's key (`adb devices` lists it as `device`). `adb` is `$ADB`, else
   the Android SDK's `platform-tools`, else `adb` on the `PATH`; with several
   devices set `ANDROID_SERIAL`.
2. Unlock it, open Chrome and keep it in front, in landscape (auto-rotate on).
3. Keep the screen on for the whole run: a sleeping phone draws no frames and a
   pass never ends. `adb shell svc power stayon true` does it while it is
   plugged in; set it back afterwards (`stayon false`, or your own setting).
   Leave the phone alone while it measures.

```bash
PERF_DEVICE=android deno task perf
```

```bash
PERF_DEVICE=android deno task perf --prod
```

The harness opens the dev server to the phone with `adb reverse` (same
`127.0.0.1` port, so the page is a secure context), reaches Chrome with
`adb forward tcp:<port> localabstract:chrome_devtools_remote`, and connects with
Playwright's `chromium.connectOverCDP`. It opens its own tabs in your Chrome
profile, closes only those, clears its origin's storage and adds `sw=off`.

How it differs from the desktop run:

- One profile, `device`: no CPU throttle and no viewport or pixel-ratio
  emulation. `PERF_PROFILES` is ignored; `PERF_DPR` sets `?dpr=` (a number or
  `native`) instead of the page's own ratio (capped at 2 on a phone).
- Chrome can't be launched with flags, so frames stay paced by the display:
  `medianMs` is the refresh interval while the phone keeps up, and `slowFrames`
  counts the frames over 1.5 medians. Compare cost with `main.taskMs`,
  `main.scriptMs`, `gpu` and `uncapped`.
- `uncapped` (spin and combat, dev server only) runs the path again with
  `vid_vsync 0`: `meanMs`, `taskMs` and `scriptMs` per engine frame, counted by
  `rFrameCount`; `refreshes` is how many display refreshes passed meanwhile.
- `thermals` (after each load) and the report's `device.thermalsBefore` and
  `thermalsAfter` hold Android's thermal status, the HAL's temperatures and the
  battery's. `device` names the model, SoC, Android version and screen.
- Chrome on Android may not expose a GPU timer to WebGL2: `gpu` is then `null`.

`PERF_SUSTAIN=300` replaces the paths with five minutes of combat on `lqdm4`, to
see thermal throttling: frame times, GPU time and thermals every 10 s, and the
thermals again a minute later. On the dev server it runs with `vid_vsync 0`, as
hard as the phone can (`engineFrameMs` is the time per engine frame); with
`PERF_UNCAPPED=0` or `--prod` it is paced by the display. Set
`PERF_RENDERERS=webgpu`, or it runs once per backend.

An interrupted run can leave its tab open and its `adb` rules behind:
`adb forward --remove-all` and `adb reverse --remove-all` clear them.

### The server Worker: `PERF_SERVERS`

For stage 4 ([separate realms](../../docs/design/stage-4-separate-realms.md),
"Latency and frame budget"): extra passes on the spin and combat paths that
measure the single-player server's Worker (`tools/browser/realms.js`). The
comparison against a server on the page's thread
([perf-realms](../../docs/perf/perf-realms-2026-12.md)) needs a checkout from
before that server was removed.

```bash
PERF_SERVERS=worker PERF_ROUNDS=3 PERF_PROFILES=high-end PERF_PACED=1 \
  PERF_PATHS=spin,combat PERF_MAPS=lq_e1m1,lqdm4 PERF_GPU=0 deno task perf
```

```bash
PERF_DEVICE=android PERF_SERVERS=worker PERF_ROUNDS=3 deno task perf
```

`PERF_SERVERS=worker,worker` is an A/A run: the same server twice per round, to
size the noise (`slot` tells the two apart). Each result gets `server`,
`round` and `slot`, and these passes and fields:

| Field             | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rtt`             | **Tick round trip**, a pass after the timed one: `PERF_RTT_SAMPLES` jumps. Each waits until the player has stood still on the ground for 10 frames and then, with `PERF_RTT_SETTLE=spread` (the default), for a further fraction of the 72 Hz tick interval, a different one each jump (its index times the golden ratio, mod 1), so the jumps start evenly between ticks. It then takes t0 = `performance.now()` in a `requestAnimationFrame` callback that runs after the engine's and queues `+jump`. t1 is `performance.now()` in the first such callback after the client's `cl.mvelocity[0][2]` (the velocity in the server's `svc_clientdata`) reads over 100: the end of the page frame that read the reply. `samplesMs` holds every t1 - t0; `medianMs`, `p95Ms`, `medianFrames` (page frames from t0 to t1), `pageFrameMedianMs` (the page's frame during this pass), `misses` (no reply within 2 s) and `spurious` (a rise with no jump held, as a rocket's push on the combat path can give). `settle` says which start was used. The view turns as on the spin path. |
| `rtt.tickToReply` | Median and p95 of t1 minus the start (`requestAnimationFrame` time) of the frame that sent the move: the round trip without the wait for the next tick, so it doesn't depend on where t0 fell. In thread that frame is the one that read the reply; with a Worker, the frame that posted the `tick`. `tickToReplyMs` holds every sample.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `rtt.phaseMs`     | Each jump's t0 minus the start of the last frame before it that sent a tick (in thread, one that read a new server message, `cl.mtime[0]`; with a Worker, one that posted a `tick`): where the jump started between ticks. With `PERF_RTT_SETTLE=frames` (10 still frames, the start before December 2026) t0 comes a fixed number of frames after the frame that read a reply, so on an uncapped desktop these cluster and the wait for the next tick is nearly the same for every jump: short in thread and, with the Worker reading the reply a frame or two later, often a whole tick ([perf report](../../docs/perf/perf-realms-2026-12.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `rtt.split`       | With a Worker: each sample's time from t0 to the first `tick` the page posts after it (`toTick`), from that tick to its `tock` (`turnaround`), and from the tock to t1 (`toRead`). `rtt.ticks` gives the gaps between the ticks posted during the pass and `late`, how many are over 1.5 of the 72 Hz interval. An init script records these by wrapping `MessagePort.prototype.postMessage` and the port's `onmessage`. Null in thread.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `workerHeap`      | The server Worker's heap after a full GC, after the load and after the passes: `Runtime.getHeapUsage` over CDP (`Target.setAutoAttach` without flattening, on the page's session). `usedMB` is the V8 heap; `backingStorageMB` is the `ArrayBuffer` contents, the paks among them, where Chrome reports it. `workers` lists every dedicated Worker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `pageHeap`        | The page's `Runtime.getHeapUsage`, the same way (`heap` stays `JSHeapUsedSize`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `autosave`        | `hide`: the page is hidden and the harness waits up to 5 s for the autosave slot and its record (`quake_save_autosave`, `quake_autosave_meta`) to be written. `landed`, `inEventMs` (the engine's listeners: the synchronous part), `slotMs` and `metaMs` (from the event to each write). Under Playwright no page ever becomes hidden: minimizing the desktop window, switching tabs over CDP, and on a phone a new tab or the Home key all leave `visibilityState` "visible". So `visibilityState` is overridden and `visibilitychange` dispatched. The engine runs its hide code, but frames keep coming, where a real hide stops them. `close`: the page is closed (Playwright's `page.close`, which fires `pagehide` and then `visibilitychange`). After 1 s a page on the same origin (the web manifest) reads whether a record was written and the save it names is stored (`landed`; `offers` is its slot: the page is gone before the server's own save lands, so it is an earlier one). An init script times the events before the engine's listeners and the `localStorage` writes. The agent is detached first, because an agent-driven page doesn't autosave.                                                            |

Every run clears the origin's storage at its end, so the next run's Worker
isn't sent a save in `init`.

`PERF_PACED=1` keeps headless Chromium's vsync and frame-rate limit on the
desktop, so frames come at 60 Hz as a player's do. Uncapped frames (the
default) take about 1 ms, so "one page frame" in the round trip means
something else, and the Worker's tick-to-tock time grows a long tail there.
The phone is always paced. Paced at 60 Hz every frame runs a tick, so where a
jump starts doesn't matter there.

`tools/browser/perf_compare.js` summarizes one or more such reports as
Markdown. Per configuration and server it gives the medians over rounds and
the round trip and tick to reply pooled over every sample. Reports whose
jumps started 10 frames after the landing (`PERF_RTT_SETTLE=frames`, or
from before it) are labelled `frames-settle` and kept apart. It also gives the spread between
rounds of one server (the A/A noise), the Worker's split and stage 4's bar
(decision 14). The bar is met when the Worker's p95 round trip is at most the
in-thread one plus one page frame (`pageFrameMedianMs`) plus 2 ms, and its p95
frame time is no higher. A margin no larger than the A/A spread is "within
noise".

```bash
deno run -A tools/browser/perf_compare.js out/perf-a.json out/perf-b.json
```

The CPU throttle of the `low-end` profile slows only the page's main thread,
not the server Worker.

**Heavy map:** `lqdm4`, picked from a survey of all 56 LibreQuake maps
(`PERF_PROFILES=high-end PERF_RENDERERS=webgpu PERF_FRAMES=120`, every map in
`PERF_MAPS`). Over the spin at its spawn point it averaged 4251 draw calls and
20125 triangles a frame, second on both counts (`lqdm3` drew the most, 4947, and
`lqdm13` had the most triangles, 21790). `lq_e1m1` averaged 1264 draw calls and
3371 triangles, `lqdm2` 1428 and 3946. The survey sees only what is in view from
the spawn point.
