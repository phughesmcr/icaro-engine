- `fidelity-baseline-2026-12.md`, F5: the server's half of Ironwail's forced
  underwater state (`sv_phys.c` `SV_Physics_Client`, `sv_main.c`
  `SV_WriteUnderwaterOverride`) and the screen warp's use of
  `cl.forceunderwater` (`gl_rmain.c`) are done. Not ported: the `r_waterwarp` 2
  FOV warp, `M_ForcedUnderwater` (the menu preview) and the demo rewind's copy
  of the state (`cl_demo.c`).
- `architecture-plan.md`, Phase 7, step 7.4: the server half and the warp are
  done. The forced warp was seen in a browser with `cl.forceunderwater` set by
  hand, not by a mod's QuakeC; nobody has listened to the filter.
