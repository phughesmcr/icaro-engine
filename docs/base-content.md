# Icaro's own base content

Status (2026-12-02, `dev` at `86bddc9`): design only. Nothing here is built; the
maintainer decides the open questions at the end before step 1 starts.

Icaro runs no game without someone else's data today. The tests, benchmarks,
servers and browser smoke test need LibreQuake (`deno task fetch-data`, 116 MB
zip), and the browser needs LibreQuake or a player's own id1 paks before it
shows anything past the intro page. This doc designs a small basedir of Icaro's
own, built from sources in this repository, so that the engine boots, shows its
console, menus and HUD, loads a map and runs the tests that don't depend on
Quake's gameplay, with no LibreQuake or id data present.

The base is a floor, not a game: one or two rooms, no monsters, no weapons. It
targets the Quake game module (`src/games/quake/`), the only one there is, so it
uses Quake's file formats, palette and `progs.dat` header CRC, and Quake content
(LibreQuake, id1, mods) keeps working on the engine unchanged.

## What the engine loads, and what happens when it's missing

Read from the code at `86bddc9`; the "Fails how" column is from reading, not
from running the engine without each file, except where it says so.

### Tier 1: boot, console

| File                                 | Loaded by                                                                  | Fails how                                                                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gfx/pop.lmp`                        | `COM_CheckRegistered` (`src/core/common.ts`), from `COM_Init` in Host_Init | **Fatal** once any pak other than id's own `pak0.pak` is mounted: `COM_LoadPackDirectory` (`pak.ts`) sets `com_modified`, and without `pop.lmp` the check calls `Sys_Error`. See below.    |
| `gfx/palette.lmp` (768 bytes)        | `Host_Init` (`host.ts`)                                                    | Warns. In the browser `VID_Init` and `Draw_Init` then have no palette; what that draws was not tried.                                                                                      |
| `gfx/colormap.lmp`                   | `Host_Init`                                                                | Warns. Needed for lit alias models and the player colour translation.                                                                                                                      |
| `gfx.wad`                            | `loadWad` (`client/cl_host.ts`), client hosts only                         | Warns, then **fatal** in a client with a palette: `Draw_Init` looks up `conchars` and `W_GetLumpinfo` (`wad.ts`) calls `Sys_Error` for a missing lump. Hosts with no client never load it. |
| `conchars` lump (128×128)            | `Draw_Init` (`gl_draw.ts`)                                                 | **Fatal**, as above.                                                                                                                                                                       |
| `gfx/conback.lmp` (320×200)          | `Draw_Init`                                                                | Warns ("Couldn't load gfx/conback.lmp"); the console has no background.                                                                                                                    |
| `disc`, `backtile` lumps             | `Draw_Init`                                                                | Warns; `Draw_Pic` skips a null pic.                                                                                                                                                        |
| `quake.rc`                           | `Host_Init` (`exec quake.rc`)                                              | Not tried. `exec` prints that it can't find it, and then nothing runs `default.cfg`, so no keys are bound but the WASD set `Host_Init` adds.                                               |
| `default.cfg`                        | `exec default.cfg` in `quake.rc`                                           | Optional: `Cmd_Exec_f` (`cmd.ts`) falls back to the game module's embedded copy (`src/games/quake/default_cfg.ts`, QuakeSpasm's, as Ironwail does).                                        |
| `sound/misc/talk.wav`                | `console.ts`                                                               | Warns ("Couldn't load", `snd_mem.ts`) when first played.                                                                                                                                   |
| `sound/ambience/water1.wav`, `wind2` | `S_Init` (`snd_dma.ts`)                                                    | Warns. Ambient sounds loop, so a replacement needs a `cue` chunk (`GetWavinfo`).                                                                                                           |

`pop.lmp` is the one surprise. id's engine treats any pak it doesn't recognise
as a modified game that needs the registered version, and this port keeps that.
LibreQuake carries a `pop.lmp` (GPL-2) in its `pak1.pak` for this reason, and
`server/Dockerfile` keeps that pak for the same one; the browser's LibreQuake
runs from loose files, which never set `com_modified`. The file is the 256 bytes
of the `pop[]` table already in `src/core/common.ts` (GPL-2, from id's
`common.c`), written big-endian, so the base can generate it rather than copy
it. The cost: the `registered` cvar becomes 1, as it does with LibreQuake's
paks. The alternative, an engine deviation that skips the check for Icaro's own
pak, is open question 7.

### Tier 2: menus and HUD

All of these warn and draw nothing when missing (`Draw_PicFromWad` and
`Draw_CachePic` return null; `Draw_Pic`, `M_DrawPic` and `M_DrawTransPic` skip
null). The base ships all of them so that nothing is missing and a test can say
so.

- **Menus** (`src/games/quake/menu.ts`, loose `gfx/*.lmp`): `ttl_main`,
  `mainmenu`, `menudot1`–`6`, `qplaque`, `ttl_sgl`, `sp_menu`, `p_load`,
  `p_save`, `p_multi`, `mp_menu`, `p_option`, `ttl_cstm`, `bigbox`, `menuplyr`
  (translated by the player colour ranges), `box_tl`/`tm`/`tr`/`ml`/`mm`/`mm2`/
  `mr`/`bl`/`bm`/`br`, `help0`–`5`. Icaro's Continue row (`mainmenu_ext.lmp`)
  already comes from `static/mainmenu.png` (`engine_start.js`).
- **Screen** (`client/gl_screen.ts`): `gfx/loading.lmp`, `gfx/pause.lmp`, and
  the `net` and `turtle` lumps.
- **HUD** (`src/games/quake/sbar.ts`, `gfx.wad` lumps): `sbar`, `ibar`,
  `scorebar`, `num_0`–`9`, `num_minus`, `num_colon`, `num_slash`, `anum_*`,
  `inv_*` and `inv2_*` (seven weapons each), `inva1`–`5_*` (the flashing
  pickups), `sb_shells`, `sb_nails`, `sb_rocket`, `sb_cells`, `sb_armor1`–`3`,
  `sb_key1`–`2`, `sb_invis`, `sb_invuln`, `sb_suit`, `sb_quad`, `sb_sigil1`–`4`,
  `face1`–`5`, `face_p1`–`p5`, `face_invis`, `face_invul2`, `face_inv2`,
  `face_quad`, `disc`. The `r_*`, `inv*_laser`, `inv*_mjolnir`, `*_prox*` and
  `sb_eshld` lumps load only for `-rogue` or `-hipnotic` and are left out.
- **Intermission** (`sbar.ts`): `gfx/complete.lmp`, `inter.lmp`, `ranking.lmp`,
  `finale.lmp`.
- **Menu sounds** (`menu.ts`): `misc/menu1.wav`, `menu2.wav`, `menu3.wav`.

### Tier 3: run a map

| File                                                                                                 | Loaded by                                     | Fails how                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `progs.dat`                                                                                          | `SV_SpawnServer` (`server/sv_main.ts`)        | **Fatal** (`PR_LoadProgs`, `pr_edict.ts`). Its header CRC must be the game module's (`GameModule.progs.headerCrc`, Quake's `PROGHEADER_CRC`) or the map stops with a Host_Error. `tests/stub_game_test.js` uses its own CRC with a stub module; the base can't. |
| `maps/<name>.bsp`                                                                                    | `SV_SpawnServer`, `Mod_ForName`               | The map doesn't start.                                                                                                                                                                                                                                          |
| what the progs precaches (`progs/player.mdl` at least: several tests and `SV_CreateBaseline` use it) | `PF_precache_model`, `PF_precache_sound`      | A missing model stops the map; a missing sound warns.                                                                                                                                                                                                           |
| `weapons/ric1`–`3`, `tink1`, `r_exp3`, `wizard/hit`, `hknight/hit` (`.wav`)                          | `CL_InitTEnts` (`src/games/quake/cl_tent.ts`) | Warns on first use.                                                                                                                                                                                                                                             |

### Measured sizes for comparison

From LibreQuake v0.09-beta's `pak0.pak` and `pak1.pak` (the data folder's copy):
`gfx.wad` 133 KB (149 lumps; `conchars` and `backtile` are 16 KB each, the HUD
lumps about 85 KB), the 56 `gfx/*.lmp` in `pak0.pak` 686 KB (the six help pages
and `sell.lmp` are 64 KB each), `progs.dat` 332 KB, `menu1.wav` 135 KB,
`wind2.wav` 706 KB. Copying LibreQuake's files would not make a small base.

LibreQuake's `gfx/palette.lmp` hashed byte-identical to id's (`id1/PAK0.PAK`,
compared locally, nothing copied). Its `colormap.lmp` differs (16,384 bytes
against id's 16,385).

## Where each item comes from

Three sources, in order of preference: generated by Icaro's own code (GPL-2,
like the engine; no new licence), Icaro's own hand-made art (GPL-2), and
LibreQuake (BSD 3-clause art, GPL-2 QuakeC), pinned to the release
`src/platform/browser/librequake.ts` names. Every third-party item gets a
`THIRD_PARTY.md` entry in the PR that adds it, and a BSD 3-clause item ships its
licence text beside it, in the repository and in the pak (`docs/` in the pak, as
the room image does).

| Item                                   | Source                                                                                                                                                                                                                                                        | Licence                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `gfx/palette.lmp`                      | LibreQuake's, committed as text (256 hex RGB lines). Quake content's textures and skins are palette indices, and the engine and content assume Quake's fullbright range (224–255) and colour ranges, so an original palette would break mods run on the base. | BSD 3-clause (open question 2) |
| `gfx/colormap.lmp`                     | Generated from the palette: 64 light levels, nearest colour, fullbrights unshaded.                                                                                                                                                                            | Icaro's                        |
| `gfx/pop.lmp`                          | Generated from `pop[]` in `src/core/common.ts`.                                                                                                                                                                                                               | GPL-2 (id's source)            |
| `conchars`                             | Icaro's own 8×8 glyphs, committed as a text bitmap (one `#`/`.` grid per glyph); the coloured half (128–255) and Quake's special glyphs (console separators, slider, brackets, gold digits) generated by recolouring and drawing.                             | Icaro's                        |
| `gfx/conback.lmp`, `backtile`          | Generated (gradient, noise and the Icaro mark drawn from `static/icon.svg`'s shapes).                                                                                                                                                                         | Icaro's                        |
| Menu titles, rows, `menudot*`, `box_*` | Generated: text set in a 2×-scaled or bespoke large font (same text-bitmap format), frames and spinner drawn by code. Row pitch and sizes follow what `menu.ts` assumes (20 px rows, 320×200 virtual screen).                                                 | Icaro's                        |
| HUD lumps                              | Generated: digits from the large font, icons as small text-bitmap drawings with a per-file colour key, faces as a simple drawn face with five damage levels.                                                                                                  | Icaro's                        |
| `help0`–`5`, intermission pics         | Generated text pages (one help page; the others smaller pics or left out, which `M_Help` survives).                                                                                                                                                           | Icaro's                        |
| Sounds (about 17 WAVs)                 | A small synthesiser in the builder (tones, noise, envelopes), 11,025 Hz mono 8-bit, with a `cue` chunk for the two ambient loops.                                                                                                                             | Icaro's                        |
| `quake.rc`                             | Written for Icaro: `exec default.cfg`, `exec config.cfg`, `exec autoexec.cfg`, `stuffcmds`; no `startdemos` until the base has a demo.                                                                                                                        | Icaro's                        |
| `default.cfg`                          | None: the engine's embedded copy runs. Ship one only if the base needs different binds.                                                                                                                                                                       | (QuakeSpasm's, GPL-2)          |
| `progs.dat`                            | Generated by a QuakeC bytecode emitter grown from the one in `tests/stub_game_test.js`, with Quake's `progdefs.ts` field layout and header CRC (see below).                                                                                                   | Icaro's                        |
| `progs/player.mdl`                     | Generated: a box figure, one skin (drawn in the player colour ranges so `menuplyr`-style translation works), one frame.                                                                                                                                       | Icaro's                        |
| Maps                                   | Generated BSP29 from a room description, grown from `tests/synthetic_bsp.js` (see below).                                                                                                                                                                     | Icaro's                        |

Not used: a font from elsewhere. An 8×8 public-domain set (for example
`font8x8`) would save drawing time, but its licence would have to be checked;
the SIL OFL, common for bitmap fonts, is not GPL-compatible by the FSF's
reading. LibreQuake's art (BSD 3-clause) stays an option for any single item the
generated version can't do well, at the cost of its licence text and size.

### `progs.dat`

The base needs a `progs.dat` that the Quake game module accepts and that spawns
a player who can walk, jump and change map, nothing more. Options:

1. **A bytecode emitter in the builder** (recommended for now). The stub test
   already writes a valid `progs.dat` in memory: statements, globals, functions
   and field definitions. Growing that into `tools/base/progs_emit.js`, with a
   tiny assembler for the dozen functions the base needs (`worldspawn`,
   `info_player_start`, `PutClientInServer`, `ClientConnect`,
   `ClientDisconnect`, `PlayerPreThink` (jump), `PlayerPostThink`,
   `SetNewParms`, `SetChangeParms`, `StartFrame`, `ClientKill`,
   `trigger_changelevel`), needs no compiler and is deterministic. It stops
   being reasonable once the base wants gameplay.
2. **QuakeC source and a compiler.** Committed `.qc` files compiled by gmqcc
   (MIT) or FTEQCC (GPL-2) at build time. Readable and the usual way, but it
   needs a native binary in CI, Docker and every developer's `deno task`, or a
   WebAssembly build that would have to be found or made. The route to take if
   the base grows into a sample game (open question 4).
3. **LibreQuake's `progs.dat`.** GPL-2 and complete, but 332 KB, LibreQuake's
   gameplay rather than a floor, and it precaches LibreQuake's models and
   sounds. Rejected.

### Maps

`tests/synthetic_bsp.js` already writes BSP29, BSP2 and 2PSB from lump
descriptions. A generator on top of it builds a closed, axis-aligned room from a
size: the six planes, a node per wall, a solid and an empty leaf, the faces, two
generated textures (a floor and a wall grid, with mip levels), a uniform or
simple-falloff lightmap, no vis (every leaf sees every leaf), and clip nodes for
hulls 1 and 2 by offsetting the planes by Quake's hull sizes. The entities lump
holds `worldspawn`, `info_player_start` and, in the first map, a
`trigger_changelevel` brush model to the second. Two maps: `start` (the servers'
default and `GD_MAPS.hub`) and a second room, so that changelevel tests have a
`next`. A step, a ledge or a slope can come later as extra convex brushes; a
real compiler (ericw-tools, GPL-3, which a developer can run but CI doesn't
have) is for hand-made maps, if the base ever has them.

## How it's built and where it lives

### Sources and builder

- `base/`: the committed sources, laid out like the pak (`base/gfx/`,
  `base/sound/`, `base/maps/`, `base/quake.rc`), as text: palettes and bitmaps
  as text grids, sounds and maps as small JSON-like descriptions, and the
  licence texts of anything third-party.
- `tools/base/`: the builder, plain JavaScript with no Deno or Node API in its
  core (like `server/data_dir.js`), so tests (Deno), the Vite plugin (Node) and
  the task can all import it. One pure function, sources in and pak bytes out,
  plus thin I/O shims. The pak writer sorts entries and writes no timestamps, so
  the same sources always give the same bytes.
- A test pins the built pak's SHA-256 (as the bench checksums are pinned), a
  second checks its size against the budget, and a third checks that every file,
  lump and sound the engine and the Quake game module name in tiers 1–3 is in
  the pak.

### The pak rule

AGENTS.md: "Never commit or publicly deploy `.pak` files". CI fails on a tracked
pak, and `cloudflare/client/build.js` refuses to deploy one ("no game data is
deployed").

- **Committing**: not needed. The pak is a build artefact, gitignored like every
  other.
- **Deploying**: needed if the browser is to fetch it. The rule's purpose is
  id's and commercial data, and the base is Icaro's own GPL-2 content, so the
  proposal is to amend the rule: _never commit a pak; never deploy one, except
  Icaro's base pak built by `deno task base-build` from `base/`_, with
  `build.js` allowing exactly that path and checking the SHA-256 the test pins.
  That is open question 1.

If the rule stays as it is, two fallbacks avoid deploying a pak: ship the base
as loose files under `static/icaro/id1/` with a manifest the client preloads
into `COM_AddVirtualFile` (loose files are only found once preloaded, and
`headless_init` and the servers mount paks, so they would still need the pak
locally), or bundle the builder into the client and build the pak in the browser
at start (`COM_OpenBlobPak`), which costs bundle size and start time for every
player. Both are worse than a 0.5 MB pak behind a cache.

### Name, layout and how it's found

The base is a basedir, like `librequake` and `rerelease`: `icaro/id1/pak0.pak`.
Keeping `id1` inside it keeps Quake's search path (`GAMENAME`), so `-game <mod>`
and `?game=<mod>` stack a mod on the base exactly as they do on LibreQuake.

- **Data folder (#436)**: `deno task base-build` writes
  `<data>/icaro/id1/pak0.pak` (no network; it should take well under a second,
  not measured). Servers, `headless_init` (`opts.base`), the desktop host and
  tools find it there, as they find `<data>/librequake/`.
- **Tests**: build it in memory and mount it with `COM_OpenBlobPak`
  (`tests/test_data.js` gets a `TD_MountBase` beside `TD_Mount`), so they need
  no data folder and no task run first. `server/game_data.js` gains the base's
  constants (`GD_BASE_PAK`, its map roles) beside LibreQuake's.
- **Browser**: `?base=icaro` (a new `URLCFG_BASE_DIRS` entry, `static/icaro`).
  In dev, the Vite plugin answers `/static/icaro/id1/pak0.pak` from an in-memory
  build, rebuilt when `base/` changes, so it needs no task run either.
  `client-build` writes the built pak into `dist/static/icaro/id1/`, and `sw.js`
  precaches it with the shell.
- **Name**: `icaro` passes `COM_GameDirIsValid` today, so a mod could be called
  that. It joins `COM_RESERVED_GAMEDIRS` (`src/platform/sys.ts`) with the other
  base names.

An alternative layout is an engine pak mounted below `id1` for every game, as
QuakeSpasm ships `quakespasm.pak` and Ironwail embeds its files. That suits
Icaro-only assets every game needs (the Continue row, perhaps extra glyphs), not
a base that replaces `id1`, and it changes what Quake content sees when a file
is missing. How those engines mount theirs and treat the modified check was not
checked against their `COM_InitFilesystem`; it is open question 8, for later.

### Size budget

A target of 512 KiB for the uncompressed pak, and a hard cap of 1 MiB that the
size test enforces. Estimate, from the formats above (not built):

| Part                                                | Estimate       |
| --------------------------------------------------- | -------------- |
| palette, colormap, pop, `quake.rc`                  | 17 KB          |
| `conback` (320×200)                                 | 64 KB          |
| `gfx.wad` (id1 lumps only, generated)               | 100–110 KB     |
| menu, screen and intermission pics, one help page   | 130–200 KB     |
| sounds (about 17 short clips, two short loops)      | 40–60 KB       |
| `progs.dat`, `player.mdl`                           | 20–30 KB       |
| two room maps with generated textures and lightmaps | 40–80 KB       |
| **Total**                                           | **410–560 KB** |

Generated art compresses well, so the transferred size should be a fraction of
that; it was not measured.

## What it replaces, and what it doesn't

### Tests

32 test files read game data (`server/game_data.js`, `TD_Mount` or
`headless_init`). Classified by what each names; each is checked again when it
moves.

- **Candidates for the base** (boot, commands, protocol, server plumbing; they
  name `GD_MAPS.level` or only mount the pak): `canvas2d_restore`,
  `conback_version`, `gl_texturemode`, `guest_powers`, `host_cheat_args`,
  `host_cmd_ironwail_fixes`, `pr_precache_lazy_pak`, `protocol_icaro`,
  `sv_engine_fixes`, `trust_flags`, `url_config`, `loose_cfg_exec`,
  `server_lobby`, `max_msglen`, `stufftext_trust`, `changelevel_missing_map`,
  `headless_record`, `headless_game_dirs`, `dedicated_model_load`, `autosave`,
  `headless_client`, `stub_game` (only its map; it already brings its own
  progs). Some assert LibreQuake specifics (a file count, a model name), which
  moves with them.
- **Stay on LibreQuake** (monsters, doors, exits, real levels): the `agent_*`
  tests (`attack`, `goto`, `map`, `rl`, `cmd`, `mcp`, `mcp_content`, `screen`),
  `nav_test` and `determinism_test`.
- Tests that skip without LibreQuake (`ignore: !haveLibreQuake` and the like)
  run everywhere once they move.

### Benchmarks

None move. Their checksums are recorded per LibreQuake map and must not change
unless behaviour does (AGENTS.md), and a box room measures nothing useful. The
2D rows of `tools/bench/render_bench.js` (`gfx.wad` and the palette) could run
on the base, but their numbers would change; that is a separate decision.

### CI, smoke and the room image

- **CI** keeps fetching LibreQuake (cached by SHA-256) for the content tests and
  benchmarks. What changes is that a fresh checkout or worktree with no data
  folder can run most of `deno task test`.
- **Browser smoke** (`tools/browser/smoke.js`, `requireLibreQuake`): a short
  base-only run (`?base=icaro`: boot, console open and closed, a menu, the HUD,
  the room on both backends) needs no fetch and fails fast; the LibreQuake map
  run stays.
- **Room image** (`server/Dockerfile`): unchanged. Multiplayer players expect
  LibreQuake's maps. The base could be built into it as a fallback; not
  proposed.

### Vision and the intro page

`docs/vision.md` calls Icaro an engine that runs Quake rather than a Quake
engine, with Quake as the first game module. The base is the first content that
belongs to the engine: it lets the engine start, be tested and be shown without
a game's data, and it is the seed of "its own standard, later". It is still
Quake-shaped, because the Quake module is the only one; a later game module
would bring its own base, built the same way. `vision.md`'s Content section
would gain a sentence once this is decided.

The intro page (`src/platform/browser/intro.ts`) asks before downloading
LibreQuake. With the base, a first visit could start at once into the base and
offer LibreQuake from a menu, or keep today's page with the base as one more
choice. That is a product decision (open question 6); the steps below keep the
intro as it is and reach the base only through `?base=icaro`.

## Steps

Each step is one PR of about 20 files or fewer, after the open questions are
answered. File counts are estimates.

1. **Builder and the core files** (about 12 files). `tools/base/` (pak writer,
   build function, task shim), `base/` with the palette (and LibreQuake's
   licence text), `quake.rc`, generated colormap and `pop.lmp`, the `base-build`
   task in `deno.json`, `.gitignore`, `icaro` in `COM_RESERVED_GAMEDIRS`, tests
   for determinism (pinned SHA-256), size and contents. `THIRD_PARTY.md`,
   `AGENTS.md` (Game data, Commands), the lint and check file lists.
2. **Console and 2D** (about 15 files). The glyph format and `conchars`,
   `conback`, `backtile`, `disc`, `net`, `turtle`, `gfx.wad` writer; a headless
   client boot test on the base (tiers 1 and 2 with no missing-file warnings).
3. **Menus and HUD** (about 15 files). The large font, menu and screen pics, the
   HUD lumps, intermission pics, help page; the manifest test extended to every
   name in tier 2.
4. **Sounds** (about 8 files). The synthesiser, the WAV writer with `cue`
   chunks, the clips.
5. **Maps** (about 8 files). Move `tests/synthetic_bsp.js` under `tools/base/`
   (its five test importers follow), the room generator, generated textures and
   lightmap, `start` and the second room; tests load both with the stub module's
   progs.
6. **`progs.dat` and `player.mdl`** (about 10 files). The emitter moved out of
   `tests/stub_game_test.js`, the base functions, the model generator; a test
   that starts `start` with the Quake module, walks, jumps and changes level.
7. **Wiring** (about 12 files). `?base=icaro` (`url_config.ts`), the Vite
   plugin's in-memory build, `server/game_data.js` and `TD_MountBase`,
   `headless_init`'s `opts.base` path, `docs/librequake-content.md` and
   AGENTS.md. A browser check with `?base=icaro`.
8. **Tests onto the base** (two or three PRs of up to 20 files). The candidates
   above, one group at a time.
9. **Shipping** (about 8 files, only if open question 1 is answered yes).
   `client-build` and `build.js`, `sw.js`, the desktop host's resources, the
   amended rule in AGENTS.md and `THIRD_PARTY.md`.
10. **Smoke** (about 4 files). The base-only run in `tools/browser/smoke.js`.

The intro page (question 6), a QuakeC compiler (question 4) and an engine pak
below `id1` (question 8) are not steps until they are decided.

## Open questions for the maintainer

1. **Deploying a pak.** Amend "never publicly deploy `.pak` files" to allow
   Icaro's own base pak, built from `base/` and checked by SHA-256? If not, the
   browser gets the base as preloaded loose files or not at all.
2. **The palette.** Commit LibreQuake's `palette.lmp` (BSD 3-clause by
   LibreQuake's statement, byte-identical to id's)? An original palette avoids
   the question but breaks Quake mods run on the base.
3. **Name and layout.** `?base=icaro` with `icaro/id1/pak0.pak`, keeping Quake's
   `id1` inside it, and `icaro` reserved?
4. **`progs.dat`.** A bytecode emitter now, and gmqcc or FTEQCC only if the base
   grows into a sample game?
5. **Art.** Generated and text-bitmap art only, or hand-drawn art too (PNG
   sources need a decoder dependency in Deno and Node)?
6. **The intro page.** Should a first visit start in the base and offer
   LibreQuake, or keep today's page?
7. **`pop.lmp`.** Ship the generated `pop.lmp` (and `registered` 1), or make
   Icaro's own pak exempt from the modified check as a noted deviation?
8. **An engine pak below `id1`** for Icaro-only assets every game uses: later,
   or never?
9. **Budget.** 512 KiB target and a 1 MiB cap?
