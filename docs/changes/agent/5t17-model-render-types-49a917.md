- `architecture-plan.md`, Phase 5 handover: 5T17 is done. `gl_mesh`, `gl_md5`,
  `r_part`, `gl_rdebug`, `gl_model_upload`, `gl_entalpha` and `gl_playerskin`
  have no `@ts-nocheck` (321 errors fixed). The `@ts-expect-error` on `R_DrawAliasModel`'s
  `_shadevector` argument in `gl_rmain` is gone. `RenderAliasHeader`
  (`glquake`) carries the md5 and cache fields, `aliashdr_t.posedata` is
  `(trivertx_t | posevert_t)[][]` and `aliashdr_t.commands` is
  `Int32Array | number[]`, as the renderer fills them. `gl_md5` exports
  `MD5Model` and `AliasPoseTemplate`; `gl_mesh` exports `lerpdata_t` with
  declared fields.
