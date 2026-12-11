# Memory and load, 2026-12-03 (step 6.8)

Step 6.8 of `docs/archive/architecture-phases-2026-12.md`: what holds the
`lq_e1m1` JS heap, where the 4× load time goes, and the largest fix the data
supports. Measured on `dev` `4c4fd1a` (with #446) against this branch, on the
machine and harness of `docs/archive/perf/perf-baseline-2026-12.md` (Playwright
Chromium, WebGPU `apple metal-3`, Vite dev server, LibreQuake, 4× CPU throttle).
A snapshot: check claims against the code before relying on them.

## Summary

- **JS heap after GC on `lq_e1m1`: 92.2 → 72.5 MB** (WebGPU, three runs each,
  spread 0.1 MB). The plan's "under 70 MB" estimate is **not met**; the branch
  is at the low 70s. The baseline's 99.7 MB reading was taken by a different
  probe (`p6-probe.mjs`); the 92.2 MB here is the same harness's reading of base
  today.
- **Load at 4× (navigation to signed on and 30 frames drawn): median 4056 → 2730
  ms** (three interleaved runs per arm: 4056, 4028, 4185 against 2667, 2730,
  2927). The "under 3 s" estimate is met.
- Two fixes did it, both outside the files reserved for step 6.7:
  1. **Alias model vertices as typed arrays** (about 20 MB of heap): the MDL
     loader and the display-list builder kept every pose vertex as an object
     (`{v: [x, y, z], lightnormalindex}`). They are now one `Uint8Array` of 4
     bytes per vertex per pose (x, y, z, lightnormalindex), and the decoder's
     triangle and texture-coordinate lists are dropped once the display list
     exists.
  2. **The agent nav graph is built when first used**, not at the level event. A
     `?map=` load built it (about 1.3 s of main thread at 4×) although nothing
     had asked for it, and it contended with the pipeline warm-up. It is still
     built before the first `goto`, `nav` or map query.
- **Load-phase marks** (`icaro:*` User Timing entries) are now in the code and
  in the harness JSON (`load.phases`), so a later run can read the phases
  without a profiler.

## Method

- **Heap snapshot:** CDP `HeapProfiler.takeHeapSnapshot` after
  `HeapProfiler.collectGarbage` on `lq_e1m1`, WebGPU, low-end profile; sizes are
  grouped by walking from the roots breadth-first and charging each node to the
  first owner that reaches it (not a dominator tree: shared data is charged to
  whichever owner is found first, so owner sizes are rounded and approximate).
  `JSHeapUsedSize` (the figure in the targets) counts the V8 heap only. It
  excludes `ArrayBuffer` backing stores and external strings, which a snapshot
  shows as `native`.
- **Load:** the harness's own load (`tools/browser/perf.js`: navigate, signed
  on, 30 frames), 4× throttle, dev server, one process per run. Arms were
  interleaved (base, branch, base, ...), three runs each, medians. Base is a
  detached checkout of `origin/dev` served by its own Vite.
- **Phases:** `performance.measure` entries named `icaro:<phase>`, listed below.
  Start times are from navigation start.

## Where the memory is (base, WebGPU, after GC)

The snapshot totalled 221 MB: 130 MB native, 91 MB V8 heap. Native memory is not
in the 92 MB figure.

| Owner                                                            | MB (approx.) | Kind    |
| ---------------------------------------------------------------- | ------------ | ------- |
| Pak chunks (shared Range blobs behind the lazy paks)             | 49           | native  |
| Script sources (dev build, unminified; external strings)         | 29           | native  |
| Texture CPU copies (`DataTexture` images, lightmaps, skins)      | 19           | native  |
| Alias models (`model_precache` → `aliashdr_t`)                   | 29           | JS heap |
| World model (surfaces, edges, clipnodes, vertexes, nodes, leafs) | 24-40\*      | JS heap |
| three.js scene, render objects and node graph                    | 14-16        | JS heap |
| Sounds, entities, console, everything else                       | the rest     | JS heap |

\* The world model's subtree is 40 MB in the snapshot, of which about 24 MB is
its own structures (many small typed arrays and per-surface polygon data); the
rest is lightmaps and textures counted above.

What this says:

- **Alias models were the largest single JS-heap item that nothing needed to
  keep as objects.** `lq_e1m1` has about 190 models, and the heap held 474k
  `Object` and 361k `Array` instances. The typed-array change removed about 20
  MB.
- **The pak chunks are native, retained on purpose.** A lazily opened pak keeps
  its coalesced Range chunks because `packfile_t.data` views them; freeing them
  needs a design for re-fetching on demand (a synchronous `COM_FindFile` caller
  cannot wait). Not attempted.
- **The plan's example, "drop CPU copies of uploaded textures and lightmaps",
  would free native memory, not JS heap** (about 19 MB), so it does not move the
  `JSHeapUsedSize` target. It is a candidate for a phone's memory limit, which
  this harness does not measure.
- Script sources are an artefact of the unbundled dev server. The production
  bundle's figure was not measured.

### After the fix

| Arm    | JS heap after GC, MB (3 runs) | Load median, ms (runs)  |
| ------ | ----------------------------- | ----------------------- |
| Base   | 92.2, 92.3, 92.4              | 4056 (4056, 4028, 4185) |
| Branch | 72.4, 72.5, 72.5              | 2730 (2667, 2730, 2927) |

The WebGL2 heap was not re-measured (the baseline had it within 2 MB of WebGPU);
the smoke test passes on both backends.

