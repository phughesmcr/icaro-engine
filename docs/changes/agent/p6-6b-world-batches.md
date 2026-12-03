- `architecture-plan.md`, Phase 6 status (step 6.6b): the world draws from
  texture arrays in merged batches, one per (texture array, lit, underwater,
  fence, map region). PVS-visible world batches fall from 171 to 75 on `lq_e1m1`
  and from 221 to 138 on `lqdm4`, WebGPU draws and triangles are at or below
  base (1347 → 1279 and 4798 → 4676 draws), WebGL2 GPU time on `lqdm4` falls
  from 5.3 to 4.5 ms, and the pixels hold once. The `build_bench` hashes changed
  by design. Results and the fidelity check are in
  `perf-world-batches-2026-12.md`.
