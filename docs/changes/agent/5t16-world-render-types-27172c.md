- `architecture-plan.md`, Phase 5 handover: 5T16 is done. `gl_rsurf`,
  `gl_rmain`, `gl_rlight`, `glquake`, `gl_frustum` and `gl_rmisc` have no
  `@ts-nocheck` (395 errors fixed); errors with every `@ts-nocheck` stripped
  fall from 3,073 to 2,675. glquake exports the renderer's view of core structs
  (`QuakeTexture`, `RenderEntity`, ...) for 5T17/5T18, and `glpoly_t.verts` is
  `Float32Array | Float32Array[]`.
