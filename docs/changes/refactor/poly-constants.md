- `audit/architecture.md`, the A2 status note: `VERTEXSIZE` and `MAXLIGHTMAPS`
  are each defined once, in `src/core/mod_types.ts` and `src/core/bspfile.ts`;
  `glquake.ts` re-exports them and `gl_rmain.ts`'s unused copies are gone.
