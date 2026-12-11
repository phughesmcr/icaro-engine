# World batch prototype (step 6.6a), 2026-12-02

A prototype of fewer, larger world batches and what it measured, to decide step
6.6b of `docs/archive/architecture-phases-2026-12.md` ("Phase 6, decided
2026-12-02"). It is a snapshot on `dev` `9530f25` (6.4 and 6.5 merged). The
prototype lives on branch `agent/p6-6a-world-batch-proto-e254aa` (not a PR).
Baseline numbers are in `docs/archive/perf/perf-baseline-2026-12.md`.

## Recommendation: go

Build 6.6b with the prototype's route (texture arrays plus a lightmap array,
per-vertex indices), but see "Risks" first: the GPU time did not fall on every
map, and WebGPU draw calls rise.

- **Objects:** visible world `BatchedMesh` objects fall from 171 to 13
  (`lq_e1m1`) and from 221 to 23 (`lqdm4`), against the target of fewer than 40.
- **Frame time (low-end, `lqdm4` spin, three interleaved rounds):** 6.0 → 3.2 ms
  on WebGPU and 8.1 → 4.2 ms on WebGL2 (best-of-3 median). The gain, 2.8 and 3.9
  ms, is well over the plan's 1 ms rule and over the base's own variation (up to
  1 ms on `lqdm4`, from #440's body). Even the worst prototype round against the
  best base round gains 2.6 and 3.6 ms.
- **The go rests on these frame times.** The maintainer's shortcut (fewer than
  40 objects and lower GPU time settles it) is only half met: the objects fall,
  but the GPU time did not fall on `lqdm4` on either backend (WebGL2 +0.7 to
  +1.4 ms, WebGPU +0.08 ms, inside the noise). It did fall on `lq_e1m1` WebGL2.
- **Not free:** WebGPU draw calls rise 20–30%; the GPU time on `lqdm4` WebGL2
  rose in this run; the textures and lightmaps are in memory twice. All are
  bounded below.

## What the prototype is

Switch: `globalThis.__icaroWorldBatch` = 0 (off, the code `dev` has), 1 (texture
arrays) or 2 (texture arrays and a lightmap array). The perf harness sets it
from `PERF_WORLD_BATCH`. Both levels are one build, so arms run interleaved on
the same bundle.

Instead of one `BatchedMesh` per (texture, lightmap block, underwater), the
world surfaces are grouped by (texture size, underwater, alpha test) and, at
level 1, also by lightmap block.

- **Texture arrays** (`R_BuildWorldArrayBatches`, `gl_rsurf.ts`): one
  `DataArrayTexture` per distinct texture size (13 sizes on `lq_e1m1`, 4 on
  `lqdm4`), one layer per texture frame, copied from the RGBA pixels
  `GL_LoadTexture` made. A parallel array holds the fullbright layers (zero
  where a texture has none). A `texSlot` vertex attribute names the surface's
  texture; a uniform array maps slot to layer, which is how texture animation
  works (the slot's layer is rewritten each frame by
  `R_UpdateWorldTextureAnimations`; no material swap).
- **Lightmap array** (level 2): all lightmap blocks as layers of one
  `DataArrayTexture` whose data is shared with the existing per-block
  `DataTexture`s (subarray views), so `R_LightmapToRGBA` writes both. A `lmPage`
  vertex attribute names the block. `R_UploadLightmapRect` marks the layer for
  re-upload.
- **Material** (`GL_CreateWorldArrayMaterial`, `gl_materials.ts`): the same
  blend as `GL_CreateWorldMaterial` (display-space modulate, `gl_overbright`,
  `r_lightmap`, fullbright add, fog, fence alpha test, underwater warp), with
  the layer read through `texture(array).depth(layer)`.
- The PVS (`instanceVisInfo`), mirrors (`MirrorItem` batch and instance),
  `R_SetWorldBatchVisibility` and the map-change disposal are unchanged: they
  work on instances, and every surface is still one instance.
- A group falls back to the old per-texture batch when one of its texture's
  animation frames has a different size or no RGBA8 pixels (none was visible at
  the spawn on `lq_e1m1` or `lqdm4`).

