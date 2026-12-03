- `architecture-plan.md`, Phase 7 status: **7.11 Done.** External `.ent` and
  `.vis` files load as in QuakeSpasm's `Mod_LoadEntities` and
  `Mod_LoadVisibilityExternal` (`external_ents`, `external_vis`, both 1 and
  archived): `maps/<name>@<crc>.ent` or `maps/<name>.ent` replaces the BSP's
  entities, and `maps/<name>.vis` or `<gamedir>.vis` the server world's
  visibility and leafs (BSP29), from the map's game directory or one searched
  before it. A loose file counts only beside a loose map, as for `.lit`, and a
  browser reads loose ones from its storage only, never from the web host. A
  `.vis` whose leafs don't fit the map keeps the BSP's data.
- `fidelity-baseline-2026-12.md`, F9: **Fixed**, with the same loose-file
  limits. Under rerelease `ctf`, `e1m1` now spawns the pak's `maps/e1m1.ent`.
- `fidelity-baseline-2026-12.md`, F15: `external_ents` and `external_vis` are no
  longer missing.
