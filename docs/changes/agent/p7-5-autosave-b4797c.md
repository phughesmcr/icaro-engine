- `architecture-plan.md`, Phase 7, decided 2026-12-03: step 7.5 is done.
  `sv_autosave`, `sv_autosave_interval` and `sv_autoload` work as in Ironwail
  (`host.c` `Host_CheckAutosave`, `host_cmd.c` `Host_AutoLoad`). The save is
  `autosave/<map>`, and only the newest one is kept (browser storage).
- `fidelity-baseline-2026-12.md`, F7: fixed. There is an autosave during play
  and an autoload on death and on a `changelevel` to the same map. LibreQuake's
  config sets `sv_autoload 0`, so autoload is off on the default content, as on
  Ironwail. Ironwail's "resume autosave" item in the skill menu is not ported.
- `fidelity-baseline-2026-12.md`, the list of Ironwail cvars Icaro lacks:
  `sv_autoload`, `sv_autosave` and `sv_autosave_interval` are done.