Scratch code, not 6.6b's: the `globalThis` switch, the duplicate texture copy,
and `perf.js`'s `PERF_WORLD_BATCH`.

## Deterministic results

Low-end profile (915x412, 4x throttle), spin path, `r_gputime` on (about 165 GPU
samples a run unless noted), one run per arm; the base was run twice (`base`,
`base2`) as the noise floor. `vis` is `visibleBatchedMeshes` and `objs`
`visibleObjects` from the census, means over the run. Raw JSON: see "Data".

| Map, backend      | Arm       | vis | objs | Draw calls | GPU median ms | Alloc KB/frame |
| ----------------- | --------- | --- | ---- | ---------- | ------------- | -------------- |
| `lq_e1m1`, WebGPU | base      | 171 | 210  | 1347       | 0.63          | 34             |
|                   | base2     | 171 | 210  | 1347       | 0.61          | 34             |
|                   | textures  | 68  | 107  | 1499       | 0.62          | 34             |
|                   | + lightmp | 13  | 52   | 1760       | 0.58          | 34             |
| `lqdm4`, WebGPU   | base      | 221 | 302  | 4798       | 1.11          | 68             |
|                   | base2     | 221 | 302  | 4798       | 1.11          | 68             |
|                   | textures  | 119 | 200  | 5255       | 1.13          | 51             |
|                   | + lightmp | 23  | 104  | 5770       | 1.19          | 34             |
| `lq_e1m1`, WebGL2 | base      | 171 | 210  | 146        | 3.87          | 68             |
|                   | base2     | 171 | 210  | 146        | 3.50          | 69             |
|                   | textures  | 68  | 107  | 80         | 3.26          | 51             |
|                   | + lightmp | 13  | 52   | 40         | 2.43 (21 smp) | 29             |
| `lqdm4`, WebGL2   | base      | 221 | 302  | 218        | 5.70          | 103            |
|                   | base2     | 221 | 302  | 218        | 4.94          | 69             |
|                   | textures  | 119 | 200  | 163        | 4.64          | 68             |
|                   | + lightmp | 23  | 104  | 83         | 6.38 (36 smp) | 98             |

Other deterministic numbers (spin, one run): world `BatchedMesh` objects in the
scene 1016 → 247 → 28 on `lq_e1m1` and 239 → 125 → 23 on `lqdm4` (the 16 water
batches on `lqdm4` are not merged yet, so 23 there is mostly water). Renderer
geometries 332 → 91 and 368 → 161; renderer textures 672 → 129 and 583 → 146; JS
heap after load 100 → 89 MB and 66 → 62 MB; load time (4x throttle, WebGPU) 4.3
→ 3.6 s and 2.8 → 2.1 s. Triangles drawn rise 19% on `lq_e1m1` (3847 → 4581) and
7% on `lqdm4` (26528 → 28373). The likely cause, not checked: a merged batch
spans the whole map, so three.js's whole-batch bounding-sphere test no longer
culls it, and every PVS instance is drawn.

What to read from it:

- Objects fall as aimed and WebGL2 draw calls fall with them (218 → 83): WebGL2
  draws a `BatchedMesh` with one multi-draw call, so fewer objects is fewer
  draws.
- **WebGPU draw calls rise** (4798 → 5770 on `lqdm4`; 1347 → 1760 on `lq_e1m1`).
  The cause is not shown. The likely one is the same as the triangle rise above:
  a merged batch spans the whole map, so the whole-batch frustum test no longer
  culls it and sub-draws are issued for every PVS instance, not just those in
  view. Each instance is a sub-draw on WebGPU, so merging does not remove any.
  6.7 (sub-draws by instance order) is the follow-up and may cut them; the cause
  must be checked first (see Risks, 2).
