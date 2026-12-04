- `architecture-plan.md`, "Found since, not yet steps": remove "the frame-time
  cost of the extra batches on big maps is not measured (#489)" and
  "`msurface_t.cached_light` (`mod_types.ts`) is now unused" (keep that larger
  lightmap blocks were not taken, #497). Add: the 256-layer split's cost was
  measured on `ad_tears` (297 blocks, 724 world batches against 686 with one
  array): within noise on the high-end profile; at the worst viewpoint found,
  about 0.8 ms of 14 on the low-end profile on WebGPU and inconclusive on WebGL2.
  No change made. `msurface_t.cached_light` is removed.
