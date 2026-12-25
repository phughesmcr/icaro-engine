# Base content

Icaro's own free game data: enough to start, show the menus and HUD, and walk about in two
rooms, with no data from Quake. Games with more in them are on [games](games.md).

Quake's engine is free software and its game data isn't, so an engine built from its
source can't start without a copy of the game. LibreQuake is a free replacement for the
whole game, but a large download. Icaro is opened from a link, so it needs something that
starts at once. The base is a floor, not a game: no weapons and no monsters.

It comes as two paks, both built from sources in this repository:

- the **base pak** (`icaro/icaro/pak0.pak`, in a game directory of its own, `icaro`,
  with no `id1` below it) is what a first visit plays. It may be at most
  2 MiB, and was 1,541 KB on 16 December 2026;
- the **engine pak** (`icaro/engine.pak`) has what Icaro's own menus need and Quake's data lacks,
  today one picture, LibreQuake's Continue row, and is there under every game.

## In the code

- `content/base/`: the sources: letters drawn as text (`fonts/`), sounds and rooms
  described in JSON (`sound/`, `maps/`), the rain (`particles/`), the server's QuakeC
  (`qc/`) and the HUD's (`csqc/`).
- `content/base/gen/`: the generators that turn them into Quake's formats.
  `tools/formats/` writes the files.
- `src/games/icaro/`: the game module that the pak's `icaro-module.txt` names.
- `content/base/tests/`. They check the files the engine and Quake's game module
  look for in three tiers: **tier 1** to boot and show the console (the palette,
  colormap, `gfx.wad`, `conchars`, `conback`, `quake.rc` and three sounds), **tier 2** for the menus
  and HUD, and **tier 3** to run a map (`progs.dat`, `progs/player.mdl`, the maps
  and the temporary entities' sounds). A missing `gfx.wad` is fatal on a host with a client (the client port's
  `loadWad`, `src/host/client_port.ts`, made in `src/wire/client_setup.ts`), as in Quake.

## How it's built

`deno task base-build` writes the paks to the data folder, and the development server
builds them in memory when a source changes. `deno task base-render <folder>` writes the
pictures, rooms and sounds as ordinary files to look at; never commit those.

The generators use only `+ - * /`, comparisons and whole-number hashing. `sin`, `sqrt` and
the like can differ between machines, and the pak must be the same everywhere.

