- `architecture-plan.md`, Phase 5 handover: 5T15 is done. `menu`, `menu_cvars`,
  `nav`, `room_rules`, `quakedef`, `protocol` and `default_cfg` have no
  `@ts-nocheck` (356 errors fixed). nav exports `NavGraph`, `NavEnt`, `NavPath`
  and the other graph types for 5T13's `agent`; `NavEnt.mins`/`maxs` are
  nullable and `drop`, `dest`, `nodes` and `dest_node` are optional. menu_cvars
  exports `MenuCvarItem` and `MenuCvarPage`.
