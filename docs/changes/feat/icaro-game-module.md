- `architecture-plan.md`, Status: 10.7 is done: `src/games/icaro/` is a second game
  module, with its own main menu (Continue, New Game, Load, Save, Rooms, Options,
  Quit), credits, key bindings and a HUD of health and messages, drawn with the
  base's own art. It has Quake's QuakeC profile and protocol id, and a
  `csprogs.dat` HUD replaces its HUD. It is a row in both game tables, but nothing
  chooses it until 10.8: Quake's is still the default. What the main menus share
  is in `games/shared/menu_main.ts`.
  With it as the default, six tests fail because they check Quake's module: its
  client object and `r_nolerp_list` default (`headless_client_test.js`),
  `give s` (`agent_attack_test.js`) and `scr_sbaralpha`, which `url_config.ts`
  accepts but only Quake registers (`trust_flags_test.js`, `url_config_test.js`).
  10.8 has to settle them.
