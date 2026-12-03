- `architecture-plan.md`, Phase 6 status (step 6.7): each world and water batch
  draws a run of neighbouring visible surfaces as one call (`R_MergeBatchDraws`,
  `gl_world_batch.ts`), and the batches' surfaces are in leaf order so the PVS
  shows runs. WebGPU draws a frame fall from 1277 to 126 on `lq_e1m1` and from
  4623 to 222 on `lqdm4` (low-end, spin), with the same objects and triangles;
  WebGL2 draw counts (76 and 144) are unchanged, its frame falls by about 1.9 ms
  and WebGPU's by about 1 ms on `lqdm4`. The `build_bench` hashes changed by
  design (the surface order). Results are in `perf-world-batches-2026-12.md`.
