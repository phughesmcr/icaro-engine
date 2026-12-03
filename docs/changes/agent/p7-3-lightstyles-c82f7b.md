- `architecture-plan.md`, Phase 7, decided 2026-12-03, progress: step 7.3
  (interpolated lightstyles) is done: `r_lerplightstyles` (default 1) and
  `r_flatlightstyles` (default 0), as Ironwail's `R_AnimateLight`.
- `fidelity-baseline-2026-12.md`, F4: done. `R_AnimateLight`
  (`src/render/gl_rlight.ts`) interpolates between the 10 Hz steps and has
  `r_lerplightstyles` and `r_flatlightstyles`.
