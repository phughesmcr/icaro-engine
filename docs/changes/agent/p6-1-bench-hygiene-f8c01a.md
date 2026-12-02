- `perf-baseline-2026-12.md`, Found along the way: `tools/bench/render_bench.js`
  no longer prints `W_GetLumpinfo: conchars not found`. It mounts the
  repository's pak, loads `gfx.wad` and the palette, and gives `Draw_Init` stub
  canvases, so its 2D rows draw for real (each row fails if no draw call reaches
  the canvas). The benches' "bootstraps the import cycle" imports of
  `gl_rsurf.ts` are gone from `model_bench`, `net_bench` and `render_bench`
  (Phase 5 removed the cycle); `build_bench` and `world_bench` still import it
  for `GL_BuildLightmaps` and the world walk.
