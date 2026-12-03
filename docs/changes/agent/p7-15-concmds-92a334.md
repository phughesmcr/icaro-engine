- `architecture-plan.md`, Phase 7 status: **7.15 Done.** `setpos`, `viewpos`
  (QuakeSpasm), `condump`, `bindlist` (QuakeSpasm) and `writeconfig` (Ironwail)
  exist. `writeconfig <name>` and `condump` write user files into the settings
  store, where saves are, not into a data folder, and `exec` runs a written
  `.cfg`. The store is shared by every game directory (7.18).
- `fidelity-baseline-2026-12.md`, F13: `setpos`, `viewpos`, `condump`,
  `bindlist` and `writeconfig` added; `path` came with 7.7. Still missing:
  `tracepos`, `imagelist`, `imagedump`, `sv_protocol`, `skies`,
  `r_showbboxes_filter`.
