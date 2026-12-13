# Base content

Icaro's own free content: enough to boot, show the menus and HUD and play in
two rooms without any Quake data. What it holds, how it is built and the
decisions behind it are in [base-content](../base-content.md).

## In the code

`content/base/` (generators in `content/base/gen/`, QuakeC in `content/base/qc/`, tests in
`content/base/tests/`) and the pak writers in `tools/formats/`.

## Features

| Feature | Status | Notes / PR |
| --- | --- | --- |
| Base pak: console, menus, HUD, sounds, QuakeC, two rooms | done | steps 1 to 10 |
| Engine pak, mounted under every game | done | #496 |
| The base as the launcher's first Play | done | #503; replaced step 11 |
| Quake's public-domain palette, without LibreQuake's licence text | done | #1032 |

## Projects

| Project | Status | Notes |
| --- | --- | --- |
| Hand-made art | later | generated for now |
| Steps, ledges and slopes in the rooms | later | |
| Move the 2D rendering benchmarks onto the base | later | undecided; it would change their numbers |

## What each step built

Moved here from [base-content](../base-content.md), whose "Steps" section is the plan. The step entries name the files where they were when each step was built.

Status (2026-12-03): steps 1 to 10 are built, and step 11 is replaced by the
intro design's step 4, which is built (**Done (#503)**). The maintainer's
decisions of 2026-12-02 and 2026-12-03 are below; the intro page and the engine
pak are designed in
[intro-design-2026-12.md](../design/intro-design-2026-12.md) (#482), and the
engine pak is built (its step 3, **Done (#496)**).

The base is one folder since #665: `tools/base/` is now `content/base/gen/`, the base's
tests are in `content/base/tests/` without their `base_` prefix, and the pak, WAD, WAV,
PNG and BSP writers are in `tools/formats/`. `game_data.ts` is in `src/platform/deno/`
(#666). The step entries below name the files where they were when each step was
built.

- **Step 1 Done (#438)** (builder and the core files): `tools/base/` writes a
  deterministic pak from `content/base/` (LibreQuake's palette and licence, `quake.rc`,
  a generated colormap) with `deno task base-build` into
  `<data>/icaro/id1/pak0.pak`, 19 KB of the 2 MiB budget. `game_files.ts` pinned its
  SHA-256 and exempted it from the modified check (since #450 the exemption is
  by the marker file `icaro-base.txt` and the pin is gone).
- **Step 2 Done (#439)** (console and 2D): Icaro's own 8x8 glyphs as text
  bitmaps (`content/base/fonts/small.glyphs`, `content/base/gen/glyphs.js`), generated
  `conchars`, `conback`, `backtile`, `disc`, `net` and `turtle`, and a WAD2
  writer (`tools/formats/wad.js`) that puts `gfx.wad` and `gfx/conback.lmp` into
  the pak: 104 KB of the 2 MiB budget. `deno task base-render <folder>` renders
  them to PNG. A headless client boots on the base alone; the only boot-time
  lumps still missing are the HUD's (`sbarInit`, step 3), which
  `content/base/tests/boot_test.js` lists by name.
- **Step 3 Done (#442)** (menus and HUD): the base holds every tier-2 picture:
  the menu pics (`ttl_*`, `mainmenu`, `sp_menu`, `mp_menu`, `menudot1`–`6`,
  `qplaque`, `bigbox`, `menuplyr` drawn in the shirt and pants colour ranges,
  the `box_*` tiles), `loading`, `pause`, the intermission pics, six help pages
  (`help0`–`5`), and every `gfx.wad` lump `sbarInit` loads for standard Quake
  (bars, digits, weapon sets, ammo, armour, keys, powerups, sigils, faces). The
  art is Icaro's own and generated
  (`tools/base/{bigfont,icons,hud,menus,help}.js`); the "large font" is not a
  lump, it is the console font's glyphs scaled and baked into the pics. The
  `-rogue`/`-hipnotic` lumps and a Continue row are left out. The pak is 690,360
  bytes of the 2 MiB budget. `content/base/tests/boot_test.js` expects nothing missing,
  and `content/base/tests/menus_test.js` covers every tier-2 picture name and size.
- **Step 4 Done (#443)** (sounds): the 13 sounds that tiers 1 to 3 name outside
  the progs: `misc/talk`, `misc/menu1`–`3`, the looping `ambience/water1` and
  `wind2` (each with a `cue` chunk), and the temporary entities'
  `weapons/ric1`–`3`, `tink1`, `r_exp3`, `wizard/hit` and `hknight/hit`. A small
  synthesiser (`content/base/gen/synth.js`: tones, noise, envelopes, filters) renders
  each from a JSON description in `content/base/sound/`, and `tools/formats/wav.js` writes
  the 11,025 Hz mono 8-bit WAV. The sounds the progs precache, among them the
  two `sv_phys.ts` plays for Quake (`misc/h2ohit1`, `demon/dland2`), are step 6's;
  the draft's "about 17" did not list its sounds, so the extra four are unknown.
  The pak is 758,544 bytes (68 KB of it sounds).
  `deno task base-render
  <folder>` also writes the clips as `.wav` files.
  `content/base/tests/sounds_test.js` reads the sound names from the engine's sources
  and each clip through `getWavInfo`, and `content/base/tests/boot_test.js` finds each
  through the booted engine's search path.
- **Step 5 Done (#445)** (maps): `maps/start.bsp` (512×512×256, the start room,
  with `info_player_start` and a `trigger_changelevel` brush model to `next`)
  and `maps/next.bsp` (384×384×192, the second room, no exit).
  `content/base/gen/room.js` builds a closed axis-aligned BSP29 room from a JSON
  description in `content/base/maps/` (six planes and nodes, a solid and an empty leaf,
  faces tiled at 128 units, two generated 64×64 textures with four mips from
  `content/base/gen/maptex.js`, a falloff lightmap, no vis, clip nodes for hulls 1 and
  2). `synthetic_bsp.js` moved into `tools/formats/` (and grew
  optional planes, texinfos, texture pixels, entities and models). The pak is
  797,776 bytes (39 KB of it maps). `deno task base-render <folder>` also writes
  the textures' mips (`maptex.png`) and a top-down sketch of each room.
  `content/base/tests/maps_test.js` loads both maps with a stub game's progs: the player
  spawns inside, stands on the floor, is stopped by every wall, floor and
  ceiling in hulls 0 to 2, and the changelevel trigger touches.
- **Step 6 Done (#450)** (`progs.dat` and `player.mdl`): `content/base/qc/` is Icaro's
  own QuakeC (a player who walks, jumps and changes map, no weapons or monsters;
  `defs.qc` follows id's system layout, header CRC 5927), compiled at build time
  by whatever compiler is at hand (`$FTEQCC`, else `<data>/fteqcc`), with no
  committed binary and no pinned compiler or pak hash. `content/base/gen/qc.js`
  compiles it in a temporary copy, `deno task base-build` packs the result as
  `progs.dat` (and fails without a compiler), and `content/base/tests/qc_test.js` and
  `content/base/tests/play_test.js` (then `deno task base-test`, run by `deno task ci`)
  load it and play `map start` on the base alone: spawn, stand, walk, jump and
  `next` through the trigger. They ignore themselves without a compiler or
  `--allow-run`, as under `deno task test`; the map tests keep the stub game's
  progs. `game_files.ts` exempts the pak from the modified check by the marker file
  `icaro-base.txt`, and `src/core/sha256.ts` is gone. `content/base/gen/player_mdl.js`
  generates `progs/player.mdl` (a winged pilot, 216 vertices, 108 triangles,
  `stand` and `air` frames, a 128×96 skin in the shirt and trousers colour
  ranges, 18,480 bytes), and `deno task base-render` also writes its skin and
  views. Left: a compiler for CI, the `misc/h2ohit1` and `demon/dland2` sounds,
  an intermission screen, and the `?base=` wiring (step 7). **Since #481** the
  compiled `progs.dat` is committed beside its sources (`content/base/qc/progs.dat`,
  with the sources' hash in `content/base/qc/progs.sha256`) and recompiled by
  `deno task base-qc`. `deno task base-build`, the dev server and the tests take
  the committed file; `content/base/tests/qc_test.js` and `content/base/tests/play_test.js` run
  under `deno task test`, so in CI, and `deno task base-test` is gone. No
  compiler for CI is needed any more. Steps 9 and 10 (shipping the pak and the
  smoke run) are below.
- **Step 7 Done (#457)** (wiring): `?base=icaro` (`url_config.ts`), the Vite dev
  server's in-memory build of `/static/icaro/id1/pak0.pak`
  (`content/base/gen/dev_pak.js`, rebuilt when `content/base/` changes), `GD_ICARO_DIR`,
  `GD_BASE_PAK` and `GD_BASE_MAPS` in `src/platform/deno/game_data.ts`, `-base icaro` for
  the agent MCP server, and `TD_MountBase` in `tests/support/test_data.ts`.
  `client-build` and `sw.js` don't ship the pak yet (step 9),
  and the intro page has no setting for it (step 11). **Since #481** the dev
  server's in-memory pak has the committed `progs.dat`, so `?base=icaro` runs
  `map start` with no compiler. **Since #488** the client and `sw.js` ship it
  (step 9). The Electron host that also shipped it is archived
  ([desktop](../archive/desktop.md)).
- **Step 8 Done (#484, #487, #500)** (tests onto the base). The headless-host
  tests that need nothing of LibreQuake's run on the base, written to a
  temporary folder by `TD_WithBasePak` (`tests/support/test_data.ts`):
  `headless_client`, `headless_record`, `headless_game_dirs`, `max_msglen`,
  `stufftext_trust` and `url_config`. So do the tests that mount a pak
  themselves and need nothing of LibreQuake's: `conback_version`,
  `gl_texturemode` and `stub_game` (which no longer skips
  without LibreQuake). `protocol_icaro` (its data tests parse LibreQuake's
  `demo1.dem` and `demo3.dem`; the base has no demo), `dedicated_model_load` (it
  asserts warp polygons; the base's rooms have no water), `loose_cfg_exec` (its
  data test is about LibreQuake's own cfg files) and `server_lobby` (it already
  runs with no data folder) stay as they are. The last eight followed.
  `autosave`, `changelevel_missing_map`, `guest_powers`, `host_cheat_args`,
  `host_cmd_ironwail_fixes` and `trust_flags` run on the base.
  `pr_precache_lazy_pak` needs no game data: its brush model over 32k is a room
  it builds with `content/base/gen/room.js` (the base's own maps are about 20 KB).
  `sv_engine_fixes` needs no data but for one test, "LibreQuake's pak0.pak is
  not id1's (com_modified)", which stays on LibreQuake and is ignored without
  it: it is about that pak's own directory, and the base's pak is exempt from
  the check by its marker file.
- **Step 9 Done (#488)** (shipping), widened by
  [intro-design-2026-12.md](../design/intro-design-2026-12.md)'s step 1:
  `client-build` ships the base pak at `static/icaro/id1/pak0.pak`, compressed
  under the Worker's local server; `sw.js` keeps it for offline play. The
  Electron host that also served the built client is archived
  ([desktop](../archive/desktop.md)).
- **Step 10 Done (#493)** (smoke), which
  [intro-design-2026-12.md](../design/intro-design-2026-12.md) keeps as its
  step 2: `deno task smoke` first plays the base from the built client on both
  backends and reloads it with the server stopped, with no LibreQuake needed.
- **Step 11 replaced** by
  [intro-design-2026-12.md](../design/intro-design-2026-12.md)'s step 4, the
  launcher, **Done (#503)**.

## Design notes

- Generators in `content/base/gen/` and the writers they use in `tools/formats/` use only `+ - * /`, comparisons and integer hashing (no `sin`, `pow`, `sqrt`), so they give the same bytes on every platform.


[base-content](../base-content.md);
[intro-design](../design/intro-design-2026-12.md), the engine pak.
