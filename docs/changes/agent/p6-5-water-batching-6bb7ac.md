- `architecture-plan.md`, Phase 6: step 6.5 (water and warp surfaces batched) is
  done for the world. `R_BuildWaterBatches` groups the world's turbulent
  surfaces by texture (and, for lit water, lightmap page) into one `BatchedMesh`
  each, in a `quake_water` group beside `quake_world` so the `build_bench` hash
  is unchanged. PVS visibility drives them like the other world batches, and
  `R_UpdateWaterBatches` picks each batch's material from the liquid alpha cvars
  once a frame; a translucent batch sorts its instances back to front. Brush-
  entity water still uses one `Mesh` per surface through `EmitWaterPolysQuake`.
  On `lqdm4` at low-end the frame time falls 1.1–1.5 ms on the best of ten runs
  (1.2–1.9 ms at the lower quartile) on both backends, and its meshes fall from
  171 to 75; `lq_e1m1`, which has few liquid surfaces, is within the noise. The
  warp had already moved to the GPU before this step, so the per-frame geometry
  rebuild the plan describes no longer existed. Left for 6.6 and 6.7: sky is
  still unbatched, and on WebGPU each visible water instance is still its own
  sub-draw (`lqdm4` draw calls rose from 4445 to 4779 there; they fell from 309
  to 218 on WebGL2).
