# World batch prototype (step 6.6a), 2026-12-02

Built; status and open work: [perf](../wiki/perf.md). Full text with history: `git show fe7b366:docs/perf/perf-world-batches-2026-12.md`.

A prototype of fewer, larger world batches and what it measured, to decide step
6.6b of `docs/archive/architecture-phases-2026-12.md` ("Phase 6, decided
2026-12-02"). It is a snapshot on `dev` `9530f25` (6.4 and 6.5 merged).

## Recommendation: go

Build 6.6b with the prototype's route (texture arrays plus a lightmap array,
per-vertex indices).

- **Not free:** WebGPU draw calls rise 20–30%; the GPU time on `lqdm4` WebGL2
  rose in this run; the textures and lightmaps are in memory twice.

## Deterministic results

Deterministic numbers (spin, one run):
triangles drawn rise 19% on `lq_e1m1` (3847 → 4581) and
7% on `lqdm4` (26528 → 28373). The likely cause, not checked: a merged batch
spans the whole map, so three.js's whole-batch bounding-sphere test no longer
culls it, and every PVS instance is drawn.

## 6.6b result (implemented)

The world is drawn from texture arrays
(`src/render/gl_world_arrays.ts`, `GL_CreateWorldArrayMaterial`) in
merged batches, one per (array, lit, underwater, fence, map region)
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

- `R_MergeBatchDraws` (`gl_world_batch.ts`, through `three_batched_mesh.ts`)
  replaces the batch's `_updateDrawParameters` with Three.js's loop plus one
  change: a visible instance whose range starts where the previous visible
  instance's ends grows that draw. It writes the same buffers Three.js does, in
  both formats, and the draw's slot holds its first instance's id. That is valid
  because every world instance has the identity matrix and no per-instance
  colour. A batch that sorts, culls per instance or draws as wireframe still
  takes Three.js's own, so a translucent water batch keeps #440's back-to-front
  order. The PVS pass sets visibility as before.
- Each world batch's surfaces, and each water batch's, are in leaf order
  (`WorldSurfaceData.order`: first leaf, then surface index) instead of
  texture-then-surface order, so the surfaces of a leaf, which the PVS shows
  together, sit together. Over 96 fixed views (24 spots, 4 yaws) the merged
  world batches' visible instances (1433 on `lq_e1m1`, 2469 on `lqdm4`) fall to
  60 and 87 runs, against 91 and 109 in the old order (74 and 101 ordered by
  surface index).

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

The draws left are
the entities, the sky and the world runs; the plan's WebGL2 counts do not move
because the multi-draw was already one call a batch.

**Frame times (`lqdm4`, `spin`, 240 frames, no GPU pass, three interleaved
rounds, median ms base / 6.7).** WebGPU 4.2 / 3.3, 4.4 / 3.3, 4.0 / 3.3; WebGL2
5.6 / 3.7, 5.7 / 3.7, 5.5 / 3.8. The WebGPU gain is about 1 ms and the WebGL2
gain about 1.9 ms, each larger than the machine's noise (about 1 ms between
runs) and beating it in every round. WebGL2 gains too because its multi-draw
call had one slot per visible instance. Round 1's base ran while a screenshot
diff used the machine; its numbers sit with the other two.
