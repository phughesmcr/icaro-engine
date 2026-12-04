- `base-content.md`, step 5: the rooms have 15 `info_player_coop` spawns besides
  `info_player_start`, and 16 `info_player_deathmatch`; `next`'s start moved to
  (144, 48).
- `base-content.md`, step 6: the base QuakeC picks a spawn point for each player
  (`SelectSpawnPoint`, after id's QW `client.qc`) and moves a player who is in
  an arrival's way to a clear one (`spawn_tdeath`).
