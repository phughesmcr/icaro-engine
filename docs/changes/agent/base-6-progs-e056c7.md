- `base-content.md`, status line and steps (step 6): the base's game and model
  are built, and the two decisions of 2026-12-03 are recorded: the QuakeC is
  compiled at build time by whatever compiler is at hand (`$FTEQCC`, else
  `<data>/fteqcc`) with no committed binary and no pinned compiler or pak hash,
  and the name and layout are `icaro`, `icaro/id1/pak0.pak`, `?base=icaro`. Step
  1's note that `pak.ts` pins the pak's SHA-256 no longer holds: `pak.ts`
  exempts the pak from the modified check by the marker file `icaro-base.txt` in
  it, and `src/core/sha256.ts` is gone. `base/qc/` is Icaro's own QuakeC (a
  player who walks, jumps and changes map, no weapons or monsters; `defs.qc`
  follows id's system layout, header CRC 5927). `tools/base/qc.js` compiles it
  in a temporary copy, `deno task base-build` packs the result as `progs.dat`
  (and fails without a compiler), and `tests/base_qc_test.js` and
  `tests/base_play_test.js` (`deno task base-test`, run by `deno task ci`) load
  it and play `map start` on the base alone: spawn, stand, walk, jump and `next`
  through the trigger. They ignore themselves without a compiler or
  `--allow-run`, as under `deno task test`; the map tests keep the stub game's
  progs. `tools/base/player_mdl.js` generates `progs/player.mdl` (a winged
  pilot, 216 vertices, 108 triangles, `stand` and `air` frames, a 128×96 skin in
  the shirt and trousers colour ranges, 18,480 bytes). `deno task base-render`
  also writes the model's skin and views. A compiler for CI, the `misc/h2ohit1`
  and `demon/dland2` sounds and an intermission screen are left; so is the
  `?base=` wiring (step 7).