- **GPU time did not fall everywhere.** `lq_e1m1` WebGL2 −1.1 to −1.4 ms
  (3.87/3.50 → 2.43); `lqdm4` WebGL2 **+0.7 to +1.4 ms** (5.70/4.94 → 6.38) and
  WebGPU +0.08 ms; combat on WebGPU `lq_e1m1` 0.66 → 0.85 ms and `lqdm4` WebGL2
  5.5–5.8 → 6.2 ms. The level-1 arm (textures only) is lower than the base on
  both maps, so the added cost is in the lightmap array. Three causes are
  plausible and not separated: (a) the prototype re-uploads a whole 64 KB layer
  for every changed block as well as the block's own `DataTexture` (`lqdm4` has
  animated light styles on most frames, and combat adds dynamic lights), and
  Chrome's timer query may include it; (b) a dependent array fetch with a
  per-fragment layer lookup costs more than a plain sampler; (c) the lost
  whole-batch frustum cull draws more triangles (above), which the GPU pays for.
  The WebGL2 level-2 arm has only 21–36 GPU samples against about 165 for the
  others (why is not checked; the frames being short is a guess), so its GPU
  medians are weaker. The frame times below are unaffected by this: the low-end
  profile is CPU-bound.
- Allocation per frame is the same within the base's own variation (34–68 KB
  between the two base runs on `lq_e1m1`). Not a result.

## Frame times

`lqdm4`, spin, `PERF_FRAMES=240`, GPU off, low-end profile, three rounds, each
round the base then the prototype (level 2). Per-round median, p25 and the best
of three medians:

| Backend | Arm       | Best-of-3 median ms | Mean of per-round p25 ms | Pooled p25 ms |
| ------- | --------- | ------------------- | ------------------------ | ------------- |
| WebGPU  | base      | 6.00                | 5.57                     | 5.60          |
|         | prototype | 3.20                | 2.87                     | 2.90          |
| WebGL2  | base      | 8.10                | 7.77                     | 7.80          |
|         | prototype | 4.20                | 3.30                     | 3.30          |

The gain (2.8 ms WebGPU, 3.9 ms WebGL2 on the best-of-3 median; 2.7 and 4.5 ms
on p25) is far over the plan's 1 ms rule. No base-against-base run was added to
these rounds, by the maintainer's cap on the measuring time. The spread of the
three per-round medians is the noise floor here: base 6.0–6.6 ms (WebGPU) and
8.1–8.8 ms (WebGL2), prototype 3.2–3.4 and 4.2–4.5 ms; the ranges do not
overlap. 6.5's own noise floor (#440's body) was up to 1 ms on `lqdm4`. The
first, abandoned set of runs (one round of base, prototype level 2, level 1 and
a second base, spin and combat on both maps, GPU on) agrees, with the base's two
runs differing by up to 1.5 ms in the median (WebGL2 `lqdm4` spin 9.3 vs 7.8
ms):

| Map, path, backend       | base (2 runs) | textures | + lightmaps |
| ------------------------ | ------------- | -------- | ----------- |
| `lq_e1m1` spin, WebGPU   | 5.2 / 3.8     | 3.7      | 1.7         |
| `lq_e1m1` spin, WebGL2   | 6.6 / 6.1     | 4.2      | 2.6         |
| `lq_e1m1` combat, WebGPU | 5.7 / 6.9     | 4.5      | 2.9         |
| `lq_e1m1` combat, WebGL2 | 7.7 / 8.2     | 5.3      | 3.4         |
| `lqdm4` spin, WebGPU     | 6.6 / 5.7     | 5.9      | 2.9         |
| `lqdm4` spin, WebGL2     | 9.3 / 7.8     | 7.8      | 5.8         |
| `lqdm4` combat, WebGPU   | 8.7 / 7.6     | 8.5      | 5.5         |
| `lqdm4` combat, WebGL2   | 9.8 / 8.9     | 8.5      | 5.4         |

(median frame ms, one run each; read these as direction, not size.) The level-1
arm alone gains little on `lqdm4` (119 objects left, mostly from the 28 lightmap
blocks), so **the lightmap array is needed to reach the target**.

## What the prototype checked and skipped

Pixel comparison of the prototype against the base (screenshots at 960x540,
paused clock): 8 views per map (four yaws, `r_lightmap 1`, `r_fullbright 1`,
`gl_overbright 0`, fog) and a static dynamic light, on `lq_e1m1`, `lqdm4` and
`start`, both backends, both levels. `lq_e1m1` and `lqdm4` match the base to
0.00% of pixels (the largest differences: `r_lightmap` on `lq_e1m1`, 4 of 255;
`r_fullbright` on `lqdm4`, 123, on 0.00% of pixels); `start` differs on at most
0.08% of pixels (max 62), with similar figures at both levels, so it is probably
the base's own run-to-run variation, not the arrays (not checked by comparing
the base with itself). A second pass at another clock (103.3 instead of 100.5),
base against level 2, is in "Texture animation" below (it proves little).

