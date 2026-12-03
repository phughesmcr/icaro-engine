- `architecture-plan.md`, Phase 7, decided 2026-12-03, Progress: **7.7 Done.**
  `game`, `games`, `mods`, `maps`, `mapname`, `randmap` and `path` follow
  QuakeSpasm and Ironwail (F8, F13). In the browser `game <dir>` reloads the
  page with `?game=<dir>`, a deliberate deviation; it can't run from a server's
  `stuffcmd` or from the URL. A browser can't list a web server's folders, so
  `mods` shows only loaded or imported game directories and `maps` omits loose
  files served over HTTP. Left: `game` on the desktop app and the dedicated
  server (restart with `-game`), and tab completion for `game` and `maps`.
- `fidelity-baseline-2026-12.md`, F8: the console commands are done; the
  `menu_mods` and `menu_maps` menus (step 7.8) are left.
- `fidelity-baseline-2026-12.md`, F13: `path` is done.
