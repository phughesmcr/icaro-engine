- `architecture-plan.md`, Status: 10.6b is done: the options, video, keys, setup,
  load, save, multiplayer, join, game options and quit screens are in
  `src/games/shared/` (`menu_options.ts`, `menu_keys.ts`, ...), with the dispatch
  that every menu's keys, drawing, mouse and touch go through
  (`menu_dispatch.ts`). A game gives them one `MenuGame` (`menu_game.ts`) from its
  `M_Init`: its screens, the menus they go back to, the pictures, the key rows,
  the levels and the teamplay names. `games/quake/menu.ts` keeps the main, single
  player, help and credits screens (about 730 lines, from 3,431).
