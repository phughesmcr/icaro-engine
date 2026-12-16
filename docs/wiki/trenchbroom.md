# TrenchBroom

[TrenchBroom](https://trenchbroom.github.io/) is the recommended editor for
Icaro maps, with [ericw-tools](https://github.com/ericwa/ericw-tools) to compile
them. `content/trenchbroom/Icaro/` is its game configuration: a starter room,
the base game's entities (`Icaro.fgd`) and two compile profiles.

## Set up

1. Write Icaro's paks and its textures into the data folder (`~/.quake`, or
   `$ICARO_DATA`):

   ```bash
   deno task base-build && deno task wad
   ```

2. Copy `content/trenchbroom/Icaro/` into the `games` folder of TrenchBroom's
   user data, and restart TrenchBroom:

   | System | Folder |
   | --- | --- |
   | macOS | `~/Library/Application Support/TrenchBroom/games/` |
   | Windows | `%APPDATA%\TrenchBroom\games\` |
   | Linux | `~/.TrenchBroom/games/` |

3. In TrenchBroom's preferences, under Games, choose Icaro. Set its game path to
   `<data folder>/icaro`, and the paths of `qbsp`, `vis` and `light`.

## Make a map

1. Create a map for the game Icaro and save it as
   `<data folder>/icaro/<game>/maps/<map>.map`. `<game>` is your game's folder;
   the compiled map is written beside the `.map`, where the dev server finds it.
2. Run > Compile Map: **Quick** while you work, **Full** (adds `vis` and smoother
   light) before you share it. A leak doesn't stop the compile, so look for
   `LEAK` in its output.
3. Run `deno task serve` and open
   `http://127.0.0.1:8137/?base=icaro&game=<game>&map=<map>`. After each compile,
   reload the page.

`<game>/maps/*.bsp` hides a map of the same name in the game's paks.

## Your own textures and entities

- Textures: add your WAD to the map after `icaro.wad`. `qbsp` copies what the map
  uses into the `.bsp`. Put the WAD in `<data folder>/icaro/`, or add its folder
  to the profile's `qbsp` task with another `-wadpath`.
- Entities: `Icaro.fgd` lists what `content/base/qc/` spawns, and a test fails when
  it offers one that has no spawn function. A game with its own QuakeC loads its
  own `.fgd` in the map's entity browser.

## Open issues

- TrenchBroom's Launch button starts programs, not web pages, so the page is
  opened by hand.
- The setup is checked on macOS only, with TrenchBroom 2026.2 and ericw-tools
  2.0.0-alpha11.
