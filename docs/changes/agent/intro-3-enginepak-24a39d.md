- `intro-design-2026-12.md`, Steps, row 3 and the status line: the engine pak is
  built (`tools/base/engine_pak.js`), mounted below every game's paks by
  `COM_AddEnginePak`, and draws the main menu's Continue row; it is served in
  dev, deployed by `client-build` and kept offline by `sw.js`.
- `README.md` (docs index), `intro-design-2026-12.md` line: steps 1 to 3 are
  built.
- `mobile-roadmap.md`, Tier 2: the service worker also keeps Icaro's engine pak
  (`static/icaro/engine.pak`).