## Load phases at 4× (branch, WebGPU, medians of three)

| Mark / measure | Start, ms | Duration, ms | What                                            |
| -------------- | --------- | ------------ | ----------------------------------------------- |
| `paks`         | 374       | 142          | mounting the lazy paks (`UD_MountPaks`)         |
| `host-init`    | 518       | 265          | `Host_Init`                                     |
| `sv-spawn`     | 1006      | 395          | `SV_SpawnServer` as a whole                     |
| `sv-progs`     | 1006      | 15           | progs.dat                                       |
| `sv-bsp`       | 1024      | 132          | world BSP load (`Mod_ForName`)                  |
| `sv-entities`  | 1006      | 377          | entity parse and spawn (includes the BSP)       |
| `map-models`   | 1472      | 1            | `CL_ParseServerInfo` model precache             |
| `map-sounds`   | 1473      | 30           | sound precache                                  |
| `map-newmap`   | 1501      | 221          | `R_NewMap` (world batches, textures, lightmaps) |
| `map-warmup`   | 1727      | 868          | pipeline warm-up (`compileAsync`, 27 pipelines) |

Marks also exist at `engine-start`, `paks-start`, `host-init-start`,
`sv-spawn-start`, `sv-bsp-start`, `map-models-start`, `map-sounds-start`,
`map-newmap-start`, `map-warmup-start`; code that reads them is
`tools/browser/perf.js`. The warm-up can finish twice (at the 1.5 s cap and on
completion); the last entry is the one reported.

- **The warm-up is now the largest phase (0.87 s)** and runs as the plaque's
  wait. It is three.js building node materials and compiling pipelines on the
  main thread; the engine does not control that cost. With the nav graph build
  running at the same time it took longer (the plaque wait was capped at 1.5 s);
  the base's own phase times were not recorded. Deferring it (draw the first
  frames while it compiles) would show first-frame stalls instead; not tried.
- **The base's extra 1.3 s was the eager nav graph build**, which ran from the
  level event on the main thread.

## What is left

As of step 6.8; the follow-up below updates it.

- **World model structures (about 24 MB).** Per-surface `glpoly` vertices,
  `instanceVisInfo` and the lightmap hooks live in `gl_rsurf.ts`,
  `gl_model_upload.ts` and `gl_world_arrays.ts`, which step 6.7 owns. Packing
  them as typed arrays is the next largest JS-heap fix; **waiting for 6.7**.
- **three.js scene (14–16 MB):** one render object per batch and node graphs per
  material; shrinks with fewer materials, not with engine code.
- **Pak chunk blobs (49 MB native):** see above.
- **Texture CPU copies (19 MB native):** `DataTexture` images kept after upload.
  Dropping them breaks `gl_picmip` reuploads and context-loss restores unless
  those re-read the source; needs `gl_model_upload.ts`.
- **Warm-up (0.87 s):** intrinsic to three.js at this pipeline count.

## Follow-up: small vectors (step 6.8b, after 6.7)

Measured on `dev` `3642d8c` (with #451). A second snapshot showed about 145,000
`ArrayBuffer` objects, nearly all behind a small `Float32Array` with a buffer of
its own. About 75,000 belonged to the client's 5,000 entities and their
baselines, not to the world model. `entity_t`, `entity_state_t` and the world's
`mtexinfo_t` now give each struct (or lump) one buffer and make the vectors
views of it.

| `lq_e1m1`, 4×, one `deno task perf` run each (spin) | Base | Branch |
| --------------------------------------------------- | ---- | ------ |
| WebGPU JS heap after GC, MB                         | 72.5 | 66.5   |
| WebGL2 JS heap after GC, MB                         | 72.6 | 66.8   |
| WebGPU draws a frame                                | 126  | 126    |
| WebGL2 draws a frame                                | 76   | 76     |
| WebGPU load, ms                                     | 2675 | 2576   |
| WebGL2 load, ms                                     | 2387 | 2324   |

The "under 70 MB" estimate is met. The load figures are single runs: the
difference is within the earlier run-to-run spread, so no load change is
claimed. Bench checksums are unchanged. The backing stores are now native memory
outside this figure; native memory was not measured.

Still there, if the heap needs to shrink further:

- The world model's typed-array views: the `surfaces` subtree is about 11 MB,
  and each struct holds one array object per field. Removing them means changing
  the structs' shape or access, which touches renderer and collision hot paths.
- `glpoly` vertices (one buffer per surface; pooling them is worth about 1 MB by
  estimate) and the `{start, count}` and per-instance objects of the world
  batches (a few MB).
- Texture CPU copies: native, so they do not move this figure; dropping them
  needs a way to re-read them for context loss and `gl_picmip`.

## Limits

- One machine, one browser, dev server, localhost, LibreQuake only. The
  production bundle, a phone's memory limit and GPU memory were not measured.
- Heap numbers are `JSHeapUsedSize` after a forced GC; the unforced peak (the
  figure a memory limit sees) was not re-measured.
- Owner sizes in the table above are approximate (breadth-first attribution).
  Per-extension pak sizes were not published: a shared chunk is counted once per
  file that views it.
- Pixels were compared base against branch on both backends, including after a
  `gl_picmip` change and a map change, with a deterministic lockstep probe:
  non-firing frames are byte-identical. Free-running frames differ between two
  runs of the same build (animated sky, random weapon and particle effects), so
  they cannot be compared byte for byte.
- `model_bench`'s checksum (`43ebaf0c`) and the other bench checksums are
  unchanged.
