# Games

What content Icaro runs (Quake, the mission packs, mods, the 2021 rerelease,
LibreQuake and Icaro's own base), and the game modules that put menus and a HUD
around it. Search paths are on [platform](platform.md), downloads on
[web](web.md).

In Quake a game is a directory of files over `id1`: maps, models, sounds and a
`progs.dat` of compiled QuakeC that holds the rules. The engine isn't free of
the game, though. The status bar, menus, temporary effects and the two mission
packs (`-hipnotic`, `-rogue`) are written into its C. Icaro keeps the directory
and `progs.dat` model, so mods load as they are, and moves what Quake wired in
to a **game module**. Content says which module it wants in a file,
`icaro-module.txt`; content without one gets Quake's.

Mods are the test bed: they must load and play, though the feel may differ.

## In the code

- `src/game-api/game_module.ts`: the interfaces. A game has a `manifest.ts`
  (name, default config, command names), which every realm loads, a server half
  (`game.ts`: builtins, room rules, assets) and a client half (`client.ts`:
  HUD, menus, effects).
- `src/games/quake/`, `src/games/icaro/` (the module for the base) and
  `src/games/shared/`.
- `src/games/registry.ts` holds the games a realm has registered and chooses
  one. `server_games.ts` and `client_registry.ts` register them, so the page
  never loads a server half.
- Tests: `tests/games/`, `tests/game-api/`.

## How a game is chosen

Whoever starts a host passes it a `GameChoice`: `apps/web/src/main.ts` the
page, the server's own entry `roomServerMain`, and a test the headless host.
The shipped choices take what the content names: each mounts its paks, then
reads the first line of the first `icaro-module.txt` in the search path.
Icaro's base says `icaro`. In the base's
own `pak0.pak` the file also lifts Quake's check that a modified game needs the
registered version, which id's `common.c` does not allow for. Never put it in
`engine.pak`, which is mounted under every game.

`-hipnotic`, `-rogue`, `-quoth` and `-game <dir>` work as in QuakeSpasm, and
stack. In the browser they are `?game=`. Over Quake, LibreQuake and the
rerelease they stack on `id1`. Icaro's base has no `id1`. It is a game directory
of its own, `icaro`, so a mod over it stacks on `icaro`, and `game icaro` (or
`game id1`) goes back to the base. A game directory's name is 1 to 32
letters, digits, `_`, `-` and `.`, because it goes into URLs and storage keys;
QuakeSpasm refuses only paths. `id1`, `rerelease`, `librequake`, `icaro`,
`maps`, `music`, `screenshots` and `splash` are reserved.

## A mod's own menu pictures

Put these in the mod's pak, or loose in its folder. Nothing else names them, so
`icaro.json` has no setting for them. They are Quake's `.lmp` pictures, in the
palette, with colour 255 transparent. Under Quake's menus:

| Picture | Row or part | Without it |
| --- | --- | --- |
| `gfx/mainmenu.lmp` | the main menu's own five rows, 20 pixels each: Single Player, Multiplayer, Options, Help, Quit | id's |
| `gfx/menucontinue.lmp` | Continue, in a game | see below |
| `gfx/menumods.lmp` | Mods, as in Ironwail | text |
| `gfx/menulauncher.lmp` | Launcher, on the web page | text |
| `gfx/sp_maps.lmp` | the single player menu's Maps, as in Ironwail | text |
| `gfx/qplaque.lmp`, `gfx/ttl_main.lmp`, `gfx/menudot1.lmp` to `6` | the plaque, the title and the cursor | id's |

A single row's picture is 20 pixels high (a shorter one gives text) and is drawn
where `mainmenu.lmp`'s rows are, 72 pixels from the left of the 320-pixel menu.
It counts only from the same game directory as the `mainmenu.lmp` in use, or one
above it, so a mod with its own menu never shows another mod's row.

Without `menucontinue.lmp`, the engine spells CONTINUE from the letters of
`mainmenu.lmp` when they have the shapes of id's, whatever their colours, as in
the rerelease, Copper and Arcane Dimensions. LibreQuake has a picture in the
engine pak, and any other menu gets text (`mDrawContinue` in
`src/games/quake/menu.ts`).

Under the base's menus (`src/games/icaro/menu.ts`) all eight rows, from Continue
to Launcher, are one picture, `gfx/icaro_main.lmp`, 20 pixels each.

## The portal game

`content/portal/` is a game directory of Icaro's own over the base, `portal`,
with a portal gun ([README](../../content/portal/README.md)): the base's QuakeC
and `portal.qc`, compiled into its own `progs.dat`, so the base keeps no
weapons. Its portals are FTEQW's `SOLID_PORTAL` entities with a
`camera_transform`, following the engine's [portal contract](quakec.md#portals):
the server moves players through ([server](server.md)), the client predicts the
crossing and turns its view ([netplay](netplay.md)), and the renderer draws the
far side through each ([renderer](renderer.md)).
`deno task portal-build` writes its pak to `<data>/icaro/portal/pak0.pak`, and
`?base=icaro&game=portal` plays it.

## LibreQuake

[LibreQuake](https://github.com/lavenderdotpet/LibreQuake) is a free replacement
for id's maps, art and QuakeC. The repository holds no pak, so the tests,
benchmarks and game server run LibreQuake too (`deno task fetch-data`). The
browser selects it with `?base=librequake`; the launcher that offers it is on
[web](web.md#how-a-launch-works).

- **Full or lite.** Both zips of v0.09-beta are pinned by size and SHA-256 in
  `LQ_RELEASES` (`src/platform/librequake_release.ts`): full (116 MB, episodes 0
  to 4, the `lqdm*` maps) is the main button, and lite (56 MB, episode 0) the
  second. A newer release needs new sizes, hashes and a new `LQ_DOWNLOAD_BASE`
  folder.
- **The gate.** Nothing of LibreQuake's, or of a player's own data, is fetched
  before a person presses a button, so bots and link previews that load the page
  download neither. `sw.js` caches neither; they live in the browser's storage
  (`src/platform/browser/librequake.ts`). On a local development host the page
  first asks the dev server, with a HEAD, for the LibreQuake that
  `deno task fetch-data` put in the data folder, and reads it from there by URL;
  each dev-server port is a new origin, and would download the zip again.
- **Download.** The zip is stored in 8 MiB parts as it arrives. Pressing the
  button again resumes with `Range: bytes=N-`: a 206 carries on, a 200 starts from
  zero, and a 206 from another offset is an error. The whole zip is then hashed,
  zip.js unpacks it (its web workers off, because `worker-src` is `'self'`) under
  the URLs `?base=librequake` fetches, and `librequake/manifest.json` is written
  last, so an unpack that stops part way leaves nothing used.
- **Storage.** `navigator.storage.estimate()` must show room for the rest of the
  zip and the unpacked files (365 MB for full) before anything is fetched, and the
  page asks for persistent storage when the download starts. The browser may
  still evict it, and the launcher then offers it again.
- **Hosting.** GitHub's release downloads can't be fetched by a page: their
  redirect has no `Access-Control-Allow-Origin`. So the game's own origin serves
  `static/librequake/<version>/` from an R2 bucket, through the Worker in
  `apps/edge/librequake/` on a route in front of the client Worker, and the
  download is same-origin. Another host would need that header for the game's
  origin, and `Access-Control-Expose-Headers: Content-Range`; without it a resume
  is trusted and the hash check catches a bad one. `tools/client-build/build.js`
  denies `static/librequake/`.

LibreQuake's `lq_e1m1` looks dark in Icaro too: its own lightmaps are dark.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Mission packs and Quoth | id, QS | done | |
| 2021 rerelease and Dimension of the Machine | IW | partial | `?base=rerelease`; the gaps are below |
| A game chosen by its content | Icaro | done | |
| The portal game: two portals a player opens on walls, floors and ceilings (`content/portal/`) | FTEQW, Icaro | partial | placing, pairing and closing them, players passing through, predicted at any ping, and the far side drawn through each, are done; objects don't pass, and there are no sounds, no crosshair and no touch or gamepad input for the second portal; see Open issues |
| A fork's game directory, built and deployed over the base | Icaro | done | [client README](../../apps/edge/client/README.md#a-forks-game-directory) |
| A game's own title, description, address, share card, icons, contact, lobby, first map, player counts and room menu, and its name on the launcher, from `icaro.json` | Icaro | done | the touch buttons are on [mobile](mobile.md#a-games-buttons); `source` is checked but not read ([client README](../../apps/edge/client/README.md#the-games-own-page-icarojson)) |
| Adding a game for Icaro's base in Options, Game data | Icaro | missing | the panel takes only mods of id's data |
| The browser and game server take the game from their caller | Icaro | partial | `engineStart` and `roomServerMain` take a `GameChoice`, as the headless host does; the page's server Worker finds the server half by name in `server_games.ts` |

### The 2021 rerelease

The rerelease runs on id's closed KEX engine, though its QuakeC is public. FTEQW is
the reference, [as for everything](README.md#the-reference-and-010); much of what
Icaro has was ported from Ironwail, which also runs this content.

| Feature | Status | Notes |
| --- | --- | --- |
| Monsters that path along a map's `.nav` graph | partial | the graph loads at spawn (`sv.nav`), but nothing uses it: `ex_walkpathtogoal` returns `PATH_ERROR`, as in FTEQW and Ironwail ([design](../design/rerelease-bots-nav.md)) |
| Bots | missing | the design waits for a decision on the parts it had to guess |
| ctf's team prompt (`ex_prompt`) | missing | ctf asks `checkextension` first, then falls back to a message and impulses 1 and 2 or jump |
| ctf's score display (`ctfscores`) | missing | ctf sends the command, and Icaro doesn't know it. FTEQW, the reference, draws both teams' scores and flags by the status bar; Ironwail lacks it. It is the only way a client hears the team captures, so players see a capture only as frags |
| ctf's team pick and grapple switch in a room | missing | they are `teamplay` bits 1024 (team pick) and 2048 (no grapple), and the menu and the game server offer only the ordinary values. A browser host can type `teamplay 1025` in the console, and a guest then picks a team (desktop Chromium, 21 December 2026) |
| `mg3`'s Laser Cannon and Mjolnir on the status bar | missing | as in Ironwail's classic bar |
| `mg3` over original id1 data turns `scr_usekfont` on | missing | Ironwail does; the rerelease's own config does it already |
| The episode list in `mapdb.json` | missing | the file only identifies the pak |
| KEX fonts | missing | |

## What has been tested

**Every map below loaded, ran 150 tics and drew on both renderers** with no
error, on 16 December 2026 at commit ef1fd14 (`deno task dev-tour`). It was
about two seconds a map, with no play, netplay or sound.

On the same day every map of these games and of LibreQuake, Icaro's base and
Copper, about 370, loaded headless. Only Quoth's `kellbase1_fan` and Alkaline's
`glass01` failed, as neither has a player start.

| Game | Maps | Warnings, which QuakeSpasm or Ironwail also give |
| --- | --- | --- |
| id1 | `start`, `e4m7`, `e3m5` | |
| Arcane Dimensions (`ad`) | `start`, `ad_tears`, `ad_sepulcher`, `ad_swampy` | sky texture size |
| Alkaline 1.2 (`alk1.2`) | `start`, `alk_central`, `alk_tellus`, `alk_chaos`, `alk_dismal`, `alk_pillars` | a zero-sized texture |
| Quoth (`quoth`) | `start`, `e1m1quoth`, `e1m2quoth` | |
| Hipnotic, Rogue | `start`, `hip1m3`, `hip2m3`; `start`, `r2m7`, `r2m4` | |
| Ter Shibboleth (`ter_shibboleth`) | `shib1` to `shib5` | |
| Copper (`copper`) | `start`, `e1m1` | |
| Rerelease | `start`, `e1m1`, `e4m7` | an outdated `.lit` for `e4m7` |

Alkaline's own client program draws its HUD.

**The rerelease's `ctf`, `mg3`, `hipnotic`, `rogue` and `dopa`** (11 December
2026): every map loads headless, a few of each in the browser, and their
messages come out localized. `mg3`'s `progs/ogre_rocket.md5anim` has more bones
than its mesh, so the older model is drawn, as in Ironwail.

**ctf in a room** (11 December 2026, headless clients on one machine): teams,
colours, flags, captures and the grapple work (the test moved players to the flags on
the server; they didn't run there). Two odd messages are id's own
QuakeC: every flag pickup says "the BLUE flag", and the welcome says you are on
the blue team before you have picked one. What prediction does with the grapple
is on [netplay](netplay.md).

**The rerelease's final endings** (December 2026, headless, each started by a script
and not by playing to it): id1's `end`, rogue's `r2m8`, dopa's `e5end`, mg1's `mgend`
and mg3's `boss` and `boss2` show the credits and then disconnect. `end` did the same in
Chromium. The original id1's `end` and rogue's `r2m8` stay on their text, as they
should. How the credits reach the page is on [server](server.md).

## Open issues

Still Quake's, whichever module runs:

- The touch overlay's fire and weapon buttons send Quake's impulses.
- A dedicated room takes up to 24 players (`players.max` in `icaro.json` may name 24), but
  LibreQuake's deathmatch maps have 8 to 12 `info_player_deathmatch` points, so more players
  than that telefrag each other on spawning (on `lqdm7`, 24 players left 11 dead). Give a
  game as many spawn points as it has players; [netplay](netplay.md#room-size) has the numbers.
- `svc_sellscreen` runs `help`, which only Quake's module has.
- The shared menu screens need Quake's box pictures and menu sounds.
- The temporary effects, the mission packs and the registered check.
- The room menu wants episodes, so Icaro's module has one, "All levels".
- `maps` leaves out maps of 32 KB or less, as QuakeSpasm does, so a game's small
  maps are missed.
- The launcher's words about Quake and LibreQuake come from the products a game
  registers (`src/platform/ports/products_port.ts`, `intro`), but a fork must edit
  its LibreQuake installer.

The portal game:

- Players only go through; objects stop at a portal ([server](server.md)).
- No sounds for firing or a failed shot, and no crosshair showing which portals
  are open, which would need a client program of its own
  ([QuakeC](quakec.md#portals)).
- The second portal is `+button3` (`+use`), which `autoexec.cfg` binds to the
  right mouse button and `q`. The touch overlay has no button for it and a
  gamepad no default bind; a WebXR grip sends `+use`.
- Not tested: refusing the sky, and the check for solid behind a world wall
  thinner than 8 units; the test room has neither. (unchecked)

Not tested:

- Third-party Copper and Quoth maps; any mod played past its first seconds;
  a rerelease ending reached by playing, in co-op or in a browser-hosted room.
  (unchecked)
- ctf flags, captures and the grapple in a browser-hosted room, and a flag carrier
  fragged by an enemy. (unchecked) Hosting, joining and picking a team work in such
  a room, and a dropped flag returns by itself (headless, after the carrier's
  `kill`; 21 December 2026).
- A player with LibreQuake lite joining a room on `start`, whose map differs from
  the full release's. (unchecked) Joining a room from the menu during a LibreQuake
  game works (desktop Chromium, 21 December 2026).

## Decisions

- A game stays in Quake's formats: QuakeC, BSP maps and Quake's fields. A
  Hexen II profile is not planned: it doesn't serve link-shared multiplayer web
  games (owner, 21 December 2026).
- Games are written in QuakeC. A TypeScript game API was built and removed in
  December 2026.
- A game module is part of the engine's build, not loaded from a pak.
- Someone else's game will be a folder of files and a settings file,
  `icaro.json`, joined to a finished engine build by a command. The packages, on
  npm and JSR, wait until a real second game has shaped the interface, and the
  guide for game makers returns with them. Each game runs its own lobby and relay
  ([shipping-a-game](../design/shipping-a-game.md)).

## Design notes

[rerelease-bots-nav](../design/rerelease-bots-nav.md), and
[shipping-a-game](../design/shipping-a-game.md), which is accepted and not
built.
