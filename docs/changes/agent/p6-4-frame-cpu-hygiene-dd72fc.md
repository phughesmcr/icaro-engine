- `docs/architecture-plan.md`, Phase 6 step 6.4: done. The `cl_frame`
  import-cycle reason no longer holds (`deno task layers` reports no cycles), so
  the `refdef`, `visedicts`, `dlights`, `lightstyles` and `fog` fields and the
  `cl_world` arrays (`entities`, `static_entities`, `temp_entities`) are plain
  fields. The clock getters (`time`, `oldtime`, `realtime`, `frametime`) stay
  accessors, because `cl.time` has several writers (`cl_main`, `cl_demo`,
  `CL_LerpPoint` rewrites it mid-frame), so a copy would go stale. Each double
  read allocates a heap number, so the renderer reads the clock once per frame
  or call: `gl_rsurf` keeps it in a `Float64Array` (`R_ReadFrameClock`) that
  `R_TextureAnimationFrame`, `R_UpdateAnimatedMaterialFrame` and the warp time
  read, and `gl_rmain` and `gl_rlight` hoist `cl.time` out of their per-dlight
  loops. The public `R_TextureAnimation` and `R_UpdateAnimatedMaterial` still
  read the live clock. World, water, sky and brush-entity child meshes set
  `matrixAutoUpdate = false`, which skips `updateMatrix` for about 1000 objects
  (`lq_e1m1`) a frame; brush entity groups, the camera, alias models, sprites,
  particles and the viewmodel are still posed every frame.
  `matrixWorldAutoUpdate` is left on, because WebXR scales the scene.
- `docs/perf-baseline-2026-12.md`: the `cl_frame` getter reason ("should be
  checked") is checked and gone; see the step 6.4 note above.
