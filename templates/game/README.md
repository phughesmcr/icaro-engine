# A starter game

The sources of a minimal game directory on Icaro's base (`GAMEDEV.md`): one
room, a player who can walk and jump, and a trigger that greets them. Copy it,
rename it, and make it yours. Its QuakeC is GPL-2.0-or-later, as `content/base/qc/`
is, and so is QuakeC you build on it; your own maps and art may keep the
licence you choose (`GAMEDEV.md`, "Licence").

| File             | What it holds                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `qc/progs.src`   | The QuakeC compile order: the base's `content/base/qc/` files by relative path, then `game.qc`             |
| `qc/game.qc`     | What the game adds: `light` (the map compiler's, removed once the map is lit) and `trigger_message` |
| `maps/start.map` | The map source (TrenchBroom's Quake format): a 512 × 512 room, four lights, a `trigger_message`    |
| `.gitignore`     | Keeps the built files out of git: `build/` and the map compiler's output beside the `.map`         |

`build/` is what goes in the pak: `progs.dat` and `maps/start.bsp`. Nothing
built is committed; the commands below make it.

## Make it yours

From the root of your fork, with `mygame` standing for your game's name (a
single folder name):

```bash
mkdir -p games
```

```bash
cp -R templates/game games/mygame
```

Keep it two folders below the root, as `templates/game` is: `progs.src` finds
`content/base/qc/` at `../../../content/base/qc/`. To change one of the base's files (say
`client.qc`), copy it into your `qc/` folder and point its line in `progs.src`
at the copy. Keep `defs.qc`'s system globals and fields as they are: the engine
reads them by offset and checks their CRC (`content/base/qc/README.md`).

## Build it

You need [FTEQCC](https://www.fteqcc.org/) and
[ericw-tools](https://github.com/ericwa/ericw-tools) (`qbsp`, `light`, and
`vis` for bigger maps). Call them by their full path if they aren't on your
`PATH`; on macOS, `vis` on the `PATH` is the system's own, not ericw-tools'.

The QuakeC, run inside `qc/` (FTEQCC writes the `progs.dat` that `progs.src`
names, `../build/progs.dat`):

```bash
mkdir -p games/mygame/build/maps
```

```bash
(cd games/mygame/qc && fteqcc -Tid -O1)
```

`-Tid` writes id's format, which the engine wants. A compiler downloaded for
macOS may need `chmod +x` first.

The map's textures are Icaro's own, in `icaro.wad` (`icaro_floor`,
`icaro_wall`, `trigger` and `skip`; GPL-2, like the base's other generated
art). Write it to `<data>/icaro/icaro.wad` (`<data>` is `$ICARO_DATA`, else
`~/.quake`) once, and again after updating Icaro:

```bash
deno task wad
```

The map, compiled beside its source and copied into `build/`. Its worldspawn's
`wad` key names `icaro.wad`, and `-wadpath` tells `qbsp` where to find it;
`qbsp` copies the textures into the `.bsp`, so the game needs no WAD:

```bash
qbsp -wadpath ~/.quake/icaro games/mygame/maps/start.map
```

```bash
light games/mygame/maps/start.bsp
```

```bash
cp games/mygame/maps/start.bsp games/mygame/build/maps/
```

Copy a `start.lit` too if `light` writes one (coloured lights do). To add
textures of your own, list your WAD after Icaro's in the `wad` key
(`icaro.wad;mygame.wad`) and give its folder to `qbsp` with a second `-wadpath`
(`qbsp` warns that `mygame.wad` isn't in the first folder, then finds it in
the second). Use one whose licence lets you ship it (LibreQuake's are
BSD-licensed), never id's.

## Pack it and play it

Pack `build/` into the game directory, `<data>/icaro/mygame/`:

```bash
deno task pak games/mygame/build ~/.quake/icaro/mygame/pak0.pak
```

Repack after each build: a file in the pak hides a loose file of the same
name. Then run the dev server and open the game:

```bash
deno task serve
```

```
http://127.0.0.1:8137/?base=icaro&game=mygame&map=start
```

The game's `maps/start.bsp` hides the base's, so `start` is your room. Walk
forward into the trigger to see its message. To check every map of the
game without a browser:

```bash
deno task dev-tour --base icaro --game mygame
```

The game has the menus and HUD of Icaro's own game module, which it gets from the
base. For Quake's, with its weapons and ammo, put `icaro-module.txt` in `build/`
with the one line `quake`, and pack again.

`GAMEDEV.md` has the rest: the agent API, multiplayer, and what can't be done
yet.
