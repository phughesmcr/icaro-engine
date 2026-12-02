- `architecture-plan.md`, Phase 5 handover: 5T18 is done. `gl_rmirror`,
  `gl_warmup`, `gl_softemu`, `gl_postprocess`, `gl_gamma`, `gl_sky`, `gl_warp`,
  `gl_screenwarp` and `three_renderer` have no `@ts-nocheck` (275 errors fixed).
  `gl_sky` exports `SkyBox` and `SkyBoxFaces`; `gl_warp` exports `SkyMiptex` and
  `SkyTextures` for `R_InitSky`; `gl_warmup` exports `WarmupTestHooks`. The lazy
  effect passes (`gl_gamma`, `gl_softemu`, `gl_screenwarp`) hold their objects
  in one nullable record or return them from their create function, so no member
  is nullable once the pass exists. `three_renderer.ts` has no
  `@ts-expect-error`: `models: GL_ModelUploader` type-checks now that 5T17 typed
  `gl_model_upload.ts`.
