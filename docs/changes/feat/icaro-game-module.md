- `architecture-plan.md`, Status: 10.7 is done: `src/games/icaro/` is a second game
  module, with its own main menu (Continue, New Game, Load, Save, Rooms, Options,
  Quit), credits, key bindings and a HUD of health and messages, drawn with the
  base's own art. It has Quake's QuakeC profile and protocol id, and a
  `csprogs.dat` HUD replaces its HUD. It is a row in both game tables, but nothing
  chooses it until 10.8: Quake's is still the default. What the main menus share
  is in `games/shared/menu_main.ts`. With it as the default, six tests that expect
  Quake's module fail (`agent_attack_test.js`, `headless_client_test.js`,
  `trust_flags_test.js`, `url_config_test.js`), which is for 10.8 to settle.