| Feature                                        | Prototype                                                                                           | What 6.6b needs                                                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Texture animation                              | Implemented (layer map rewritten per frame); not shown exercised                                    | See "Texture animation" below; alternate (`+a`) animation is brush-entity only, so not needed for the world      |
| Fog, fullbright, `r_lightmap`, `gl_overbright` | Done, pixel-identical                                                                               | Keep the same blend (`GL_CreateWorldArrayMaterial`)                                                              |
| `.lit` (RGBA lightmaps)                        | Not tried; the array is RGBA either way                                                             | A `.lit` map in the pixel comparison                                                                             |
| Dynamic lights, light styles                   | Whole-layer re-upload, on top of the block's own                                                    | Drop the per-block upload for blocks only the world batches use; measure the combat path's GPU                   |
| Mirrors                                        | Instance handle kept; not drawn in the checks                                                       | A mirror map in the browser check (`gl_rmirror.ts` needs no change: it hides an instance)                        |
| Water and warp batches (6.5)                   | Unchanged, still one per (texture, block): 16 on `lqdm4`                                            | Give the lit water material the lightmap array and merge water by texture, which takes 23 on `lqdm4` to about 10 |
| Underwater warp (`SURF_UNDERWATER`)            | In the groups, same position node; not looked at                                                    | A view of an underwater surface                                                                                  |
| Fence (alpha test)                             | Own groups (the alpha test is a material setting)                                                   | Or discard in the shader, which merges those groups too                                                          |
| Shader warm-up (`gl_warmup.ts`)                | Skipped: the array materials are not warmed                                                         | Warm one array material per variant, or the first frame compiles them                                            |
| `gl_texturemode`, `gl_picmip`, anisotropy      | Arrays use the first frame's filters and are registered with `GL_RegisterTexture`; not changed live | A filter change and a `gl_picmip` reload with arrays                                                             |
| Context loss                                   | Lightmap array marked for re-upload; untested                                                       | A WebGL context-loss run                                                                                         |
| External and replacement textures              | Fall back to the old batch when not RGBA8                                                           | Decide whether an external texture of another size gets its own array (it does, by size) or is resampled         |
| `R_WorldSurfaceGeometry` and `build_bench`     | Extra `texSlot` and `lmPage` attributes                                                             | See "What changes `build_bench`'s hash"                                                                          |

## Texture animation

**Not shown exercised.** The per-frame layer-map update is implemented but no
check showed it changing a world texture. The only check was a second clock: the
same views at a frozen `cl.time` of 103.3 against 100.5, base against level 2.
Every pair is identical, but the two clocks are 2.8 s apart (28 ticks of 0.1 s),
so a 2- or 4-frame cycle shows the same frame at both, and the pass proves
nothing for the usual cycle lengths. Two `lqdm4` views of the base differ
between the clocks, but it is not shown that the animated thing is a world
texture rather than water (warp) or a light style. Nor was the number of
animated non-turbulent world surfaces on the test maps counted, and the clock
was frozen, not advancing. 6.6b needs a count of those surfaces and a screenshot
pair on a map with `+0` textures on the world (buttons, lights) at clocks that
fall on different frames.

## 6.6b design

**Route:** the prototype's, level 2. The two arrays together reach the target;
the texture array alone does not (119 visible objects on `lqdm4`). One
`BatchedMesh` per (texture size, alpha test, underwater, lit) takes the world to
13 (`lq_e1m1`) and about 10 (`lqdm4`, after the water merge).

Files, about 8:

- `gl_rsurf.ts`: the grouping, array build, per-vertex attributes, animation
  update, lightmap array and its upload, disposal, water batches (the bulk).
- `gl_materials.ts`: the array material; `GL_CreateTurbMaterial` and the lit
  water path take the lightmap array.
