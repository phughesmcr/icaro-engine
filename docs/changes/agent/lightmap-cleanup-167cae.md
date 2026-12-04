- `architecture-plan.md`, the Phase 7 status: remove "In flight: the
  split-lightmap batch cost and the unused `msurface_t.cached_light`" (keep the
  Phase 8 sentence after it). Add: the 256-layer split's cost was measured on
  `ad_tears` (297 blocks, 724 world batches against 686 with one array): within
  noise on the high-end profile; at the worst viewpoint found, about 0.8 ms of
  14 on the low-end profile on WebGPU and inconclusive on WebGL2. No change
  made. `msurface_t.cached_light` is removed.
