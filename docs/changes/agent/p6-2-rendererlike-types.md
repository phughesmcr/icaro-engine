- `docs/architecture-plan.md`, Phase 5 follow-ups: `RendererLike`
  (`vid_state.ts`) is aligned with three r187's `WebGPURenderer` (method syntax,
  three's parameter and return types, `onDeviceLost` and `xr` required), and
  both `as unknown as RendererLike` casts, in `vid.ts` and `webxr.ts`, are gone.
  `webxr.ts` types the port's `xr` slot as three's `XRManager` through a
  `declare module` augmentation of `RendererSlots`. Three narrowings of
  `getContext()` (unknown in three) remain, in `gl_rmain.ts`, `gl_rmisc.ts` and
  `gl_contextloss.ts`. Phase 6 step 6.2.
