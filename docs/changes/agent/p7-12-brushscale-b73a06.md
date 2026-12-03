- `architecture-plan.md`, Phase 7 progress: **7.12 Done.** Brush entities are
  drawn and culled with their `scale` (F10), as in QuakeSpasm
  `R_CullModelForEntity` and `R_RotateForEntity`. Their sky faces scale too, as
  in Ironwail (QuakeSpasm leaves them unscaled). Checked on WebGPU and WebGL2
  with an id1 door scaled through the server edict under Arcane Dimensions'
  progs. Left: server collision and PVS use the unscaled bounds, as in the
  reference.
- `fidelity-baseline-2026-12.md`, F10: addressed; `R_DrawBrushModel` poses and
  culls with `e.scale`.
- `audit/README.md`, the #299 entity `scale` note, and
  `audit/compat-standard.md`, finding 5: brush models are now drawn and culled
  with the scale too, so the entity scale row is yes for brush models.
