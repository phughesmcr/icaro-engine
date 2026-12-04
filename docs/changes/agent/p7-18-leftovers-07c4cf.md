- `architecture-plan.md`, Phase 7, the **7.18** note: the leftovers are done.
  The per-cvar settings (`quake_cvar_*`) are per game directory, as the configs
  are (`quake_cvar_<dir>/<name>`; id1's keep their old keys), and a directory
  without its own value reads the one below, down to id1's. **Reset to
  defaults** asks first, then runs `resetcfg` and `default.cfg`, as
  QuakeSpasm's. Drop the "Left:" sentence.
- `architecture-plan.md`, Phase 7 handover, "Waiting": drop the #491 leftovers
  bullet.
