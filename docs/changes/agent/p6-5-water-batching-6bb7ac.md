- `architecture-plan.md`, Phase 6: step 6.5 (water and warp surfaces batched) is
  done for the world. `R_BuildWaterBatches` groups the world's turbulent
  surfaces by texture (and, for lit water, lightmap page) into one `BatchedMesh`
  each, in a `quake_water` group beside `quake_world` so the `build_bench` hash
  is unchanged. PVS visibility drives them like the other world batches, and
  `R_UpdateWaterBatches` picks each batch's material from the liquid alpha cvars
  once a frame. Brush-entity water still uses one `Mesh` per surface through
  `EmitWaterPolysQuake`. On `lqdm4` at low-end the frame median falls about
  1.2–2 ms (WebGPU 7.6 to 5.7 ms, WebGL2 9.7 to 8.5 on the spin path), and its
  meshes fall from 171 to 75. World water no longer allocates geometry per
  surface. The warp had already moved to the GPU before this step. Deliberate
  deviation: the batches are FrontSide with the world's winding, so a paired
  water face is blended once, as GLQuake's facing test does, where the old
  per-surface `DoubleSide` meshes blended it twice at alpha below 1. Left for
  6.6 and 6.7: sky is still unbatched, and on WebGPU each visible water instance
  is still its own sub-draw.
