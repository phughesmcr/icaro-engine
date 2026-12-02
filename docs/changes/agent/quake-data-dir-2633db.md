- `architecture-plan.md`, Status: local game data moved out of the repository
  into one data folder every checkout and worktree shares (`$ICARO_DATA`, else
  `~/.quake/`; `server/data_dir.js`). The tests, benchmarks, servers, tools and
  CI read it, `deno task fetch-data` writes LibreQuake to `librequake/` in it,
  the Vite dev and preview servers answer `/static/<game>/...` from it, and
  `deno task worktree-setup` no longer links game data.
