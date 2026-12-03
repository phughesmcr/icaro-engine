- `base-content.md`, status line and steps (step 6): `progs.dat` and
  `progs/player.mdl` are built, and the two decisions of 2026-12-03 are recorded
  (the QuakeC route with a committed `progs.dat`; the name and layout `icaro`,
  `icaro/id1/pak0.pak`, `?base=icaro`). `base/qc/` is Icaro's own QuakeC (a
  player who walks, jumps and changes map, no weapons or monsters; `defs.qc`
  follows id's system layout, header CRC 5927), compiled with FTEQCC (Mar 28
  2022, `-Tid -O1`) into the committed `base/progs.dat` (8,546 bytes), which the
  builder packs as it is. `tools/base/qc.js` finds and compiles with the
  compiler (pinned by SHA-256); `deno task base-qc` regenerates the binary and
  `deno task base-qc-test` (in `deno task ci`) recompiles it and compares bytes,
  skipping without a compiler. `tests/base_qc_test.js` also always loads the
  committed binary through the engine's loader. `tools/base/player_mdl.js`
  generates `progs/player.mdl` (a winged pilot, 216 vertices, 108 triangles,
  `stand` and `air` frames, a 128×96 skin in the shirt and trousers colour
  ranges, 18,480 bytes). `tests/base_maps_test.js` now runs the base's own progs
  and the changelevel trigger; `tests/base_play_test.js` runs `map start` on the
  base alone: spawn, stand, walk, jump, and `next` through the trigger. The pak
  is 824,930 bytes of the 2 MiB budget. `deno task base-render` also writes the
  model's skin and views. A pinned Linux FTEQCC for CI, the `misc/h2ohit1` and
  `demon/dland2` sounds and an intermission screen are left; so is the `?base=`
  wiring (step 7).
