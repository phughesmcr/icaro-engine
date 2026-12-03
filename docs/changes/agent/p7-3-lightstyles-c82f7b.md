- `architecture-plan.md`, Phase 7, decided 2026-12-03, Progress: **7.3 Done.**
  `R_AnimateLight` interpolates lightstyles as Ironwail does, with
  `r_lerplightstyles` (default 1) and `r_flatlightstyles` (default 0). With
  pulsing lights in view it rebuilds lightmaps on most frames: at one `lq_e1m1`
  view, about 1.4 to 2.2 ms more script per frame with a 4x CPU throttle. Left:
  with `r_dynamic 0` entities take each style's average, but world lightmaps
  aren't rebuilt.
- `fidelity-baseline-2026-12.md`, F4: done.
- `fidelity-baseline-2026-12.md`, F15: `r_flatlightstyles` and
  `r_lerplightstyles` are done since.
