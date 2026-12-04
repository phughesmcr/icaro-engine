- `fidelity-baseline-2026-12.md`, F5: `cl.forceunderwater` and the client's
  `//v_water` are Ironwail's, and Options → Advanced → Sound has a "Water
  muffling" toggle. Still missing: the server's half (`sv_phys.c`
  `SV_Physics_Client`, `sv_main.c` `SV_WriteUnderwaterOverride`), so Icaro's own
  server never sends `//v_water`, and the screen warp's use of it
  (`gl_rmain.c`).
- `architecture-plan.md`, Phase 7, step 7.4: the client's `cl.forceunderwater`
  and the `snd_waterfx` menu toggle are done; the server half and the warp are
  left; nobody has listened to the filter.
- `architecture-plan.md`, Phase 7, step 7.6: Controls has "toggle zoom" and
  "quick zoom" rows. Ironwail's mouse look entry is still left.
