- `architecture-plan.md`, Phase 7, step 7.17: the world shader combines each
  surface's lightstyles from per-style planes of the lightmap arrays, as
  Ironwail's world shader does, so animated and interpolated lightstyles,
  `gl_overbright` and `r_fullbright` rebuild and upload no lightmaps. Dynamic
  lights are still built on the CPU, into a plane of their own. On
  `deno task perf`'s low-end spin of `lq_e1m7`, script time falls from about 18
  to 4 to 5 ms a frame on WebGPU and from 14 to 4.5 ms on WebGL2; on `ad_tears`,
  a flickering view costs the same script time as a still one (it cost 15 to 22
  ms more). The price is memory: a lit map with three or more styles on a
  surface holds four planes where it held one (`ad_tears`, 297 blocks: about 74
  MiB of lightmaps, up from 19). Larger lightmap blocks were measured and not
  taken: 256² blocks give `ad_tears` 72 blocks in one array and 688 batches
  (from 297, two and 726) with no measurable change in script time.
- `architecture-plan.md`, step 7.3, the "Left" sentence: done by 7.17. With
  `r_dynamic 0` the world takes each style's average, as entities do and as in
  Ironwail.
