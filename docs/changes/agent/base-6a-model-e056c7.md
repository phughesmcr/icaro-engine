- `base-content.md`, status line and steps (step 6, first half): the base's
  `progs/player.mdl` is built. `tools/base/player_mdl.js` generates it (a
  low-poly winged pilot, 216 vertices, 108 triangles, `stand` and `air` frames,
  a 128×96 skin in the shirt 16–31 and trousers 96–111 colour ranges, 18,480
  bytes; only `+ - * /`, so the pak's hash holds on every platform) and
  `mdlview.js` reads it back for `tests/base_player_mdl_test.js` (format,
  winding, the engine's alias loader) and `deno task base-render`, which writes
  `player-skin.png` and `player-views.png`. The pak is 816,320 bytes of the 2
  MiB budget. The QuakeC and `progs.dat` that use the model are the second half
  (step 6).
