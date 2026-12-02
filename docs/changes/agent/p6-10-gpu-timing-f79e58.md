- `architecture-plan.md`, Phase 6: step 6.10 (GPU frame time in the engine and
  the harness) is done. The `r_gputime` cvar times the render passes with
  three's timestamp queries on WebGPU and WebGL2 and shows `N.NN ms gpu` above
  the `scr_showfps` line; `deno task perf` reports `gpu` (median and p95) per
  run. Left for 6.D: a real Android phone.
