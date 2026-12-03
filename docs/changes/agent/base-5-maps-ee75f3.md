- `base-content.md`, status line and steps (step 5): maps are built. The base
  now holds `maps/start.bsp` (512×512×256, the start room, with
  `info_player_start` and a `trigger_changelevel` brush model to `next`) and
  `maps/next.bsp` (384×384×192, the second room, no exit). They are Icaro's own:
  `tools/base/room.js` builds a closed axis-aligned BSP29 room from a JSON
  description in `base/maps/` (six planes and nodes, a solid and an empty leaf,
  faces tiled at 128 units, two generated 64×64 textures with four mips from
  `tools/base/maptex.js`, a falloff lightmap, no vis, clip nodes for hulls 1 and
  2). `tests/synthetic_bsp.js` moved to `tools/base/synthetic_bsp.js` (and grew
  optional planes, texinfos, texture pixels, entities and models). The pak is
  797,776 bytes of the 2 MiB budget (39 KB of it maps).
  `deno task base-render <folder>` now also writes the textures' mips
  (`maptex.png`) and a top-down sketch of each room. `tests/base_maps_test.js`
  loads both maps with a stub game's progs: the player spawns inside, stands on
  the floor, is stopped by every wall, floor and ceiling in hulls 0 to 2, and
  the changelevel trigger touches. The `progs.dat`, `player.mdl` and `?base=`
  wiring (steps 6 and 7) are left.
