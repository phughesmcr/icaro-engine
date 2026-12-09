- `audit/fteqw-review-2026-12.md`, Status: findings 9 and 10 are fixed too;
  only 14 is open.
- `audit/fteqw-review-2026-12.md`, finding 9: done, as deliberate deviations
  from id's C so a room outlives one mod bug. A `SOLID_BSP` that isn't
  `MOVETYPE_PUSH` clips with its brush hulls, and one with no brush model as
  its box (Quakespasm-Spiked `SV_HullForEntity`, FTEQW
  `World_ClipMoveToEntity`); an entity with a bad movetype skips its physics
  that frame, and a client still runs PlayerPostThink (FTEQW
  `WPhys_RunEntity`); traces skip a linked solid that QuakeC made
  `SOLID_TRIGGER` (FTEQW `World_ClipToLinks`); a WAV whose loop ends past its
  data prints "bad loop length" and plays unlooped. Valid content is unchanged
  (`bench-ab server` and `world` checksums match).
- `audit/fteqw-review-2026-12.md`, finding 10: done. `SV_WalkMove` tests the
  walker's own `FL_WATERJUMP`, as Quakespasm-Spiked does, rather than keeping
  id's `sv_player` read: one player's water jump no longer stops another's
  step-up. The ideal-pitch read in `SV_WriteClientdataToMessage` stays, since
  `SV_RunClients` always sets `sv_player` before any client's data is sent.
