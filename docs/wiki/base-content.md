# Base content

Icaro's own free game data: enough to start, show the menus and HUD, and walk about in two
rooms, with no data from Quake. Games with more in them are on [games](games.md).

Quake's engine is free software and its game data isn't, so an engine built from its
source can't start without a copy of the game. LibreQuake is a free replacement for the
whole game, but a large download. Icaro is opened from a link, so it needs something that
starts at once. The base is a floor, not a game: no weapons and no monsters.

It comes as two paks, both built from sources in this repository:

- the **base pak** (`icaro/id1/pak0.pak`) is what a first visit plays. It may be at most
  2 MiB, and was 1,541 KB on 16 December 2026;
- the **engine pak** (`icaro/engine.pak`) has what Icaro's own menus need and Quake's data lacks,
  today one picture, and is there under every game.

## In the code

- `content/base/`: the sources: letters drawn as text (`fonts/`), sounds and rooms
  described in JSON (`sound/`, `maps/`), the rain (`particles/`), the server's QuakeC
  (`qc/`) and the HUD's (`csqc/`).
- `content/base/gen/`: the generators that turn them into Quake's formats.
  `tools/formats/` writes the files.
- `src/games/icaro/`: the game module that the pak's `icaro-module.txt` names.
- `content/base/tests/`.

## Licence

Icaro's own content is CC0-1.0 OR GPL-2.0-or-later, so it can be copied into a game with
no conditions. [content/LICENSE.md](../../content/LICENSE.md) lists what that covers, and
what it doesn't: the QuakeC that shares or follows id's, `progs.dat`, the palette, the
colormap, pictures of the Icaro mark and two of TrenchBroom's `.cfg` files. A new content
file is covered only once it is listed there, and only if nothing in it is someone
else's. The generators are engine code, under the GPL.

## How it's built

`deno task base-build` writes the paks to the data folder, and the development server
builds them in memory when a source changes. `deno task base-render <folder>` writes the
pictures, rooms and sounds as ordinary files to look at; never commit those.

The generators use only `+ - * /`, comparisons and whole-number hashing. `sin`, `sqrt` and
the like can differ between machines, and the pak must be the same everywhere.

The compiled `progs.dat` and `csprogs.dat` are committed next to their QuakeC, so that
nobody needs a compiler to build or test. After changing the QuakeC, run
`deno task base-qc` and commit each program with its `.sha256`; a test compares them.

The start map is compiled too, so `start.map`, `start.bsp` and `start.lit` are committed
together in `content/base/maps/`. To change it:

1. Copy `start.map` to a game's `maps/` folder, open it in TrenchBroom and edit it there
   ([trenchbroom](trenchbroom.md#make-a-map)). The folder in the repository takes no
   other files, and compiling leaves some.
2. Compile it with **Full**, and play it.
3. Copy the three files back, and in `content/base/maps/` run
   `shasum -a 256 start.map start.bsp start.lit > start.sha256`. A test compares them.

The launcher's backdrop is drawn from `start.bsp`, from where its `info_intermission` is
(`content/base/gen/launcher_art.js`, `CAMERA`), so a change to what is seen from there needs
the new hashes in `content/base/tests/launcher_art_test.js`, which its failure prints.

## Features

| Feature | Status | Notes |
| --- | --- | --- |
| Console, menus, sounds and QuakeC | done | standard Quake's pictures, not the mission packs' |
| A HUD drawn by client QuakeC, along the top of the screen | done | health, the clock and coins of a map that has them, the list of players, and the results; made to be copied ([quakec](quakec.md#making-a-hud)). Without its program, the health is a line of text |
| The start map: a course for one player or several, with two doors, a button, pads, a lift, a train and coins | done | `start`, made in TrenchBroom, and an example to copy ([trenchbroom](trenchbroom.md#a-course-with-checkpoints-and-a-finish)) |
| Day and night, with rain and thunder now and then, over the start map's yard | done | a day is 5 minutes. For other maps too: `env_day` and `env_weather` ([trenchbroom](trenchbroom.md#day-night-and-weather)) |
| A second room, `next` | done | a flat box for the tests. Nothing in the game leads to it, and its exit leads to `start` |
| Doors, buttons, lifts, trains, triggers, teleporters, switchable and animated lights, and their sounds, for maps made for the base | done | Quake's names and keys, and how they differ: [README](../../content/base/qc/README.md#the-map-entities). Not tried with two players in a browser (unchecked) |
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

## Decisions

- The palette is Quake's own, which John Carmack has said is in the public domain
  (`THIRD_PARTY.md`). Nothing else comes from Quake.
- The QuakeC uses Quake's own layout of globals and fields, so the base also runs with
  Quake's game module.
- Quake checks that `pak0.pak` is the original, and calls a game "modified" if it isn't.
  Icaro skips the check when the base folder's `pak0.pak` has an
  `icaro-module.txt`.

## Design notes

[base-content](../base-content.md): every file the engine looks for, and what happens
without it.
