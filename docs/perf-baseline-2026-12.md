# Performance baseline and Phase 6 proposal, 2026-12-02

Measured at `dev` `d92d4b9` (Phase 5 closed; #426 may still be open), clean
tree, on one machine. This is a snapshot: check claims against the code before
relying on them. The step table at the end is a proposal for the maintainer, not
a decision.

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
  snapshot was taken, so what retains the 100 MB is **unknown**.
- **Load at 4× throttle**, navigation to "map signed on and 30 frames drawn":
  `lq_e1m1` 3.9–4.0 s, `lqdm2` 2.1–2.2 s, `lqdm4` 2.6–2.8 s (0.8–1.4 s
  unthrottled, `p6-probe.mjs`). This is the dev server on localhost: 208
  requests, 53–58 MB of content, unminified, no network latency. It includes
  shader and pipeline warm-up. **There is no phase breakdown.**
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
- `tools/bench/render_bench.js` still prints `W_GetLumpinfo: conchars not found`
  (known; the 2D rows are a smoke test only). Its and the other benches' header
  comments still say "bootstraps the import cycle".
- `tools/browser/out/` is gitignored, so the raw JSON of a run is lost unless
  `PERF_OUT` points somewhere durable.

## Open items from the plan that bear on performance

The "Steps" (1–16) and "Open questions" (1–10) in `docs/architecture-plan.md`
are the old (2026-11) plan. Checked at `d92d4b9`, every step is done and every
question is settled or is about layer order (questions 1–4 and 6), with no
performance content. What carries over:

- **The Phase 3 rules**, which Phase 6 inherits: no getters or allocations on
  hot paths, bench checksums unchanged, C reference names kept, the 5% timing
  gate with interleaved A/B runs. The `cl_frame` getters (above) are a measured
  breach; their header says they are getters because the module sits in the
  client's import cycle, which Phase 5 removed, so the reason should be checked.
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

Each step is one session: at most about 20 files and one browser check. Each
keeps `deno task ci`, `deno task layers` and `deno task smoke` (both backends)
green, leaves the bench checksums above unchanged unless stated, and applies the
Phase 3 rules. Targets are in the harness's low-end ms (4× throttle, this GPU).
**"Ceiling"** means an upper bound measured by the ablation above;
**"estimate"** means a guess that the step's first measurement should confirm.

| Step | Work                                                                                                                                                                                                                                                                                                                                                               | Metric and target                                                                                                                                                                                                                               | Files / scope                                                                                                                                                            | Risk                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.0  | **Harness.** Add to `perf.js`: main-thread task/script ms, GC counts and heap after GC, load time at the throttle, the scene census, an optional production-bundle mode (`vite build` and `preview`), and a gameplay/demo path with dlights, particles and entities (a recorded demo). Fix the relative `PERF_OUT`. Later steps' gates depend on it.               | No frame target. After it, every later step quotes before/after JSON.                                                                                                                                                                           | `tools/browser/perf.js`, `lib.js`, `README.md` (about 3–5 files)                                                                                                         | Low                                                                                                                                                                  |
| 6.1  | **Bench hygiene.** Fix `render_bench`'s `conchars` error so the 2D path has a gate; refresh the stale "bootstraps the import cycle" comments; keep this document's checksums as the baseline.                                                                                                                                                                      | None; restores the 2D timing gate.                                                                                                                                                                                                              | `tools/bench/*.js` (7 files)                                                                                                                                             | Low                                                                                                                                                                  |
| 6.2  | **`RendererLike` aligned with `WebGPURenderer`** (Phase 5 follow-up). Type-only.                                                                                                                                                                                                                                                                                   | None. Clears the way for 6.3 and later by making the renderer port match three's type.                                                                                                                                                          | `platform/vid_state.ts` and its users: `gl_postprocess`, `gl_warmup`, `gl_rmirror`, `gl_softemu`, `webxr`, `vid`, `three_renderer`, `gl_contextloss` (about 10–12 files) | Low (type-only; check the type-stripped JS diff)                                                                                                                     |
| 6.3  | **Core extension type for the renderer's bridge casts** (Phase 5 follow-up): a port-declared renderer slot on `GpuTexture` and `entity_t`. Type-only. Runs after 6.2 (shares `gl_warmup`).                                                                                                                                                                         | None.                                                                                                                                                                                                                                           | `core/render_port.ts`, `gl_playerskin`, `gl_warmup`, `gl_materials`, `gl_model_upload`, `gl_rmain`, and the core types (about 8–12 files)                                | Low                                                                                                                                                                  |
| 6.4  | **Per-frame CPU hygiene** (after 6.0, 6.2, 6.3). Read the frame clock once per frame instead of through the `cl_frame` getter in `R_TextureAnimation`, `R_WarpTime` and the other per-surface readers; make the world batches static (`matrixAutoUpdate = false`, and update the camera and moving objects by hand) so `updateMatrixWorld` skips 840–1000 objects. | Main thread: matrices up to −0.4 ms on WebGPU `lq_e1m1` (−10%) and −0.4 on `lqdm4` (ceiling); allocation −15 KB a frame (estimate, `cl_frame.ts:18`); GC unchanged                                                                              | `gl_rsurf.ts`, `gl_rmain.ts`, `gl_rlight.ts`, `cl_frame.ts`, `r_bind.ts` (about 5 files)                                                                                 | Low–medium: camera and brush entities must still update                                                                                                              |
| 6.5  | **Water and warp surfaces batched.** Group warp surfaces by texture and alpha, as sky already is, instead of one `Mesh` per surface with its geometry rebuilt on the CPU each frame; keep the look of `EmitWaterPolys` (id's C, QuakeSpasm `r_waterwarp`).                                                                                                         | `lqdm4` water/sky meshes 1.5 ms (WebGPU) / 1.9 ms (WebGL2) of the frame: ceiling −1.5/−1.9; `world_bench` water calls 0.9–31 → 0.1–0.9; `EmitWaterPolysQuake` allocation → 0                                                                    | `gl_rsurf.ts`, `gl_warp.ts`, `gl_materials.ts`, the water tests (about 4–6 files). Serial after 6.4 (same file)                                                          | Medium: visual fidelity (warp, lit water, underwater) needs a browser check on both backends                                                                         |
| 6.6  | **Fewer, larger world batches.** Prototype first (session 6.6a: merge the per-(texture, lightmap) batches into one `BatchedMesh` per lightmap page or a texture array with a per-instance index; measure on both backends; no merge if the ablation shows less than 1 ms). Then implement (6.6b).                                                                  | World batches 2.0 ms (WebGPU) / 4.1 ms (WebGL2) on `lq_e1m1`, 3.4 / 5.7 on `lqdm4`: ceiling about half the frame; a realistic first target is half of that (estimate). The cost follows visible objects (171 and 205), so aim for fewer than 40 | `gl_rsurf.ts`, `gl_materials.ts`, `gl_model_upload.ts`, `gl_warmup.ts`, `gl_rmirror.ts`, `gl_sky.ts` (about 8–12 files). Serial after 6.4 and 6.5                        | **High:** the build hash (`build_bench`) changes by design and needs the maintainer's approval; texture-animation, fog, fullbright, `.lit` and water must not change |
| 6.7  | **Sub-draw count on WebGPU.** Order each batch's instances (leaf geometry) so that PVS-visible surfaces are contiguous and merge into fewer `drawIndexed` calls, or rebuild a per-frame index list. Do only if 6.6 leaves the batch count high.                                                                                                                    | WebGPU `lq_e1m1` 1357 → about 171–400 draws; `_draw`/`setVertexBuffer` is about 5–8% of the sampled time (estimate: −0.2 to −0.4 ms)                                                                                                            | `gl_rsurf.ts`, `gl_model_upload.ts` (about 2–3 files). After 6.6                                                                                                         | Medium: instance order changes `build_bench`'s hash by design                                                                                                        |
| 6.8  | **Memory and load investigation.** Heap snapshot of `lq_e1m1` (what holds the 100 MB), a load-phase trace (`performance.measure` marks for BSP, build, textures, warm-up), then the largest fix: for example drop CPU copies of uploaded textures and lightmaps, or defer the shader warm-up.                                                                      | JS heap after GC on `lq_e1m1` 100 MB → under 70 MB (estimate); load at 4× 4.0 s → under 3 s (estimate)                                                                                                                                          | `gl_model_upload.ts`, `gl_rsurf.ts` (lightmaps), `gl_warmup.ts`, `pak.ts`, `librequake.ts` (about 8–12 files). Serial with the `gl_rsurf.ts` steps                       | Medium                                                                                                                                                               |
| 6.9  | **Bundle audit.** What the production client loads before the first frame (630 KB gzip of JS), what three.js tree-shaking drops, and whether the `libopenmpt` worklet (549 KB gzip) loads lazily; split what can be deferred.                                                                                                                                      | Critical-path JS gzip 630 KB → estimate −20% (unmeasured)                                                                                                                                                                                       | `vite.config.ts`, `main.js`, `static/vendor/` loaders (about 4–6 files). Disjoint from every `src/render/` step                                                          | Low–medium: service worker cache names                                                                                                                               |
| 6.10 | **GPU timing in the engine.** `scr_showfps`/`r_speeds`-style overlay with GPU time (WebGPU timestamp queries, WebGL2 `EXT_disjoint_timer_query_webgl2`) next to `renderer.info`, and the same in the harness JSON. Check first that three r187 exposes timestamps for both backends.                                                                               | Gives the GPU number the harness lacks; no frame target                                                                                                                                                                                         | `three_renderer.ts`, `gl_screen.ts`, `tools/browser/perf.js` (about 4–6 files)                                                                                           | Low–medium                                                                                                                                                           |
| 6.D  | **Device pass** (maintainer's phone). Run the harness against a real Android Chrome over USB (CDP), with 6.0 and 6.10 in place: frame times, GPU time, heap and thermals over five minutes; check `vid_dynres`'s thresholds and decide whether a low-end preset is needed.                                                                                         | Replaces every "estimate" above with a device number; sets the real targets                                                                                                                                                                     | `tools/browser/` (remote connection), docs. Needs the device                                                                                                             | Depends on the device                                                                                                                                                |

**Order and parallelism.** The steps touching `gl_rsurf.ts` (6.4, 6.5, 6.6, 6.7,
6.8) must run one after another, and 6.5–6.7 should wait for the harness.

- **Wave A (together, disjoint files):** 6.0 (`tools/browser/`), 6.1
  (`tools/bench/`), 6.2 then 6.3 (`src/` types; 6.3 after 6.2, since they share
  `gl_warmup`), and 6.9 (the bundle; no `src/render/`).
- **Wave B, after 6.0, 6.2 and 6.3 merge:** 6.4, then 6.5, in series; 6.10
  beside them (it touches `three_renderer.ts`, `gl_screen.ts` and the harness,
  not `gl_rsurf.ts`; it must merge `dev` if 6.0 lands first).
- **Wave C:** 6.6a (the prototype, read-only apart from a scratch branch, can
  start with Wave B), then 6.6b, then 6.7 and 6.8, in series.
- **6.D** whenever the device is at hand, after 6.0 and 6.10.

Where to start, if the maintainer wants the shortest path to a visible win: 6.0
and 6.4 (cheap, low risk), then 6.5 (water, `lqdm4`'s second cost), and the 6.6a
prototype to find out whether the half-frame ceiling is real. Everything marked
"estimate" should be re-set from the 6.0 numbers before its step starts.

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
