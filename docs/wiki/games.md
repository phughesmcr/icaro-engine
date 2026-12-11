# Games

The content Icaro runs (Quake, the mission packs, mods, the 2021 rerelease,
LibreQuake and Icaro's base) and the game modules that put menus and a HUD
around it. Search paths are on [platform](platform.md), downloads on
[web](web.md).

## In the code

- `src/games/shared/` (what any Quake-format game uses), `src/games/quake/`,
  `src/games/icaro/`.
- `src/core/game/`: `game_module.ts` (the server half) and `game_client.ts`.
- `src/app/games.ts`, `client_games.ts`: the table of games.
- Tests: `tests/games/`.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| Mission packs and Quoth (`-hipnotic`, `-rogue`, `-quoth`) | id, QS | done | #277; they stack with other game directories (#846) |
| 2021 rerelease and Dimension of the Machine | IW | partial | `?base=rerelease`; saves are on [server](server.md) |
| `mapdb.json` episode list | IW | missing | the file only identifies the pak |
| Rerelease bots and `.nav` monster pathing | KEX | missing | [design](../design/rerelease-bots-nav.md); `ex_walkpathtogoal` returns `PATH_ERROR`, as Ironwail's, and the bot builtins aren't bound; design #1037 |
| KEX fonts | KEX | missing | |
| The rerelease ctf's team prompt (`ex_prompt`, `ex_promptchoice`, `ex_clearprompt`) | KEX | missing | `checkextension("EX_PROMPT")` is false, so ctf never calls them: it centerprints its MOTD and takes impulse 1, 2 or jump |
| The rerelease ctf's score HUD (`ctfscores`) | KEX | missing | ctf stuffs `ctfscores <red> <blue> <flags>`, which Ironwail doesn't have either, so the console says "Unknown command" |
| Dawn of the Machine's Laser Cannon and Mjolnir on the status bar | KEX | missing | `mg3` isn't a mission pack, so the classic bar shows neither, as Ironwail's |
| `mg3` turns `scr_usekfont` on over original id1 data | IW | missing | `Ironwail Quake/common.c`; the rerelease's `quake.rc` turns it on already, and core can't name `mg3` |
| The Keys menu's Laser Cannon (hipnotic, `mg3`) and Mjolnir (hipnotic) rows | IW | done | #1031 |
| LibreQuake, the free stand-in for id's data | Icaro | done | #264, #266 |
| A game chosen by its content's `icaro-module.txt` | Icaro | done | #692, #704 |
| Icaro's own module and the shared menu screens | Icaro | done | #700, #702 |
| A fork's game directory over Icaro's base, built and deployed | Icaro | done | #594; `client-build-game`, see GAMEDEV |
| Adding a game on Icaro's base in Options, Game data | Icaro | missing | the panel handles mods of id's data only |

## Open issues

What is still Quake's, whichever module runs:

- The touch overlay's fire and weapon buttons send Quake's impulses.
- `svc_sellscreen` runs `help`, which only Quake's module has.
- The shared screens need Quake's box pictures and menu sounds in the content.
- The temporary entities and their sounds, the mission packs and the registered
  check are Quake's.
- The room menu wants episodes, so Icaro's module has one, "All levels".
- `maps` leaves out maps of 32 KB or less, as QuakeSpasm does, so a game's
  small maps are missed.
- The launcher's wording and the LibreQuake installer: a fork edits them.

Content not covered:

- Third-party Quoth maps and Copper haven't been played, and Arcane Dimensions
  only lightly. (unchecked)
- The rerelease's own `ctf`, `mg3`, `hipnotic`, `rogue` and `dopa` (2026-12-11,
  `?base=rerelease&game=<dir>`): every map loads headless without an error
  (`deno task dev-tour`), and a few of each load in the browser. Every `$`
  string their progs and maps use is in the rerelease's `loc_english.txt`, and
  in ctf, `mg3`, hipnotic and rogue sessions pickups, obituaries, map titles and
  centerprints come out localized. ctf's
  team pick, colours and joins work with `teamplay 1025`. `mg3`'s `func_bob`
  warns about `DP_SV_ROTATINGBMODEL`, but its `avelocity_x` is a bob rate, so
  not turning is right; its `progs/ogre_rocket.md5anim` has more bones than its
  mesh, so the `.mdl` is drawn, as in Ironwail. Not played through: no finale,
  no CTF capture, no two-player CTF. (partly unchecked)
- Lobby rooms run LibreQuake full's maps, so a lite player on `start` loads a
  different `start.bsp`. Joining a room from the menu during a LibreQuake game
  is untried. (unchecked)

## Projects

| Project | Status | Notes |
| --- | --- | --- |
| The browser and the dedicated server take the game from their caller | missing | useful to forks by itself; the headless host already does |
| The engine as a package: a stated interface, exports, a built library | not planned | the interface needs a real second game |
| A Hexen II game profile | later | needs its own design ([protocol-design](../design/protocol-design.md)) |

## LibreQuake

Built, as of `dev` `3603119` (2026-11-27): the launcher is
`src/platform/browser/intro.ts`. `src/platform/librequake_release.ts` holds the
pinned release and its unpacking (split out in #676),
`src/platform/browser/librequake.ts` downloads, checks and installs it, and the
hooks are in `src/app/main.ts` (#571), `src/platform/browser/userdata.ts`,
`src/core/pak/pak.ts`, `src/platform/browser/audio/cd_audio.ts` and `sw.js`.
`web/librequake_worker/` serves the release zips from R2. The desktop app's
loopback server (`desktop/files.js`) streams the pinned zip from the GitHub
release without `-lqmirror` (#499).

The repository ships no pak: id's shareware `static/pak0.pak` was removed, and
the tests, benchmarks, servers and game-room image run LibreQuake too
(`deno task fetch-data`, `gamedata/game_data.ts`; local data lives in the data
folder outside the repository, `gamedata/data_dir.ts`; both were in `server/`
until #666).

Checked on 2026-11-27: the maintainer reports the live site deployed and
verified, and a range request for `full.zip` on `quake.anglezarke.games`
answered 206 with its pinned size, and a `HEAD` for `lite.zip` answered 200 with
its own. The download itself wasn't rerun in a browser. (unchecked)

## Decisions

- A game is still Quake-format: QuakeC, BSP maps, Quake's fields. TypeScript
  game logic and other formats aren't planned.
- A game module is part of the engine's build, not loaded from a pak.
- LibreQuake has no `lq1` directory; the browser selects it with
  `?base=librequake`.

## Design notes

[GAMEDEV](../../GAMEDEV.md) (making a game in a fork);
[engine-interfaces](../design/engine-interfaces.md) §2.7 (`GameModule`);
[architecture-plan](../architecture-plan.md#measured-again-1011-2026-12-07)
(how far Icaro is from Quake);
[librequake-content](../librequake-content.md);
[rerelease-bots-nav](../design/rerelease-bots-nav.md) (bots and `.nav` pathing).
