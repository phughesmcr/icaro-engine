- `architecture-plan.md`, Phase 6 status (step 6.8): alias model vertices are
  typed arrays instead of object graphs, and the agent nav graph is built when
  first used instead of at the level event. `lq_e1m1` JS heap after GC falls
  from 92.2 to 72.5 MB (the under-70 MB estimate is not met) and load at 4× from
  a 4056 ms median to 2730 ms (the under-3 s estimate is met). The world model's
  per-surface structures (about 24 MB) are in files step 6.7 owns and are left
  for after it. `icaro:*` load-phase marks are in the code and in `perf.js`'s
  `load.phases`. Findings: `perf-memory-load-2026-12.md`.
- `perf-baseline-2026-12.md`, "Main thread, allocation, GC, memory, load": the
  statements "no heap snapshot was taken" and "there is no phase breakdown" are
  answered by `perf-memory-load-2026-12.md`.
- `architecture-plan.md`, the "Model render (#420)" note: `aliashdr_t.posedata`
  is now `Uint8Array[]` (4 bytes per vertex: x, y, z, lightnormalindex), and
  `poseverts` is a pose count or the same arrays while the model loads.
