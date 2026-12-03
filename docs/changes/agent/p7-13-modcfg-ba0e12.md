- `architecture-plan.md`, Status: **7.13 Done.** A game directory's
  `default.cfg` and `autoexec.cfg` run after the web defaults (F11), and the
  saved config runs where `quake.rc` has `exec config.cfg`, in id's order
  (`host.c` `Host_Init`). A mod's `default.cfg` that starts with `unbindall`, as
  hipnotic's does, has no WASD on a first run.
- `fidelity-baseline-2026-12.md`, F11: done. Still open: a game directory's
  loose `quake.rc` (Arcane Dimensions, Copper) is never loaded, so its binds and
  cvars don't apply.
- `audit/compat-standard.md`, the "Config order" finding: addressed. The web
  defaults run with `exec default.cfg` and the saved config with
  `exec config.cfg` (`host.ts` `Host_ExecFilter`).
