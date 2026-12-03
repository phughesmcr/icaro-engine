- `base-content.md`, status line (top): steps 1 to 10 are built; the rest is
  design.
- `base-content.md`, Steps status, "Step 8" (done; add after the #484 and #487
  text, replacing "Left for later, while their sources were changing: ..."): the
  last eight followed. `autosave`, `changelevel_missing_map`, `guest_powers`,
  `host_cheat_args`, `host_cmd_ironwail_fixes` and `trust_flags` run on the
  base. `pr_precache_lazy_pak` needs no game data: its brush model over 32k is a
  room it builds with `tools/base/room.js` (the base's own maps are about 20
  KB). `sv_engine_fixes` needs no data but for one test, "LibreQuake's pak0.pak
  is not id1's (com_modified)", which stays on LibreQuake and is ignored without
  it: it is about that pak's own directory, and the base's pak is exempt from
  the check by its marker file.
