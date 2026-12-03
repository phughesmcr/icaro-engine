- `architecture-plan.md`, Phase 7: **7.1 Done.** The 3D view rectangle is no
  longer mirrored vertically (F1): `R_VrectToViewport` gives three.js a top-left
  `y`, so with `scr_sbaralpha 1` or `viewsize` below 100 the view sits above the
  status bar. Checked on WebGPU and WebGL2.
- `fidelity-baseline-2026-12.md`, F1: fixed.
