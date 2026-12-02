- `docs/architecture-plan.md`, Phase 5 follow-ups: the renderer's bridge casts
  on core's `GpuTexture` and `entity_t` are gone. `render_port.ts` declares
  empty `GpuTextureSlots` and `EntitySlots` interfaces (`entity_t` extends
  `EntitySlots`, `GpuTexture` intersects `GpuTextureSlots`), and `glquake.ts`
  fills them with `declare module "../core/render_port.ts"`: the slots become
  `THREE.Texture` plus the renderer's `_cutout` and `_paliashdr`, and the
  per-entity mesh caches. `QuakeTexture` and `RenderEntity` are now aliases of
  `GpuTexture` and `entity_t`. 14 of the 19 bridge casts are removed (11 in
  `gl_rsurf`, one each in `gl_rmain`, `gl_mesh` and `gl_model_upload`). What
  remains: the uploader's brand minting (`gl_model_upload`, `gl_playerskin`,
  `gl_warmup`), the sprite frame's `0` sentinel in `gl_rmain`, and the `delete`
  over `Object.keys` in `R_NewMap`. Phase 6 step 6.3.