The compiled `progs.dat` and `csprogs.dat` are committed next to their QuakeC, so that
nobody needs a compiler to build or test. After changing the QuakeC, run
`deno task base-qc` and commit each program with its `.sha256`; a test compares them.
The same task compiles the portal game's `progs.dat` (`content/portal/`, on
[games](games.md#the-portal-game)), which is the base's QuakeC and its own, so a
change to the base's QuakeC recompiles it too.

The start map is compiled too, so `start.map`, `start.bsp` and `start.lit` are committed
together in `content/base/maps/`. To change it:

1. Copy `start.map` to a game's `maps/` folder, open it in TrenchBroom and edit it there
   ([trenchbroom](trenchbroom.md#make-a-map)). The folder in the repository takes no
   other files, and compiling leaves some.
2. Compile it with **Full**, and play it.
3. Copy the three files back, and in `content/base/maps/` run
   `shasum -a 256 start.map start.bsp start.lit > start.sha256`. A test compares them.

The launcher's backdrop is drawn from `start.bsp`, from beside where Play starts
(`content/base/gen/launcher_art.ts`, `CAMERA`), so a change to what is seen from there needs
the new hashes in `content/base/tests/launcher_art_test.js`, which its failure prints.

## Features

| Feature | Status | Notes |
| --- | --- | --- |
| Console, menus, sounds and QuakeC | done | standard Quake's pictures, not the mission packs' |
| A HUD drawn by client QuakeC, along the top of the screen | done | health, the clock and coins of a map that has them, the list of players, and the results; made to be copied ([quakec](quakec.md#making-a-hud)). Without its program, the health is a line of text |
| The start map: a course for one player or several, with two doors, a button, pads, a lift, a train and coins | done | `start`, where the web page's Play begins ([web](web.md#how-a-launch-works)); made in TrenchBroom, and an example to copy ([trenchbroom](trenchbroom.md#a-course-with-checkpoints-and-a-finish)) |
| Day and night, with rain and thunder now and then, over the start map's yard | done | a day is 5 minutes. For other maps too: `env_day` and `env_weather` ([trenchbroom](trenchbroom.md#day-night-and-weather)) |
| A second room, `next` | done | a flat box for the tests. Nothing in the game leads to it, and its exit leads to `start` |
| Doors, buttons, lifts, trains, triggers, teleporters, switchable and animated lights, and their sounds, for maps made for the base | done | Quake's names and keys, and how they differ: [README](../../content/base/qc/README.md#the-map-entities). With two players in a browser (21 December 2026), one saw the doors, button, lift, train, pads and jump pad of `start` work, and a teleporter and switched light on a changed copy of it, with door, train and button sounds. Not tried there: a flickering light, `trigger_once` and `trigger_multiple` (unchecked) |
| Checkpoints, a clock, a finish with results, pickups, and pads that players stand on together, for maps made for the base | done | Icaro's own entities ([trenchbroom](trenchbroom.md#a-course-with-checkpoints-and-a-finish)) |
| Textures for maps made for the base: two looks, door, button, metal, light panel, liquids, a sky and tool textures | done | in `icaro.wad` (`deno task wad`), not in the paks ([trenchbroom](trenchbroom.md#textures)). Slime and lava don't hurt |
| What a first visit plays, also offline | done | |
| The engine pak, under every game | done | |
| The tests that don't need Quake's gameplay run on it | done | the others need LibreQuake |

## In flight and planned

- Planned: art made by hand; today's is generated.
- Not decided: running the benchmarks of 2D drawing on the base. It would change their
  numbers.

## Open issues

- Nothing needs a key, hurts or can be shot, and Quake's entities for that are missing,
  as are its secrets, torches and most `ambient_` sounds. A Quake map that uses those
  loses them here.
- The base has no sounds for hitting water or landing hard. A
  `trigger_changelevel` changes the level at once, with no results: those are for a
  `trigger_finish`.
- No laps, best times or teams.
- The suns of `env_day` fade into each other and don't move, so shadows don't either, and
  the sky keeps its stars by day. There is no snow.
- The title camera of the base's `start` map borrows the hidden player's own body in
  its client-program view, and a mod can't override that. It should move to a camera
  of its own (21 December 2026).

## Decisions

- The palette is Quake's own, which John Carmack has said is in the public domain
  (`THIRD_PARTY.md`). Nothing else comes from Quake.
- The QuakeC uses Quake's own layout of globals and fields, so the base also runs with
  Quake's game module.
- Quake checks that `pak0.pak` is the original, and calls a game "modified" if it isn't.
  Icaro skips the check when the base folder's `pak0.pak` has an
  `icaro-module.txt`.
- The base is a game directory of its own, `icaro`, not `id1` (18 December 2026):
  the pak is `icaro/icaro/pak0.pak`, so a mod over it is `icaro/<mod>/`, and
  `icaro/engine.pak` sits beside it in no game directory. The saved keys with no
  directory in their name (`icaro_config`, `icaro_save_<slot>`) are the base's.
  `icaro` is a reserved game directory name (`COM_RESERVED_GAMEDIRS`).
- The base pak may be at most 2 MiB uncompressed, and a test holds it to that.
- The compiled `progs.dat` is committed rather than built, so CI, the dev server
  and a deploy need no QuakeC compiler. No compiler version is pinned, so neither
  is the pak's size or hash. The pak writer sorts its entries and writes no
  timestamps, so the same sources give the same bytes.
- Icaro's two paks may be deployed publicly, unlike id's or any commercial pak;
  `tools/client-build/build.js` allows exactly their paths (and a fork's own game
  directory's).
- Art is generated for now, and no third-party font is used.
