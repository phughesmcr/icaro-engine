- `perf-baseline-2026-12.md` (Phase 6 steps, once it is in `dev`), step 6.0:
  done. `deno task perf` now reports main-thread task and script time, GC
  counts, JS heap after a forced GC, load time under the CPU throttle and a
  scene census, runs a `combat` path (dynamic lights, particles) and a
  LibreQuake `timedemo` path as well as the spin, and has a production-bundle
  mode (`--prod`: `vite build` into a temp folder, served with `vite preview`).
  A relative `PERF_OUT` works. Fields and flags are in
  `tools/browser/README.md`.
