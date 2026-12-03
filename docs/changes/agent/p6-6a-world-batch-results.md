- `architecture-plan.md`, Phase 6 status: 6.6a (the world batch prototype) is
  done and recommends go. One `BatchedMesh` per (texture size, alpha test,
  underwater, lit) with texture arrays and a lightmap array takes the visible
  world objects from 171 to 13 (`lq_e1m1`) and 221 to 23 (`lqdm4`) and the
  low-end frame on `lqdm4` from 6.0 to 3.2 ms (WebGPU) and 8.1 to 4.2 ms
  (WebGL2), against the 1 ms rule. WebGPU draw calls rise 20–30% (6.7's problem)
  and the GPU time on `lqdm4` WebGL2 rose about 1 ms in the run, which 6.6b must
  explain first. Results, the skipped features and the 6.6b design are in
  `perf-world-batches-2026-12.md`.
