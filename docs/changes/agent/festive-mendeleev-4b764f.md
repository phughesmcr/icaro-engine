- `port-review.md`, PRs #34 to #114, **Taken from QuakeSpasm and Ironwail**:
  brush entities' liquid faces are now drawn, as id's `R_DrawBrushModel`, with
  lit water and the entity's alpha in place of the water alpha (QuakeSpasm
  `R_DrawTextureChains_Water`, Ironwail `R_DrawBrushModels_Water`).
- `architecture-plan.md`, **6.5 Done**: a brush entity's liquid faces are merged
  into one mesh per (texture, lit lightmap block) in its group, not one `Mesh`
  per surface through `EmitWaterPolysQuake`.
