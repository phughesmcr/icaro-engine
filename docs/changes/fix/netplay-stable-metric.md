- `architecture-plan.md`, Phase 9, row 9.4: `deno task netplay` seeds the room's
  `random()` with the script's `seed` (deathmatch spawns now repeat between
  runs) and adds `stable`, each client's median and range of the per-run
  prediction error over `runs`; the mean prediction error between runs of
  unchanged code agrees within 0.01 on the README's two scripts instead of
  ranging 3 to 9.
