- `architecture-plan.md`, Phase 6 status (step 6.8, follow-up): the vectors of
  `entity_t`, `entity_state_t` and `mtexinfo_t` are views of one `ArrayBuffer`
  per struct or lump. `lq_e1m1` JS heap after GC falls from 72.5 to 66.5 MB
  (WebGPU; 72.6 to 66.8 on WebGL2), so the under-70 MB estimate is met. Draws
  and bench checksums are unchanged. Results are in
  `perf-memory-load-2026-12.md`.
