# Games

The content Icaro runs (Quake, the mission packs, mods, the 2021 rerelease,
LibreQuake and Icaro's base) and the game modules that put menus and a HUD
around it. Search paths are on [platform](platform.md), downloads on
[web](web.md).

## In the code

- `src/games/shared/` (what any Quake-format game uses), `src/games/quake/`,
  `src/games/icaro/`.
- `src/game-api/game_module.ts` (`GameManifest`, `GameModule`, the server half,
  and `ClientGame`) and `src/host/game_client.ts`.
- Each game is a `manifest.ts`, which every realm loads and which imports
  nothing from `src/server/` (its name, protocol id, `default.cfg` and its
  commands' names: Quake's `give`), and a `game.ts`, the server half (builtins,
  the commands' server halves, room rules, the assets the server reads, and
  `install`). A test in `tests/game-api/game_module_test.ts` holds the
  manifests to that (stage 4 PR 12b).
- `src/games/registry.ts`: `createGameRegistry`, which holds the games a
  realm registers (`RegisteredGame`: manifest, server half, client half,
  agent's data) and chooses one by the paks' `icaro-module.txt`; it imports no
  game. `server_games.ts` registers the server halves, for the dedicated server
  and the Worker (`serverGame`: the page's game when registered, else the
  paks'); `client_registry.ts` registers the client halves and the agent's data,
  for the page and the headless host (`contentGame`, `fixedGame`). Stage 6
  item 7.
- Tests: `tests/games/`.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| Mission packs and Quoth (`-hipnotic`, `-rogue`, `-quoth`) | id, QS | done | #277; they stack with other game directories (#846) |
| 2021 rerelease and Dimension of the Machine | IW | partial | `?base=rerelease`; saves are on [server](server.md) |
| `mapdb.json` episode list | IW | missing | the file only identifies the pak |
| Rerelease bots and `.nav` monster pathing | KEX | partial | [design](../design/rerelease-bots-nav.md); the map's `.nav` graph loads at spawn (`sv.nav`), but `ex_walkpathtogoal` still returns `PATH_ERROR`, as Ironwail's, and the bot builtins aren't bound; design #1037, loader #1052 |
| KEX fonts | KEX | missing | |
| The rerelease ctf's team prompt (`ex_prompt`, `ex_promptchoice`, `ex_clearprompt`) | KEX | missing | `checkextension("EX_PROMPT")` is false, so ctf never calls them: it centerprints its MOTD and takes impulse 1, 2 or jump |
| The rerelease ctf's score HUD (`ctfscores`) | KEX | missing | ctf stuffs `ctfscores <red> <blue> <flags>`, which Ironwail doesn't have either: a local game's console says "Unknown command", and a remote room's stuffcmd filter drops it (`developer 1` shows "Server tried to ctfscores 0 0 9"). It is the only way the team capture count (`teamscr1`, `teamscr2`) reaches a client, so players see a capture only as frags on the scoreboard |
| The rerelease ctf's team pick and grapple switch (`teamplay` bits 1024 and 2048) in a room | Icaro | missing | #1042; a room takes `-teamplay` 0 to 2, the Game Options menu's range. With 0 (a room's default) or 1, ctf put players on teams itself, and the flags worked; a browser-hosted room's host can still set `teamplay 1025` at the console (untried) |
| Dawn of the Machine's Laser Cannon and Mjolnir on the status bar | KEX | missing | `mg3` isn't a mission pack, so the classic bar shows neither, as Ironwail's |
| `mg3` turns `scr_usekfont` on over original id1 data | IW | missing | `Ironwail Quake/common.c`; the rerelease's `quake.rc` turns it on already, and core can't name `mg3` |
| The Keys menu's Laser Cannon (hipnotic, `mg3`) and Mjolnir (hipnotic) rows | IW | done | #1031 |
| LibreQuake, the free stand-in for id's data | Icaro | done | #264, #266 |
| A game chosen by its content's `icaro-module.txt` | Icaro | done | #692, #704 |
| Icaro's own module and the shared menu screens | Icaro | done | #700, #702 |
| A fork's game directory over Icaro's base, built and deployed | Icaro | done | #594; `client-build-game`, see GAMEDEV |
| Adding a game on Icaro's base in Options, Game data | Icaro | missing | the panel handles mods of id's data only |
| Game directory names with a dot (`-game alk1.2`, `?game=alk1.2`), as QuakeSpasm's `COM_InitFilesystem` takes | QS | done | still refused: a leading or trailing `.`, `..`, `/`, `\`, `:` and names over 32 characters |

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

- Copper's maps aren't in the data folder (its `pak0.pak` holds only `b_*`
  item models, with `progs.dat` loose), so only its `start` fell back to id1's
  and no Copper map has been run. Third-party Quoth maps haven't been played.
  (unchecked)
- Compatibility sweep (2026-12-12, `deno task dev-run --backend browser
  --renderer webgpu|webgl`, `?base=id1&game=<dir>`, one fresh session per map:
  load, 150 tics, a shot, the console log): every map below loads, runs 150
  tics and draws on **both** renderers with no `console.error`, `Host_Error`,
  unknown command or cvar, missing builtin or WebGPU validation error, and each
  map's log and luminance are the same on both renderers. Shots were looked at
  for `alk_dismal` (dark, lit by its lamps) and `shib5` (sky, houses, monsters,
  as meant). A browser's memory watchdog (4 GB RSS, 7 GB wired) never fired.

  | Game (flags) | Maps | Notes |
  | --- | --- | --- |
  | id1 (`?base=id1`) | `start`, `e4m7`, `e3m5` | |
  | Arcane Dimensions (`game=ad`) | `start`, `ad_tears` (84 MB), `ad_sepulcher`, `ad_swampy` | 3 "Sky texture skybal… is 128 x 128, expected 256 x 128" warnings, as QuakeSpasm's |
  | Alkaline 1.2 (`game=alk1.2`) | `start`, `alk_dismal` (73 MB), `alk_pillars` | "Zero sized texture __TB_empty" in `alk_pillars`, as QuakeSpasm's |
  | Quoth (`game=quoth`) | `start`, `e1m2quoth`, `e1m1quoth` | |
  | Hipnotic (`game=hipnotic`) | `start`, `hip1m3`, `hip2m3` | |
  | Rogue (`game=rogue`) | `start`, `r2m7`, `r2m4` | |
  | Rerelease (`?base=rerelease`) | `start`, `e1m1`, `e4m7` | "Outdated .lit file" for `e4m7`, as Ironwail's |
  | Ter Shibboleth (`game=ter_shibboleth`) | `shib2`, `shib1`, `shib5` | |

  Only the first three seconds of each map; no play, no netplay, no sound, and
  the only 404s are optional probes (`pak2.pak`, `music/trackNN.*`). The
  rerelease's `mg1`, `dopa` and `ctf` weren't repeated here (see below).
- Alkaline 1.2 (2026-12-12, `?base=id1&game=alk1.2`): `start`, `alk_central`,
  `alk_tellus` and `alk_chaos` load on both renderers with no console errors,
  its client program running as a full program with its own HUD. Nothing
  played past the first three seconds.
- Ter Shibboleth (2026-12-12, `?base=id1&game=ter_shibboleth`): its five BSP2
  maps, `shib1` to `shib5` (`shib1`'s world batch holds 3.15 million
  vertices), load and run on both renderers; `shib1` draws the same on each.
  Its readme's `sv_protocol 999` is accepted and changes nothing (the server
  always sends `PROTOCOL_ICARO`).
- The rerelease's own `ctf`, `mg3`, `hipnotic`, `rogue` and `dopa` (2026-12-11,
  `?base=rerelease&game=<dir>`): every map loads headless without an error
  (`deno task dev-tour`), and a few of each load in the browser. Every `$`
  string their progs and maps use is in the rerelease's `loc_english.txt`, and
  in ctf, `mg3`, hipnotic and rogue sessions pickups, obituaries, map titles and
  centerprints come out localized. ctf's
  team pick, colours and joins work with `teamplay 1025`. `mg3`'s `func_bob`
  warns about `DP_SV_ROTATINGBMODEL`, but its `avelocity_x` is a bob rate, so
  not turning is right; its `progs/ogre_rocket.md5anim` has more bones than its
  mesh, so the `.mdl` is drawn, as in Ironwail. No finale played through.
  (partly unchecked)
- The rerelease's ctf over netplay (2026-12-11, ctf1, a room and two or three
  headless clients on `127.0.0.1`, without lag except the grapple's runs):
  with `teamplay 1025` each player picks a team with impulse 1, 2 or jump,
  and with `teamplay` 0 or 1 ctf picks them. Every client sees the colours, the joins, a
  flag taken, carried (it follows the carrier on every client), dropped by a
  suicide, returned and captured, the frags for each, and the localized
  messages. The room's `teamscr1` counts the capture, but no client shows it
  (`ctfscores` above), and `ctfscores` is the only stuffcmd the clients
  refused. The grapple (impulse 22) fires, pulls, and its
  `progs/star.mdl` reaches both clients. Under prediction, its pull is a
  velocity the client can't predict ([netplay](netplay.md), open issues).
  Nothing errored in the room or the clients. Two messages come from id's
  QuakeC, not Icaro: a flag pickup says "the BLUE flag" whichever flag it is
  (both branches of `TeamCaptureFlagTouch` use `$qc_ks_blue_picked_up`), and
  the welcome before a pick says "You are on the BLUE team" (`MOTD` in
  status.qc prints `$qc_ctf_blue` for any team but red, and `team` is -1). The flags were reached by moving the player
  on the server, not by running there, and no carrier was fragged by an
  enemy, no flag left to return itself after 15 seconds, and no browser or
  browser-hosted room was used. (partly unchecked)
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
`apps/web/src/intro.ts`. `src/platform/librequake_release.ts` holds the
pinned release and its unpacking (split out in #676),
`src/platform/browser/librequake.ts` downloads, checks and installs it, and the
hooks are in `apps/web/src/main.ts` (#571), `src/platform/browser/userdata.ts`,
`src/fs/game_files.ts`, `src/platform/browser/audio/cd_audio.ts` and `sw.js`.
`apps/edge/librequake/` serves the release zips from R2. The Electron app
that streamed the pinned zip is archived
([desktop](../archive/desktop.md), #499).

The repository ships no pak: id's shareware `static/pak0.pak` was removed, and
the tests, benchmarks, servers and game-room image run LibreQuake too
(`deno task fetch-data`, `src/platform/deno/game_data.ts`; local data lives in the data
folder outside the repository, `src/platform/deno/data_dir.ts`; both were in `apps/room-server/`
until #666).

Checked on 2026-11-27: the maintainer reports the live site deployed and
verified, and a range request for `full.zip` on `quake.anglezarke.games`
answered 206 with its pinned size, and a `HEAD` for `lite.zip` answered 200 with
its own. The download itself wasn't rerun in a browser. (unchecked)

## Decisions

- A game is still Quake-format: QuakeC, BSP maps, Quake's fields. A game
  module can add entities written in TypeScript alongside its QuakeC
  ([stage 7](../design/stage-7-entity-store.md)); other formats aren't planned.
- A game module is part of the engine's build, not loaded from a pak.
- LibreQuake has no `lq1` directory; the browser selects it with
  `?base=librequake`.

## Design notes

- `icaro-module.txt`: the first line of a pak's `icaro-module.txt` names the game module its content plays with (`chooseGame`, `src/games/registry.ts`). The first one in the search path wins; Icaro's base says `icaro`; content without one gets `quake`. Every entry point mounts its paks before it chooses. In the base's own `pak0.pak` the file also lifts the registered check for that base and the game directories on it (`comBaseIsOwnData`, `src/fs/game_files.ts`), a deliberate deviation from id's `common.c`. Never put it in `icaro/engine.pak`. `icaro` is a reserved game directory.
- Server flags: `-hipnotic`, `-rogue`, `-quoth`, `-game <dir>`. Client flags are in [web](web.md).
- TypeScript entities: `GameModule.install(api)` runs once per realm, from `svInit`, with the server's `EntityGame` (`src/server/entity_game.ts`). It registers spawn functions by classname and think and touch handlers by name (`src/vm/handlers.ts`); per-map state goes in `onMapStart`, which runs after the program loads and before the map's entities spawn. A QuakeC spawn function wins a shared classname, and a non-zero QuakeC `think` or `touch` wins over a TypeScript one, so content that sets the word takes over; `setThink` and `setTouch` zero it. A physics handler (`registerPhysics`, `setPhysics`) replaces the entity's movetype physics, a client's too, as QuakeC's `.customphysics` does; a non-zero `.customphysics` wins. A save writes a TypeScript entity's handlers as `"ts_think"`, `"ts_touch"` and `"ts_physics"` by name; a load of a name no handler has warns and leaves none. `api.messages` sends a game's own `svc_icaro_ext` messages, ids `0x8000` to `0xffff`, to the targets QuakeC's `multicast` takes; the client game reads them in `GameClient.message(id, length)`, and any other client skips them. Icaro's `trigger_ts_print` (`src/games/icaro/ts_entities.ts`) is the first: it centerprints its `message` to a client that touches it, then rearms 2 seconds later.


[GAMEDEV](../../GAMEDEV.md) (making a game in a fork);
[engine-interfaces](../design/engine-interfaces.md) §2.7 (`GameModule`);
[architecture-plan](../architecture-plan.md#measured-again-1011-2026-12-07)
(how far Icaro is from Quake);
[librequake-content](../librequake-content.md);
[rerelease-bots-nav](../design/rerelease-bots-nav.md) (bots and `.nav` pathing).