- `gl_model_upload.ts`: build the arrays at load (or on the first map build)
  instead of copying the pixels again at map build; keep one copy of each
  texture (6.8's memory step) rather than the array and the `DataTexture`.
- `gl_warmup.ts`: warm the array material variants.
- `gl_rmirror.ts`, `gl_sky.ts`: no change expected; check.
- `glquake.ts` (`GL_RegisterTexture`, filter and anisotropy updates over the
  arrays), tests (`R_CollectWorldBatchGroups`) and `tools/bench/build_bench.js`.

**Risks, in order:**

1. **GPU time on `lqdm4`.** The prototype's WebGL2 GPU time rose by about 1 ms
   there (above). Before 6.6b is merged, separate the three causes (skip the
   array layer upload; time the array fetch against a plain sampler; count
   triangles with the cull restored) and, if the fetch is the cost, try a
   per-size lightmap sub-array or a texture-array-only material for the groups
   that do not animate. The phone GPU is not measured at all.
2. **Lost whole-batch frustum culling.** Draw calls (WebGPU, +20%) and triangles
   (+7 to +19%) both rise, probably because a merged batch always passes the
   frustum test. Check the cause first; if it holds, 6.6b should split the big
   batches by map region (or cull by instance) so the cull works again. Step 6.7
   (sub-draws by instance order) is the follow-up and needs its own approval.
3. **Memory.** The prototype keeps the original textures next to the arrays, so
   the pixels exist twice on the CPU (the JS heap after load still fell, 100 →
   89 MB, with 70% fewer geometries). On the GPU the originals are uploaded only
   when something draws them (the renderer's texture count fell, 672 → 129), so
   the arrays replace the world's copies; brush entities and lit water still
   upload their own. 6.6b should decide whether to keep a CPU copy of the pixels
   at all after the arrays are built, which is 6.8's question.
4. **Whole-layer lightmap uploads** (64 KB a changed block against a sub-rect
   copy now). Fine at 28 blocks; on a map with 100+ blocks with animated styles
   it needs `updateRanges` or a sub-rect copy per layer.
5. **A new shader per variant**, so the warm-up and the first-frame compile need
   the same care as 6.5's water material.
6. **Layer-index precision:** the index travels as a float vertex attribute
   (rounded back to an integer in the shader). Fine for the hundreds of layers
   here; keep the cap on layers per array in the code.

**What changes `build_bench`'s hash** (the code's own comment says it hashes
`worldGroup`'s children; the water batches are outside it): the number of
`BatchedMesh` children, their names, the order of the instances and vertices in
each batch, and any extra vertex attributes. The first three change in 6.6b by
design, which the maintainer approved in advance. The grouping and instance
order come from `Map` insertion order, which follows the surface order, so the
new hash is deterministic. The prototype was not run against `build_bench`.

## Data

Raw files are in the shared notes folder
`side-session-notes/local_2ed2d86c-a5aa-4777-bc9d-510bae2d5d11/`: `p66a-perf-b/`
(`r1_a{0,0b,1,2}.json`, the deterministic pass), `p66a-timing/` (the three
timing rounds), `p66a_shots.mjs` and `p66a-shot-diff*.txt` (the pixel
comparison), `p66a_agg.mjs` (the table maker). Reproduce with
`PERF_WORLD_BATCH=2 deno task perf` on branch
`agent/p6-6a-world-batch-proto-e254aa` (commit `b9752ed`); leave it unset for
the base.

## 6.6b result (implemented)

Branch `agent/p6-6b-world-batches`, on `dev` after #444. The world is drawn from
texture arrays (`src/render/gl_world_arrays.ts`, `GL_CreateWorldArrayMaterial`)
in merged batches, one per (array, lit, underwater, fence, map region)
(`R_MergeWorldBatchGroups`). Surfaces whose texture has no RGBA8 pixels, or
whose animation mixes sizes, keep the old per-(texture, lightmap) batch.

How each regression of the prototype was handled:

1. **WebGL2 GPU time.** Gone: `lqdm4` fell from 5.33 to 4.54 ms. The causes
   removed were the per-fragment uniform-array lookup for the layer (now a
   vertex-stage `varying`, flat in both GLSL and WGSL), a map-wide batch that
   never culled, and whole-layer lightmap uploads. Not separated one by one.
2. **WebGPU draws and triangles.** Restored by splitting each merged batch into
   map regions (a grid over the surfaces' centres, edge = the larger of 512 and
   a sixth of the map's longest side), so Three.js's whole-batch frustum test
   drops the ones off screen. An underwater batch is not split (it skips the
   test, as before).
3. **Pixels held twice.** Dropped: the array's buffer is the one copy, and each
   source texture's `image.data` is a view of its layer (brush entities,
   mirrors, `GL_UpdateTextureFiltering` and context restore still read them).
   The lightmap blocks are views over the lightmap arrays' buffer.
4. **Lightmap updates.** WebGL2 uploads only the changed rows of a layer
   (`texSubImage3D` with the region's skip rows). WebGPU still uploads the
   changed layer, 64 KB, as on `dev`: three.js has no sub-layer region for an
   array texture there. A block texture is uploaded only if something else
   samples it (a brush entity, lit water, a fallback batch). Since step 7.17 the
   lightstyles are combined in the shader, and only the dynamic lights' plane
   changes after the map loads.

Deterministic pass (`low-end`, `spin`, GPU pass on, 20 samples), base then 6.6b:

| Map, backend      | PVS-visible batches | Draw calls  | Triangles     | GPU median ms | Textures  |
| ----------------- | ------------------- | ----------- | ------------- | ------------- | --------- |
| `lq_e1m1`, WebGPU | 171 → 75            | 1347 → 1279 | 3849 → 3726   | 0.63 → 0.55   | 672 → 270 |
| `lq_e1m1`, WebGL2 | 171 → 75            | 146 → 76    | 3849 → 3726   | 3.51 → 2.30   | 672 → 270 |
| `lqdm4`, WebGPU   | 221 → 138           | 4798 → 4676 | 26295 → 26053 | 1.09 → 1.04   | 583 → 374 |
| `lqdm4`, WebGL2   | 221 → 138           | 218 → 146   | 26295 → 26053 | 5.33 → 4.54   | 583 → 374 |

"Visible" is the PVS (`mesh.visible`), not the frustum: the prototype's 13 and
23 had no regions and so no culling. After the frustum test, an offline census
over 96 fixed views (24 spots, 4 yaws) draws 88.6 → 25.2 batches a view on
`lq_e1m1` and 96.7 → 40.4 on `lqdm4`, with fewer instances (1507 → 1433 and 2848
→ 2469) and triangles (2763 → 2625 and 5647 → 4928) than base. The plan's "fewer
than 40" holds after culling, not for the PVS count. World batches in the scene:
1011 → 236 (`lq_e1m1`) and 223 → 123 (`lqdm4`); the browser counts 241 and 139
`BatchedMesh`es with the water batches.

Frame times (`lqdm4`, `spin`, 240 frames, no GPU pass, three interleaved rounds,
median ms base / 6.6b): WebGPU 8.5 / 5.7, 7.0 / 5.2, 6.5 / 3.9; WebGL2 8.1 /
7.5, 7.9 / 6.2, 7.7 / 5.3. The deterministic run's `lqdm4` WebGPU frame median
read 5.6 base and 6.4 new, the opposite sign; the rounds above are the better
measure, and this machine's noise between runs is about 1 ms (6.6a's base and
base2 differed by 0.8 ms of GPU time).

Fidelity, base against branch, 960x540 screenshots at a frozen clock (`cl.time`
and `host_timing.realtime` fixed, so water warp and animation hold still), on
`lq_e1m1`, `lqdm4` and `start`, 18 views each on WebGL2 and WebGPU (WebGPU
`start` has no `gl_picmip` views): yaws, `r_lightmap`, `r_fullbright`,
`gl_overbright 0`, fog, a dynamic light, `gl_texturemode` nearest and linear, an
animated texture at three clock values, underwater, and `gl_picmip 2` both live
and after a `map` reload.

- **WebGL2:** byte-identical on every view of `lqdm4` and `start`, and of
  `lq_e1m1` except the `r_lightmap` view, where one pixel differs by 4 levels.
  `gl_picmip` is identical live and after reload on all three maps.
- **WebGPU, `lq_e1m1`:** about 0.2% of the pixels differ by 1 or 2 levels in the
  yaw-60 views (the animation, texture-mode, fullbright, dynamic-light and
  context-loss views share it; `r_lightmap` 0.007% with one pixel at 4,
  `gl_overbright 0` 0.001%). Under `nearest`, 21 pixels differ by up to 84 at
  texel edges: a sample landing on the other side of a texel boundary, which is
  not traced further. `gl_picmip` differs in 0.046% of pixels by 1 level live
  and not at all after reload. Rounding in the array sample path is the likely
  cause; nothing visible.
- **WebGPU, `start`:** up to 0.12% of pixels differ, by up to 58 levels around
  the dynamic light, 32 in `r_lightmap`, and 25 or fewer elsewhere, in small
  boxes. This map differs from itself by about as much between two runs of the
  base (light and particle timing the freeze doesn't cover), so it was not
  chased.
- **WebGPU, `lqdm4`:** identical on every view, `gl_picmip` included.
- **Animation:** `lq_e1m1` has 10 animation slots on 182 surfaces (`lq_e3m1`: 11
  slots, 24 surfaces; `lq_e1m3` and `lq_e2m2`: 1 each; `lqdm4`, `lq_e1m2`,
  `lqdm1` none). Its yaw-60 view at clock 100.5, 100.9 and 101.3 differs between
  100.5 and 100.9 on both backends and returns to the first at 101.3 (the frames
  cycle), so the slots move; each of the three matches base to the same 0.2% on
  WebGPU and exactly on WebGL2.
- **Context loss:** this harness cannot show recovery: base and branch both end
  in the same dead state after `WEBGL_lose_context` restore.
  `R_LightmapsContextRestored` is covered by a unit test only (re-sent whole,
  `needsUpdate`, first-upload rule re-armed).
- **Not checked pixel for pixel:** mirrors (no mirror was in the views; the path
  is the shared `R_RegisterWorldInstance`, which records the mirror's batch and
  instance id for merged and fallback batches alike, and `gl_rmirror_test.js`
  passes), a separate `.lit` file, and the `gl_warmup` first-frame hitch.

`build_bench` hashes changed by design (the batches, their names and the
attributes): `start` `cb73a64` → `7a87e26f`, `lq_e1m1` `fb0f7a3a` → `65232658`,
`lq_e1m3` `e53be892` → `afcb7e74`, `lq_e0m1` `7ebb6971` → `920a7cd9`, `lq_e2m3`
`fa81d41c` → `897affaf`. The `server_bench`, `model_bench` and `net_bench`
checksums are unchanged. Data: `p66b-perf/`, `p66b_shots.mjs`, `p66b_diff.mjs`,
`p66b_cull_census.mjs` in the shared notes folder.

## 6.7 result (implemented)

Step 6.7 of `docs/archive/architecture-phases-2026-12.md`: fewer sub-draws on
WebGPU. It is a snapshot on `dev` `4c4fd1a` (6.6b merged).

**Cause.** Three.js 0.187's `BatchedMesh` turns every visible instance into a
draw: a slot of `multiDrawArrays` on WebGL2 (one call), and on WebGPU, which has
no multi-draw, a `draw` call (the `merged` draw format joins only consecutive
instances of the same geometry range, which no world instance repeats). After
6.6b every PVS-visible surface was still its own instance, so WebGPU made 1277
draws on `lq_e1m1` and 4623 on `lqdm4`.

**Route.** A per-frame index list was not needed. A batch holds its surfaces one
after another in its vertex buffer (non-indexed; `addGeometry` gives each the
next range), so surfaces that are neighbours in instance order are neighbours in
memory, and one draw covers a run of them.

- `R_MergeBatchDraws` (`gl_world_batch.ts`) replaces the batch's
  `_updateDrawParameters` with Three.js's loop plus one change: a visible
  instance whose range starts where the previous visible instance's ends grows
  that draw. It writes the same buffers Three.js does, in both formats, and the
  draw's slot holds its first instance's id. That is valid because every world
  instance has the identity matrix and no per-instance colour. A batch that
  sorts, culls per instance or draws as wireframe still takes Three.js's own, so
  a translucent water batch keeps #440's back-to-front order. The PVS pass sets
  visibility as before.
- Each world batch's surfaces, and each water batch's, are in leaf order
  (`WorldSurfaceData.order`: first leaf, then surface index) instead of
  texture-then-surface order, so the surfaces of a leaf, which the PVS shows
  together, sit together. Over 96 fixed views (24 spots, 4 yaws) the merged
  world batches' visible instances (1433 on `lq_e1m1`, 2469 on `lqdm4`) fall to
  60 and 87 runs, against 91 and 109 in the old order (74 and 101 ordered by
  surface index).
- The code is in a new file, `gl_world_batch.ts`, rather than
  `gl_model_upload.ts`, which this needed no change to.

**Deterministic (low-end, `spin`, one run per arm, 20 GPU samples).** Objects
(105 and 218 visible) and triangles (2874 and 26238) are identical in both arms.
Draws, from the run's log line (what the harness reports per map), and the GPU
pass median in ms:

| backend, map     | draws base → 6.7 | GPU ms base → 6.7 |
| ---------------- | ---------------- | ----------------- |
| WebGPU `lq_e1m1` | 1277 → 126       | 0.58 → 0.48       |
| WebGPU `lqdm4`   | 4623 → 222       | 1.03 → 0.54       |
| WebGL2 `lq_e1m1` | 76 → 76          | 2.35 → 1.00       |
| WebGL2 `lqdm4`   | 144 → 144        | 4.64 → 1.35       |

The plan's target was about 171–400 on `lq_e1m1`: it is 126. The draws left are
the entities, the sky and the world runs; the plan's WebGL2 counts do not move
because the multi-draw was already one call a batch. The harness's census counts
differ a little from the log line (1326 → 111 and 4798 → 239 on WebGPU; it
samples other frames). A first run before the water batches took the merge read
126 and 640 (`lqdm4`), so the water was about two thirds of what was left on
`lqdm4`.

**Frame times (`lqdm4`, `spin`, 240 frames, no GPU pass, three interleaved
rounds, median ms base / 6.7).** WebGPU 4.2 / 3.3, 4.4 / 3.3, 4.0 / 3.3; WebGL2
5.6 / 3.7, 5.7 / 3.7, 5.5 / 3.8. The WebGPU gain is about 1 ms and the WebGL2
gain about 1.9 ms, each larger than the machine's noise (about 1 ms between
runs) and beating it in every round. WebGL2 gains too because its multi-draw
call had one slot per visible instance. Round 1's base ran while a screenshot
diff used the machine; its numbers sit with the other two.

**Fidelity** (base against branch, 960x540 screenshots, three maps, both
backends, 19 views: yaws, `r_lightmap`, fog, a dynamic light, an animated
texture at two clocks, `nearest` filtering, underwater, and the lava, slime or
water surface seen from above at four yaws, opaque and with every liquid alpha
cvar at 0.5, which is the sorted path). The clock was frozen for each shot, and
the player moved between views without pausing the server (the 6.6b script's
pause left every view after the first stuck, so it was changed).

- 102 of the 114 shots are byte-identical. The other 12 differ in a handful of
  pixels: by 1 level in 10 of them (at most 0.001% of the pixels), and in the
  two `lqdm4` WebGPU views (`above90`, `aboveT90`) one pixel at (809, 99)
  differs by 17. Not traced further (a texel edge or a depth tie in the new
  order).
- Translucent water's back-to-front order is Three.js's own sorted path and
  matches base in the `aboveT` views.
- Not checked: mirrors (the batch and instance a mirror records are unchanged;
  `gl_rmirror_test.js` passes), and the picmip and context-loss views of 6.6b.

**Checksums.** `build_bench` changed by design (the surface order in each
batch): `start` `7a87e26f` → `cf50e9c9`, `lq_e1m1` `65232658` → `14d95082`,
`lq_e1m3` `afcb7e74` → `4b0ee2fc`, `lq_e0m1` `920a7cd9` → `63c423b3`, `lq_e2m3`
`897affaf` → `9f0413d7`. The `server_bench`, `model_bench` and `net_bench`
checksums are unchanged. Data: `p67-perf/`, `p67-shots2/`, `p67_census.mjs`,
`p67_shots2.mjs` in the shared notes folder.
