- `architecture-plan.md`, Phase 8 row 8.6: done. `src/app/dev/cvars.ts`,
  `commands.ts` and `files.ts` give read-only inspection of cvars, commands and
  aliases, and of every place that has a file and which one the engine finds
  (`pak.ts` gained the read-only `COM_Mounts`). Nothing calls them until the 8.1
  runner.
