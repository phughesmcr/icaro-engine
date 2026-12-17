# Licence of Icaro's content

Icaro's own content is offered under **CC0-1.0 OR GPL-2.0-or-later**, at your
choice: [CC0 1.0](CC0-1.0.txt), which lets you copy, change and ship it with no
conditions, or the GNU GPL, version 2 ([LICENSE](../LICENSE)) or later. CC0
grants no patent or trademark rights.

Only what is listed here is covered. Everything else in this folder, like the
engine, stays under the GPL or the terms named below.

## Covered

The files here, and what Icaro's generators make from them:

- **HUD**: `base/csqc/` (`defs.qc`, `hud.qc`, `progs.src`, `csprogs.dat`).
- **Server QuakeC, part**: `base/qc/world.qc`, `run.qc`, `pads.qc`, `sky.qc`
  and `progs.src`.
- **Maps**: `base/maps/`, and the maps built from its JSON files.
- **Sounds**: `base/sound/*.json` and the WAVs made from them.
- **Font, menu lettering, start-up script**: `base/fonts/small.glyphs`,
  `base/engine/menu/continue.txt`, `base/quake.rc`.
- **Generated art**: the pictures, fonts and models in the base and engine paks,
  except those below.
- **Textures**: Icaro's map textures, in `icaro.wad` (`deno task wad`) and
  inside maps compiled with it.
- **TrenchBroom**: `trenchbroom/Icaro/Icaro.fgd` and `initial.map`.

The code that generates the art (`base/gen/`, `tools/`) and the tests
(`base/tests/`) are engine code, under the GPL. What the generators write is
content, as above.

## Not covered

| What | Terms | Why |
| --- | --- | --- |
| `base/qc/defs.qc` | GPL-2.0-or-later | Declares the engine's interface as id Software's `defs.qc` does |
| `base/qc/client.qc`, `targets.qc`, `movers.qc`, `triggers.qc` | GPL-2.0-or-later | Parts follow id's QuakeC |
| `base/qc/progs.dat` | GPL-2.0-or-later | Compiled from the files above and the covered ones |
| `trenchbroom/Icaro/GameConfig.cfg`, `CompilationProfiles.cfg` | Unchanged; origin not confirmed | Much the same as TrenchBroom's Quake files (GPL-3.0) |
| `base/particles/weather.cfg` | [LICENSE](../LICENSE) | May follow FTE's `high.cfg` particle configuration |
| `base/gfx/palette.lmp` | Public domain | Quake's palette ([THIRD_PARTY.md](../THIRD_PARTY.md)) |
| `gfx/colormap.lmp` in the base pak | [LICENSE](../LICENSE) | Same bytes as LibreQuake's colormap |
| Any picture that shows the Icaro mark, at present: `gfx/conback.lmp` and `gfx/qplaque.lmp` in the base pak, `sb_sigil1` to `sb_sigil4` in its `gfx.wad`, `trenchbroom/Icaro/Icon.png` | [LICENSE](../LICENSE) | The mark is Icaro's logo |
