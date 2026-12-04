# Performance baseline, 2026-12-02

Measured at `dev` `d92d4b9` (Phase 5 closed; #426 may still be open), clean
tree, on one machine. This is a snapshot: check claims against the code before
relying on them. The step table (Phase 6) is in
`docs/archive/architecture-phases-2026-12.md`.

## Summary

- **The low-end profile is CPU-bound on the main thread, and every p95 is under
  11 ms.** Median frame times are 2.0–6.7 ms on WebGPU and 2.2–9.2 ms on WebGL2.
  That is inside a 16.7 ms (60 fps) budget with 4× CPU throttle, on this
  machine's GPU. How a phone's GPU and memory behave is **not measured**.
- **Where the time goes:** about half of a frame is the three.js cost of drawing
  the world's `BatchedMesh` objects. `lq_e1m1` has 1011 of them and draws 171
  per frame; hiding them takes the WebGPU frame from 3.8 to 1.8 ms and the
  WebGL2 frame from 5.6 to 1.5 ms. The cost follows the number of visible
  objects, not draw calls or triangles (3.8k–22.7k a frame). On `lqdm4` another
  1.5–1.9 ms is 148 per-surface water/warp meshes. The engine's own simulation,
  HUD and view setup is 1.0–1.2 ms (0.8–1.0 on WebGL2).
- **Allocation and GC are not a frame-time problem.** One or two scavenges per
  480 frames, 1.4–4.8 ms of GC in total. There is one clear breach of the Phase
  3 rule (no getters on hot paths): the `cl_frame` getters allocate about 15 KB
  a frame.
- **JS heap after load is 51–100 MB** (`lq_e1m1` is the worst), before pak
  buffers and GPU memory.
- **Load takes 2.1–4.0 s at 4× throttle** on the dev server on localhost
  (0.8–1.4 s unthrottled). No phase breakdown exists, and the production bundle
  was not run.

## Method

| Item     | Value                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Machine  | Apple M4 Pro, 12 cores, macOS (Darwin 27.2.0), on AC power and charging (62%); nothing else running                                                                            |
| Browser  | Playwright's Chromium 159.0.8154.6, headless                                                                                                                                   |
| Adapters | WebGPU `apple metal-3`; WebGL2 `ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro)`                                                                                             |
| Server   | Vite dev server (unbundled `src/`, pre-bundled three.js): not the production bundle                                                                                            |
| Content  | LibreQuake `v0.09-beta`; maps `lq_e1m1`, `lqdm2`, `lqdm4`                                                                                                                      |
| Path     | `deno task perf`: `god`, `notarget`, one yaw revolution per 480 frames at the spawn point; one warm-up revolution, one timed. Static view: no combat, no dlights, no particles |
| High-end | 1440×900, DPR 2 (2880×1800 buffer), no throttle                                                                                                                                |
| Low-end  | 915×412 mobile viewport, touch, DPR 1, CDP CPU throttle 4×                                                                                                                     |

`deno task perf` was run twice (run 1 and run 2 below) and the benches once. Two
more scripts, written for this baseline and kept outside the repo (see "Raw
data"), measure what `perf.js` doesn't:

- **`p6-probe.mjs`:** low-end only. Main-thread task and script time from CDP
  `Performance.getMetrics`, minor and major GCs from a trace, a sampling CPU
  profile and a sampling heap profile.
- **`p6-probe2.mjs`:** low-end only. The throttle is on before navigation (load
  time), the heap is read after `HeapProfiler.collectGarbage`, and the scene is
  counted. It then does an **ablation**: it wraps `renderer.render` and hides
  parts of the scene for each frame (`noWorldBatches`: the `world_*`
  BatchedMeshes; `noWorldGroup`: the whole `quake_world` group, which adds the
  water/warp and sky meshes; `noOthers`: everything outside that group;
  `staticMatrices`: `matrixAutoUpdate = false` on the world batches; `noRender`:
  no `renderer.render` call at all). The raw `.cpuprofile` was saved for each
  run, with inclusive times and callers rolled up from it.

**Which numbers to quote.** Frame times and draw counts come from
`perf-run1/2.json` (the real harness). The probes' own frame times read 35–45%
higher (for example WebGPU `lqdm4` 9.0 ms against 6.7), because of tracing, the
profiler and the render wrapper; use the probes for **proportions and
differences within one probe**, not for absolute frame times. The ablation
tables below are from `p6-probe2.mjs` and are comparable with each other only.

## Frame time

`median / p95` in ms, run 1 and run 2 (the two runs differ by at most 0.3 ms at
the median and p95). Draw calls and triangles are per frame.

### Low-end (915×412, DPR 1, 4× throttle)

| Backend | Map       | p50 (run 1 / 2) | p95 (run 1 / 2) | Worst (run 1 / 2) | Draw calls | Triangles |
| ------- | --------- | --------------- | --------------- | ----------------- | ---------- | --------- |
| WebGPU  | `lq_e1m1` | 4.0 / 3.9       | 6.0 / 5.9       | 9.1 / 11.3        | 1357       | 3847      |
| WebGPU  | `lqdm2`   | 2.1 / 2.1       | 3.8 / 3.7       | 6.9 / 6.9         | 1553       | 4519      |
| WebGPU  | `lqdm4`   | 6.7 / 6.7       | 8.1 / 7.9       | 10.4 / 10.8       | 4445       | 22664     |
| WebGL2  | `lq_e1m1` | 6.0 / 6.1       | 8.6 / 8.9       | 12.5 / 13.4       | 147        | 3847      |
| WebGL2  | `lqdm2`   | 2.2 / 2.2       | 4.7 / 4.9       | 6.5 / 6.1         | 82         | 4520      |
| WebGL2  | `lqdm4`   | 9.2 / 9.0       | 10.3 / 10.3     | 11.6 / 12.0       | 309        | 22663     |

### High-end (1440×900, DPR 2, no throttle)

| Backend | Map       | p50 (run 1 / 2) | p95 (run 1 / 2) | Worst (run 1 / 2) | Draw calls | Triangles |
| ------- | --------- | --------------- | --------------- | ----------------- | ---------- | --------- |
| WebGPU  | `lq_e1m1` | 1.3 / 1.2       | 2.0 / 2.0       | 3.4 / 2.9         | 1276       | 3435      |
| WebGPU  | `lqdm2`   | 0.8 / 0.8       | 1.5 / 1.5       | 2.3 / 3.3         | 1445       | 4023      |
| WebGPU  | `lqdm4`   | 1.4 / 1.4       | 2.4 / 2.2       | 3.9 / 3.3         | 4278       | 20410     |
| WebGL2  | `lq_e1m1` | 2.9 / 3.0       | 5.1 / 5.0       | 5.5 / 7.4         | 132        | 3435      |
| WebGL2  | `lqdm2`   | 2.3 / 2.1       | 7.5 / 7.4       | 9.3 / 9.2         | 72         | 4022      |
| WebGL2  | `lqdm4`   | 5.1 / 5.1       | 7.4 / 7.3       | 9.0 / 8.8         | 276        | 20408     |

Reading these:

- **Draw calls are not comparable across backends.** `three`'s WebGPU backend
  issues one `drawIndexed` per merged `BatchedMesh` range
  (`WebGPUBackend.js:2147`), WebGL2 issues one `multiDraw` per batch. 4445
  against 309 on `lqdm4` is a counting difference, and WebGPU is the faster
  backend here (6.7 against 9.2 ms). Compare each backend with itself.
- **Triangles are tiny** (3.8k–22.7k): vertex and fill work on this GPU is not
  what the frame is waiting for. On a phone GPU, fill and the lightmap shader at
  915×412 are unmeasured.
- **High-end WebGL2 is spiky** (`lqdm2` p50 2.1–2.3 ms, p95 7.4–7.5 ms) and
  slower than WebGPU at DPR 2. It is unthrottled, so this is real on this
  machine; the cause is not known (ANGLE/Metal and 2880×1800 fill are the
  candidates).
- **Low-end is mostly main-thread bound:** WebGPU high-end `lqdm4` is 1.4 ms and
  low-end is 6.7 ms, near the 4× throttle (the throttle slows the page's main
  thread only).

## Main thread, allocation, GC, memory, load (low-end)

From `p6-probe.mjs` and `p6-probe2.mjs`, 480 timed frames per row, under the 4×
throttle. Main-thread `task`/`script` are per frame (CDP `TaskDuration` and
`ScriptDuration`), from the probe run, so they read a little high against
`perf.js` (see Method).

| Backend | Map       | Task ms | Script ms | Minor / major GCs | Allocated KB/frame (est.) | JS heap after GC, MB | Geometries / textures |
| ------- | --------- | ------- | --------- | ----------------- | ------------------------- | -------------------- | --------------------- |
| WebGPU  | `lq_e1m1` | 4.4     | 3.9       | 1 / 0             | 63                        | 99.7                 | 244 / 551             |
| WebGPU  | `lqdm2`   | 3.3     | 2.7       | 1 / 0             | 49                        | 51.4                 | 166 / 246             |
| WebGPU  | `lqdm4`   | 9.3     | 8.5       | 2 / 0             | 128                       | 65.5                 | 320 / 431             |
| WebGL2  | `lq_e1m1` | 8.8     | 8.1       | 1 / 0             | 66                        | 101.2                | 229 / 522             |
| WebGL2  | `lqdm2`   | 3.0     | 2.6       | 1 / 0             | 54                        | 51.8                 | 166 / 246             |
| WebGL2  | `lqdm4`   | 9.6     | 9.0       | 2 / 0             | 133                       | 66.8                 | 320 / 431             |

- **Layout and style time is 0** (`LayoutDuration`, `RecalcStyleDuration`): the
  canvas is the page.
- **GC:** one or two scavenges in a 480-frame revolution, 1.4–4.8 ms in total,
  no major GC. Allocation is estimated from bytes freed by those scavenges, so
  it is a rough figure (about 3–8 MB/s at 60 fps); it is not a frame-time
  problem. Where it comes from, by the sampling heap profile (shares of the
  sampled bytes, WebGPU `lq_e1m1` / `lqdm4`):
  - `three` `Attributes.update`: 29% / 31%; on `lqdm4` also `_update`
    (per-object bindings) 10% and `updateNumber` 10%.
  - **`get time` in `src/core/client/cl_frame.ts:18`: 26% / 15%** (about 15 KB a
    frame). The getter returns `cl.time`, a double, so each read allocates a
    heap number. `R_TextureAnimation` (`gl_rsurf.ts`, per surface) and
    `R_WarpTime` read it through `r_bound.r_frame.time` every call. This breaks
    the carried over Phase 3 rule on hot-path getters.
  - Engine files: `R_DrawAliasModel` 1.5%, `SV_Move` 1.3%, `EmitWaterPolysQuake`
    1.2% (the last on `lqdm4`).
- **JS heap:** after `collectGarbage`. An unforced reading of the same pages
  (`performance.memory`) was 138–247 MB, so the peak before GC is what a phone's
  memory limit sees. The numbers exclude the pak `ArrayBuffer`s (about 55 MB
  transferred per map) and all GPU memory (551 textures on `lq_e1m1`). No heap
  snapshot was taken, so what retains the 100 MB is **unknown**. **Done
  (#449):** `perf-memory-load-2026-12.md` takes the snapshot and breaks the heap
  down.
- **Load at 4× throttle**, navigation to "map signed on and 30 frames drawn":
  `lq_e1m1` 3.9–4.0 s, `lqdm2` 2.1–2.2 s, `lqdm4` 2.6–2.8 s (0.8–1.4 s
  unthrottled, `p6-probe.mjs`). This is the dev server on localhost: 208
  requests, 53–58 MB of content, unminified, no network latency. It includes
  shader and pipeline warm-up. **There is no phase breakdown.** **Done (#449):**
  the `icaro:*` load-phase marks and `perf.js`'s `load.phases` give one
  (`perf-memory-load-2026-12.md`).
- **Production bundle** (`deno task client-build`, `cloudflare/client/dist/`,
  not run in a browser): `three` chunk 1.11 MB (299 KB gzip), `index` 889 KB
  (291 KB gzip), `zip-core` 113 KB (40 KB gzip), `libopenmpt.worklet` 1.81 MB
  (549 KB gzip), 74 files and 19.3 MiB including source maps. Critical-path
  JavaScript is about 630 KB gzip. How much of three.js is tree-shaken was not
  measured.

## Where the time goes

Ablation, `p6-probe2.mjs`, p50 / p95 in ms per frame, low-end, with the **render
objects in the scene** from a census of the scene graph.

| Variant                                    | WebGPU `lq_e1m1` | WebGPU `lqdm4` | WebGL2 `lq_e1m1` | WebGL2 `lqdm4` |
| ------------------------------------------ | ---------------- | -------------- | ---------------- | -------------- |
| base                                       | 3.8 / 5.7        | 6.5 / 7.8      | 5.6 / 8.7        | 8.9 / 10.1     |
| `noWorldBatches` (hide `world_*`)          | 1.8 / 3.1        | 3.1 / 4.1      | 1.5 / 2.6        | 3.2 / 4.2      |
| `noWorldGroup` (adds water/warp, sky)      | 1.7 / 2.8        | 1.6 / 2.4      | 1.5 / 3.0        | 1.3 / 2.1      |
| `noOthers` (objects outside `quake_world`) | 3.5 / 6.1        | 5.9 / 7.2      | 5.4 / 7.9        | 8.5 / 9.5      |
| `staticMatrices` (no matrix updates)       | 3.4 / 5.7        | 6.1 / 7.5      | 5.4 / 7.9        | 8.7 / 9.8      |
| `noRender` (no `renderer.render`)          | 1.0 / 2.0        | 1.2 / 1.9      | 0.8 / 1.4        | 1.0 / 1.6      |

Scene census at the spawn point: `lq_e1m1` has **1040 objects, 1011
`BatchedMesh`es, 171 visible** (`R_SetWorldBatchVisibility` hides the rest);
`lqdm4` has 398 objects, 223 batches (205 visible) and **171 plain `Mesh`es, 148
of them under `quake_world`** (one per visible water/warp surface,
`R_DrawTurbSurface`, plus sky); `lqdm2` 192 objects (84 batches, 67 visible).
Every object has `matrixAutoUpdate = true`.

What the table says, in ms of the base frame (WebGPU / WebGL2):

| Part                                                | `lq_e1m1` | `lqdm4`   | Measured how                      |
| --------------------------------------------------- | --------- | --------- | --------------------------------- |
| Engine (simulation, HUD, view, no `render`)         | 1.0 / 0.8 | 1.2 / 1.0 | `noRender`                        |
| World `BatchedMesh`es drawn by three.js             | 2.0 / 4.1 | 3.4 / 5.7 | base − `noWorldBatches`           |
| Water/warp and sky meshes (`quake_world`)           | 0.1 / 0.0 | 1.5 / 1.9 | `noWorldBatches` − `noWorldGroup` |
| Objects outside `quake_world` (entities, particles) | 0.3 / 0.2 | 0.6 / 0.4 | base − `noOthers`                 |
| Matrix updates (upper bound for a fix)              | 0.4 / 0.2 | 0.4 / 0.2 | base − `staticMatrices`           |

On `lq_e1m1` the remainder to base (`noRender` floor and the rows above
subtracted; about 0.4–0.5 ms) is the scene's fixed three.js cost. On `lqdm4` the
rows sum to base or slightly above (6.7 against 6.5 ms on WebGPU), so the
ablations overlap and are not additive there.

- **World batches cost per visible object, not per draw call.** WebGL2 on
  `lq_e1m1` makes 147 draw calls and still spends 4.1 ms (about 24 µs a visible
  batch under the throttle); WebGPU spends 2.0 ms (12 µs). The sampling profile
  agrees: three.js is 25–56% of sampled main-thread time (39–56% on `lq_e1m1`
  and `lqdm4`) (`_renderObjectDirect`, `updateMatrixWorld`, `RenderObjects.get`,
  `updateBinding`/`writeBuffer`, `project`), `(program)` native 17–42%,
  `src/render/` 6–10%, the rest of `src/` about 5–8%. On WebGPU `lqdm4`,
  `_renderObjects` is 49% inclusive and `_update` (per-object binding updates,
  including `writeBuffer` from `updateBinding`) 10%.
- **`updateMatrixWorld` visits all 1040 objects every frame** (10.6% inclusive
  on WebGPU `lq_e1m1`, 2.5–3% on `lqdm4`), though the 840 hidden batches are
  never drawn and the world never moves. Making the world static is worth up to
  0.2–0.4 ms.
- **The engine's own code is small.** `R_RecursiveWorldNode` 5–6% inclusive,
  `R_DrawWorld` 7–9%, `BoxOnPlaneSide` 1.8%, `SCR_UpdateScreen` HUD/2D
  `drawImage` about 1%. The simulation (`Host_ServerFrame`) is 2–4%.
- **Allocations and GC** are covered above; the per-frame getter is 0.5–1% of
  main-thread time, so it is a hygiene fix, not a frame-time win.

## Bench results

All benches in `tools/bench/`, run once each, on an idle machine
(`deno run --allow-read --allow-env tools/bench/<name>_bench.js`; medians).
Output files are listed under "Raw data". The checksums below are the baseline
for Phase 6: they must not change unless a step intentionally changes behaviour.

| Bench    | Result                                                                                                                                                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server` | 2000 frames, 200000 traces. `start` load1 22.8 ms, load 9.1, physics 1.6, traces 101.1, checksum `55023615`; `lq_e1m1` 49.9 / 26.2 / 53.8 / 221.6, `401018608`; `lq_e1m3` 20.1 / 16.3 / 25.4 / 201.5, `176033695`; `lq_e0m1` 10.7 / 8.5 / 39.5 / 175.1, `133020633` |
| `build`  | cold / build ms, hash: `start` 8.1 / 3.4 `cb73a64`; `lq_e1m1` 55.6 / 44.5 `fb0f7a3a` (37 lightmaps, 91071 verts); `lq_e1m3` 23.3 / 21.9 `e53be892`; `lq_e0m1` 9.1 / 9.1 `7ebb6971`; `lq_e2m3` 37.4 / 28.9 `fa81d41c`                                                |
| `model`  | 63 models, 54.8 ms, hash `43ebaf0c`                                                                                                                                                                                                                                 |
| `net`    | 8 clients, 300 frames, send µs/client, parse µs, predict µs: `lq_e1m3` 6.7 / 3.0 / 37.4 (`3f5876b8`, `d2a2b5e1`, 12192916.002); `lq_e0m1` 2.9 / 0.9 / 10.9; `lqdm1` 6.1 / 1.2 / 4.7; `lq_e1m2` 4.5 / 1.3 / 9.5 (full checksums in the output file)                  |
| `load`   | BSP load median / first: `start` 1.6 / 9.7 ms; `lq_e1m1` 19.3 / 27.6; `lq_e1m3` 9.9 / 6.3; `lq_e0m1` 3.1 / 3.1; models 0.1–0.2                                                                                                                                      |
| `world`  | `lq_e1m1` visibility 65.3 µs, `R_MarkLeaves` 8.7 µs, 345 turb and 91 sky surfaces; water calls 0.9 now against 0.1 grouped, sky 12.5 against 0.6; `lq_e2m3` water 31.3 against 0.9; others in the output file                                                       |
| `render` | Prints `Sys_Error: W_GetLumpinfo: conchars not found` before the 2D rows (known); `R_DrawParticles` 12000 blood 46.5 µs, 2000 explosion 18.0 µs; rocket trail 2.8 µs; alloc/free churn (4 rockets) 179.4 µs                                                         |

The CPU benches agree with the browser numbers: on this machine the engine's
simulation, BSP and particles are tens of microseconds to a few milliseconds,
nowhere near the world-draw cost above. They are single-sample runs here; the 5%
timing gate needs interleaved A/B runs (see the Phase 5 handover's "Bench
noise").

## Limits: what this does not tell us

The harness's low-end profile is a relative signal, not a device.

- **The CDP throttle slows only the page's main thread.** It does not slow the
  GPU, the GPU process, the compositor, memory bandwidth or the network. The GPU
  is an M4 Pro's. A frame that is GPU-bound on a phone looks CPU-bound here.
- **The path is a static spin.** No combat, no dynamic lights, no particles, no
  sound, no touch input, one view point per map (the spawn point). Entity-heavy
  and effect-heavy scenes are untested.
- **Dev server, not production.** Unminified `src/`, 208 module requests,
  localhost. Load time and heap may differ in the production bundle.
- **The probes perturb the numbers** (tracing, profiler, wrapper): proportions
  only.
- **Draw calls are not comparable across backends** (see above).

Numbers that **need a real low-end device** (the maintainer's phone or a cheap
Android; the only phone test so far was a Galaxy S25 Ultra, in
`docs/mobile-roadmap.md`, which is not low-end):

- GPU and fill-rate time at DPR 1–3, including the lightmap/overbright shader
  and the post-process pass; whether `vid_dynres`'s thresholds (never checked on
  a phone) step at the right frame times.
- Thermal throttling over a few minutes of play.
- Memory pressure: the real JS heap peak, GPU memory (551 textures on
  `lq_e1m1`), and whether the tab is killed.
- Shader/pipeline compile and texture upload time (load and first-view hitches).
- Production-bundle load over a real network, and from the service worker cache.
- **Which backend a cheap phone gets.** If it falls back to WebGL2, the WebGL2
  rows are the ones that matter: it is the slower backend here (1.4–1.7× on
  `lq_e1m1` and `lqdm4` at low-end, `perf-run1`), and its per-object cost is
  about twice WebGPU's.
- The shape of a real device's CPU slowdown (4× is a convenience, not a
  measurement).

## Found along the way (not fixed)

- `deno task perf` with a **relative `PERF_OUT`** crashes after the runs:
  `mkdirSync('/browser/out/')`, because the directory is built from `file://` +
  the path. The results are lost. Use an absolute path, or fix `perf.js`.
  **Fixed (#429).**
- `tools/bench/render_bench.js` still prints `W_GetLumpinfo: conchars not found`
  (known; the 2D rows are a smoke test only). Its and the other benches' header
  comments still say "bootstraps the import cycle". **Fixed (#427)**: its 2D
  rows draw for real, and the stale bootstrap imports are gone.
- `tools/browser/out/` is gitignored, so the raw JSON of a run is lost unless
  `PERF_OUT` points somewhere durable.

## Open items from the plan that bear on performance

The "Steps" (1–16) and "Open questions" (1–10) in
`docs/archive/architecture-plan-2026-11.md` are the old (2026-11) plan. Checked
at `d92d4b9`, every step is done and every question is settled or is about layer
order (questions 1–4 and 6), with no performance content. What carries over:

- **The Phase 3 rules**, which Phase 6 inherits: no getters or allocations on
  hot paths, bench checksums unchanged, C reference names kept, the 5% timing
  gate with interleaved A/B runs. The `cl_frame` getters (above) are a measured
  breach; their header said they are getters because the module sits in the
  client's import cycle, which Phase 5 removed. Checked and done (#435, Phase 6
  step 6.4): `deno task layers` reports no cycles, so the plain fields are
  fields now; the clock getters stay accessors because `cl.time` has several
  writers, and the renderer reads the clock once per frame instead.
- **`render_bench`** is still broken (`conchars not found`), so the 2D hot path
  has no timing gate.
- **Phase 5 follow-ups** (from #426's list): align `RendererLike` with three's
  `WebGPURenderer` (`vid_state.ts`, 5T21 notes), and a core extension type to
  replace the renderer's bridge casts (5T16 counted 13 sites; a quick grep for
  `as unknown as` finds 9 in `src/render/`). Both are type-only: they have no
  performance metric of their own, and they touch the files Phase 6's render
  steps edit, so they should run before them or after them, not between. Also
  listed there, and not performance: a redundant `client_lastcmd_t` cast,
  `agent_mcp.ts`'s `any`, DOM use in `core/`, and one unconfirmed WebGL2 black
  view after a context restore.
- **From the audit and the mobile roadmap**, still open: water/warp grouped by
  texture (`world_bench` shows 0.9–31 water calls now against 0.1–0.9 grouped),
  per-entity CPU vertex lighting in `R_DrawAliasModel`, a GPU-time overlay
  (`scr_showfps`), indirect or instanced world drawing, and how much of three.js
  the bundle drops.

## Proposal: Phase 6 steps

The step table, the wave order and the decisions on it moved to
`docs/archive/architecture-phases-2026-12.md`, "Phase 6, decided 2026-12-02", so
there is one copy. The targets there refer to the "ceiling" and "estimate"
figures in this document.

## Raw data

Outside the repo, in the shared notes folder
`/Users/peter/Library/Application Support/Claude/side-session-notes/local_2ed2d86c-a5aa-4777-bc9d-510bae2d5d11/`
(`tools/browser/out/` is empty: the first run lost its JSON to the `PERF_OUT`
bug above):

- `p6/perf-run1.json`, `p6/perf-run2.json`: `deno task perf`, both profiles,
  both backends, three maps (commit `d92d4b9`, `dirty: false`). Console logs of
  the runs: `/tmp/p6-perf-r1.log`, `/tmp/p6-perf-r2.log` (not durable).
- `p6/probe-low-end.json`: `p6-probe.mjs` (task and script time, GC trace,
  allocation and CPU sampling profiles by function).
- `p6/probe2/probe2.json`, `p6/probe2/<renderer>-<map>.cpuprofile`:
  `p6-probe2.mjs` (load at 4×, heap after GC, scene census, ablation, inclusive
  and caller roll-ups). The `.cpuprofile` files open in Chrome DevTools.
- `p6/bench-{server,build,model,net,load,world,render}.txt`: the bench output.
- `p6-probe.mjs`, `p6-probe2.mjs`, `p6-explore.mjs`: the scripts. Step 6.0 is
  the natural place to land what they measure.
