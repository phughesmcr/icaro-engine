# Icaro's own base content

Built, except where noted; status is on the
[base-content wiki page](wiki/base-content.md).

The browser plays Icaro's base on a first visit, with no other data (#503). The
tests, benchmarks and servers still need LibreQuake (`deno task fetch-data`,
116 MB zip). This doc designs a small basedir of Icaro's own, built from sources in this repository,
so that the engine boots, shows its console, menus and HUD, loads a map and runs
the tests that don't depend on Quake's gameplay, with no LibreQuake or id data
present.

The base is a floor, not a game: it ships a course and a room, with no monsters and
no weapons. Its QuakeC has the basic map entities (doors, buttons, lifts,
triggers, teleporters) and those of a course (checkpoints, a clock, a finish,
pickups), so a map made for it can be more than rooms and exits. It
plays with Icaro's own game module (`src/games/icaro/`), which its
`icaro-module.txt` names, and works with Quake's (`src/games/quake/`) too. Both
have the same QuakeC profile, so it uses Quake's file formats, palette and `progs.dat` header CRC, and Quake content
(LibreQuake, id1, mods) keeps working on the engine unchanged.

## Decisions, 2026-12-02

The maintainer's answers to the first draft's questions. The rest of this doc
follows them.

- **Deploying the pak: yes.** Icaro's own base pak, built from `content/base/` and may
  be deployed publicly. The step that first deploys it (step 9) amends
  AGENTS.md's pak rule and `tools/client-build/build.js`. The ban on committing
  `.pak` files stays.
- **The intro page gets a `-basedir` setting**, so a player or developer can
  choose the basedir, for usability and testing (step 11). Which basedir a first
  visit starts in was decided on 2026-12-03, below.
- **The palette: LibreQuake's.** Its `palette.lmp` (BSD 3-clause) is committed,
  with an entry in `THIRD_PARTY.md` and LibreQuake's licence text. (Superseded:
  Decisions, 2026-12-11.)
- **`pop.lmp`: none.** Icaro's own pak is exempt from the "modified" check
  instead of shipping a generated `pop.lmp`. That is a deliberate deviation from
  id's `common.c`, noted in a code comment and in the PR that makes it (step 1).
- **Size budget: 2 MiB** for the uncompressed pak, enforced by the size test.
  This replaces the draft's 512 KiB target and 1 MiB cap.
- **`progs.dat`: decided on 2026-12-03**, below.
- **Left open then:** the art, the intro page's default, and an Icaro-only
  engine pak below `id1`, all decided on 2026-12-03, below.

## Decisions, 2026-12-03

- **`progs.dat`: QuakeC, compiled at build time, no committed binary.**
  (Superseded the same day: Decisions, 2026-12-03, later.) Icaro's own QuakeC is
  in `content/base/qc/`. `deno task base-build` and the tests that need the game's progs
  compile it with whatever QuakeC compiler is at hand (`$FTEQCC`, else
  `<data>/fteqcc`) and pack the result; nothing compiled is committed. No
  compiler version is pinned: the pak's bytes depend on the compiler, so the pak
  has no pinned size or SHA-256 either, and `game_files.ts` exempts Icaro's pak from
  the modified check by a marker file inside it. The tests that need a compiler
  skip with a message when there is none, and CI has none (how it could get one
  is under `progs.dat` below).
- **Name and layout: as proposed.** The basedir is `icaro`, the pak is
  `icaro/id1/pak0.pak`, and the browser parameter is `?base=icaro` (step 7).
  (The layout was superseded on 2026-12-18: Decisions, below.)
- **The intro page's default (question 3): the base.** A first visit starts in
  Icaro's base and offers LibreQuake, and the intro page is to be much improved,
  with nothing off the table. The design is
  design/intro-design-2026-12.md.
- **An engine pak below `id1` (question 4): yes**, for Icaro-only assets every
  game uses. Designed in the same note.
- **Art (question 5): generated, for now.**

## Decisions, 2026-12-03, later

- **The compiled `progs.dat` is committed** beside its sources
  (`content/base/qc/progs.dat`), reversing the first `progs.dat` decision above.
  Compiling at build time left GitHub CI, the Vite dev server and any deploy
  without a `progs.dat`. Recompiling is the job of whoever changes the QuakeC
  (or forks the repository): `deno task base-qc`. CI needs no compiler and gets
  none. `content/base/qc/progs.sha256` records the hash of the sources it was compiled
  from, and a test compares it. No compiler version or compiled bytes are
  pinned, and the pak still has no pinned size or SHA-256.

## Decisions, 2026-12-11

- **The palette: Quake's, public domain.** John Carmack stated that Quake's
  palette is public domain ([archived post](https://web.archive.org/web/20251111090805/https://nitter.tiekoetter.com/ID_AA_Carmack/status/1858891526996169135)).
  `content/base/gfx/palette.lmp` keeps the same 768 bytes, which were already id's, but
  is now credited as id's palette rather than LibreQuake's copy of it. The pak
  no longer ships LibreQuake's licence text (`docs/librequake-copying`), which
  was there only for the palette.

## Decisions, 2026-12-18

- **The base is its own game directory, not `id1`.** The pak is
  `icaro/icaro/pak0.pak`, so `com_gamedir` is `icaro` and a mod over the base
  is `icaro/<mod>/` stacked on `icaro/icaro/`. `icaro/engine.pak` stays beside
  it, in no game directory. This replaces the 2026-12-03 layout (`icaro/id1/`).
  Each base has its own saved config. The base's own directory keeps the keys
  that have no directory in them (`icaro_config`, `quake_save:icaro/id1:<slot>`).

## What the engine loads, and what happens when it's missing

Read from the code at `86bddc9`; the "Fails how" column is from reading, not
from running the engine without each file, except where it says so.

### Tier 1: boot, console

| File                                 | Loaded by                                                                  | Fails how                                                                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gfx/pop.lmp`                        | `comCheckRegistered` (`src/host/content_check.ts`), from `comInit` in hostInit | **Fatal** without `pop.lmp` once a pak other than id's `pak0.pak` sets `comModified` (`loadPackDirectory`), unless the base's own pak has `icaro-module.txt` (`comBaseIsOwnData`). See below. |
| `gfx/palette.lmp` (768 bytes)        | `hostInit` (`host.ts`)                                                    | Warns. In the browser `vidInit` and `drawInit` then have no palette; what that draws was not tried.                                                                                      |
| `gfx/colormap.lmp`                   | `hostInit`                                                                | Warns. Needed for lit alias models and the player colour translation.                                                                                                                      |
| `gfx.wad`                            | `loadWad` (`src/client/client_setup.ts`), client hosts only                         | **Fatal** (`wLoadWadFile: couldn't load gfx.wad`, as in C). Hosts with no client never load it.                                                                                           |
| `conchars` lump (128×128)            | `drawInit` (`draw_init.ts`)                                            | **Fatal**, as above.                                                                                                                                                                       |
| `gfx/conback.lmp` (320×200)          | `drawInit`                                                                | Warns ("Couldn't load gfx/conback.lmp"); the console has no background.                                                                                                                    |
| `disc`, `backtile` lumps             | `drawInit`                                                                | Warns; `drawPic` skips a null pic.                                                                                                                                                        |
| `quake.rc`                           | `hostInit` (`exec quake.rc`)                                              | Not tried. `exec` prints that it can't find it, and then nothing runs `default.cfg`, so no keys are bound but the WASD set `hostInit` adds.                                               |
| `default.cfg`                        | `exec default.cfg` in `quake.rc`                                           | Optional: `exec` (`src/console/cmd_system.ts`) falls back to the game module's embedded copy (`default_cfg.ts` in its folder), as Ironwail does with QuakeSpasm's.                      |
| `sound/misc/talk.wav`                | `src/console/buffer.ts` (wired via `console_host.ts`)             | Warns ("Couldn't load", `sample_cache.ts`) when first played.                                                                                                                                   |
| `sound/ambience/water1.wav`, `wind2` | `sInit` (`output.ts`)                                                    | Warns. Ambient sounds loop, so a replacement needs a `cue` chunk (`getWavInfo`).                                                                                                           |

`pop.lmp` is the one surprise. id's engine treats any pak it doesn't recognise
as a modified game that needs the registered version, and this port keeps that.
LibreQuake carries a `pop.lmp` (GPL-2) in its `pak1.pak` for this reason; the
browser's LibreQuake runs from loose files, which never set `comModified`. The base could have
generated the file from the `pop[]` table in `src/games/quake/content.ts`, at the
cost of setting the `registered` cvar to 1. The maintainer chose the other way
(Decisions): the base ships no `pop.lmp` and `registered` stays 0.

What lifts the check is `icaro-module.txt`, the file that names the game module,
in the base's own `pak0.pak` (`comBaseIsOwnData`, `game_files.ts`): such a base is not
id's data. `comCheckRegistered` then passes for the base and for a game
directory on it, which is no modified copy of id's shareware (decided on
2026-12-04, for a fork's game directories). For the same reason the `game`
command and the Mods menu switch game directories on such a base without the
registered version (`hostGameNeedsRegistered`, `host/commands/game_switch.ts`), as `?game=` and
`-game` choose one at launch. The file in a game directory chooses the module but
doesn't lift the check, so over any other base both checks are id's and
QuakeSpasm's.

### Tier 2: menus and HUD

All of these warn and draw nothing when missing (`drawPicFromWad` and
`drawCachePic` return null; `drawPic`, `mDrawPic` and `mDrawTransPic` skip
null). The base ships all of them so that nothing is missing and a test can say
so.

- **Menus** (`src/ui/menu/`, loose `gfx/*.lmp`): `ttl_main`,
  `mainmenu`, `menudot1`–`6`, `qplaque`, `ttl_sgl`, `sp_menu`, `p_load`,
  `p_save`, `p_multi`, `mp_menu`, `p_option`, `ttl_cstm`, `bigbox`, `menuplyr`
  (translated by the player colour ranges), `box_tl`/`tm`/`tr`/`ml`/`mm`/`mm2`/
  `mr`/`bl`/`bm`/`br`, `help0`–`5`. Icaro's Continue row
  (`icaro/menu/continue.png`) comes from the engine pak. Icaro's game module (`src/games/icaro/menu.ts`) also draws `icaro_main`,
  its main menu's rows, and `ttl_rooms`.
- **Screen** (`src/ui/screen/`): `gfx/loading.lmp`, `gfx/pause.lmp`, and
  the `net` and `turtle` lumps.
- **HUD** (`src/games/quake/status_bar.ts`, `gfx.wad` lumps): `sbar`, `ibar`,
  `scorebar`, `num_0`–`9`, `num_minus`, `num_colon`, `num_slash`, `anum_*`,
  `inv_*` and `inv2_*` (seven weapons each), `inva1`–`5_*` (the flashing
  pickups), `sb_shells`, `sb_nails`, `sb_rocket`, `sb_cells`, `sb_armor1`–`3`,
  `sb_key1`–`2`, `sb_invis`, `sb_invuln`, `sb_suit`, `sb_quad`, `sb_sigil1`–`4`,
  `face1`–`5`, `face_p1`–`p5`, `face_invis`, `face_invul2`, `face_inv2`,
  `face_quad`, `disc`. The `r_*`, `inv*_laser`, `inv*_mjolnir`, `*_prox*` and
  `sb_eshld` lumps load only for `-rogue` or `-hipnotic` and are left out.
  Icaro's HUD (`src/games/icaro/hud.ts`) uses `num_0`–`9`, `anum_0`–`9`,
  `face1`–`5` and `face_p1`–`p5`.
- **Intermission** (`status_bar.ts`): `gfx/complete.lmp`, `inter.lmp`, `ranking.lmp`,
  `finale.lmp`.
- **Menu sounds** (`menu*.ts`): `misc/menu1.wav`, `menu2.wav`, `menu3.wav`.

### Tier 3: run a map

| File                                                                                                 | Loaded by                                     | Fails how                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `progs.dat`                                                                                          | `svSpawnServer` (`src/server/spawn.ts`)          | **Fatal** (`prLoadProgs`, `edict.ts`). Its header CRC must be the game module's (`GameModule.progs.headerCrc`, Quake's `PROGHEADER_CRC`) or the map stops with a hostError. `tests/game-api/stub_game_test.ts` uses its own CRC with a stub module; the base can't. |
| `maps/<name>.bsp`                                                                                    | `svSpawnServer`, `modForName`               | The map doesn't start.                                                                                                                                                                                                                                          |
| what the progs precaches (`progs/player.mdl` at least: several tests and `svCreateBaseline` use it) | `pfPrecacheModel`, `pfPrecacheSound`      | A missing model stops the map; a missing sound warns.                                                                                                                                                                                                           |
| `weapons/ric1`–`3`, `tink1`, `r_exp3`, `wizard/hit`, `hknight/hit` (`.wav`)                          | `clInitTEnts` (`src/games/shared/temp_entities.ts`) | Warns on first use.                                                                                                                                                                                                                                             |

The base brings 13 sounds of these tiers: `talk`, `water1` and `wind2` (tier 1), `menu1`
to `menu3` (tier 2) and the seven above (tier 3). The first draft's "about 17"
did not list its sounds, so which four more it meant is not known. `physics.ts`
plays two more, which Quake's module names (`misc/h2ohit1` and `demon/dland2`),
and `svStartSound` plays a sound only if the progs precached it. The base's progs don't,
so those two are still left out: the base has no water splash or hard landing to
play them for. Four more are the progs' own: three in `movers/`, for the doors, lifts,
trains and buttons of a map, and `items/pickup`. `sounds_test.js` reads all 17 names from the sources
of the engine and the progs, so it fails if one of them changes.

### Measured sizes for comparison

From LibreQuake v0.09-beta's `pak0.pak` and `pak1.pak` (the data folder's copy):
`gfx.wad` 133 KB (149 lumps; `conchars` and `backtile` are 16 KB each, the HUD
lumps about 85 KB), the 56 `gfx/*.lmp` in `pak0.pak` 686 KB (the six help pages
and `sell.lmp` are 64 KB each), `progs.dat` 332 KB, `menu1.wav` 135 KB,
`wind2.wav` 706 KB. Copying LibreQuake's files would not make a small base.

LibreQuake's `gfx/palette.lmp` hashed byte-identical to id's (`id1/PAK0.PAK`,
compared locally). Its `colormap.lmp` differs (16,384 bytes
against id's 16,385).

## Where each item comes from

The art stays generated for now (Decisions): the table assumes generated and
text-bitmap art. Three sources, in order of preference: generated by Icaro's own
code (GPL-2, like the engine; no new licence), Icaro's own hand-made art
(GPL-2), and LibreQuake (BSD 3-clause art, GPL-2 QuakeC), pinned to the release
`src/platform/librequake_release.ts` names. Every third-party item gets a
`THIRD_PARTY.md` entry in the PR that adds it, and a BSD 3-clause item ships its
licence text beside it, in the repository and in the pak (`docs/` in the
pak). The one exception is the palette, which is id's and in
the public domain (Decisions, 2026-12-11).

| Item                                   | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Licence                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `gfx/palette.lmp`                      | Quake's, committed as the 768-byte lump (`content/base/gfx/palette.lmp`). Quake content's textures and skins are palette indices, and the engine and content assume Quake's fullbright range (224–255) and colour ranges, so a palette of Icaro's own would break mods run on the base.                                                                                                                                                                                                                                                                                                                         | Public domain          |
| `gfx/colormap.lmp`                     | Generated from the palette: 64 light levels, nearest colour, fullbrights unshaded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Icaro's                |
| `gfx/pop.lmp`                          | None: `icaro-module.txt` in the pak lifts the registered check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                      |
| `conchars`                             | Icaro's own 8×8 glyphs, committed as a text bitmap (one `#`/`.` grid per glyph); the coloured half (128–255) and Quake's special glyphs (console separators, slider, brackets, gold digits) generated by recolouring and drawing.                                                                                                                                                                                                                                                                                                                                                                       | Icaro's                |
| `gfx/conback.lmp`, `backtile`          | Generated (gradient, noise and the Icaro mark drawn from `apps/web/static/icon.svg`'s shapes).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Icaro's                |
| Menu titles, rows, `menudot*`, `box_*` | Generated (`content/base/gen/menus.js`, `bigfont.js`): text set from the console font's glyphs scaled up with a proportional advance, an outline and a colour ramp (the large font is not a lump: the engine draws these as pics, so the text is baked into them), frames and the spinning coin drawn by code. Row pitch and sizes follow what `menu.ts` assumes (20 px rows, 320×200 virtual screen).                                                                                                                                                                                                        | Icaro's                |
| HUD lumps                              | Generated (`content/base/gen/hud.js`, `icons.js`): digits from the large font, icons drawn in tones (outline, dark, mid, light, white, accent) that a colour key maps to palette indices, so one drawing gives a weapon's `inv`, `inv2` and `inva1`–`5` pics and the three armour colours; faces are a drawn winged pilot with five damage levels, a pain variant and the four powerup faces.                                                                                                                                                                                                                 | Icaro's                |
| `help0`–`5`, intermission pics         | Generated (`content/base/gen/help.js`, `menus.js`): six 320×200 text pages (Icaro, Moving, Fighting, Keys, Multiplayer, Console) stating the default bindings of `games/quake/default_cfg.ts` (only Quake's module shows them), and the `complete`, `inter`, `ranking` and `finale` pics.                                                                                                                                                                                                                                                                                                                                                                  | Icaro's                |
| Sounds (16 WAVs)                       | A small synthesiser in the builder (`content/base/gen/synth.js`: tones, noise, envelopes, one-pole filters; `tools/formats/wav.js` writes the file), 11,025 Hz mono 8-bit, with a `cue` chunk for the two ambient loops. Each clip is a small JSON description in `content/base/sound/<name>.json` (layers of waves with sweeps, envelopes and filters; no samples), built into `sound/<name>.wav`. The loops are made to join: their tones and tremolo are whole cycles per clip, and their noise and filters run round twice. The clips name roles (a click, a chime, a ricochet, an explosion), not id's or LibreQuake's sounds. |                        |
| `quake.rc`                             | Written for Icaro: `exec default.cfg`, `exec config.cfg`, `exec autoexec.cfg`, `stuffcmds`; no `startdemos` until the base has a demo.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Icaro's                |
| `default.cfg`                          | None: the game module's embedded copy runs. Ship one only if the base needs different binds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Icaro's  |
| `progs.dat`                            | Icaro's own QuakeC in `content/base/qc/`, compiled with FTEQCC and committed beside its sources, with Quake's `progdefs.ts` field layout and header CRC (built, see below).                                                                                                                                                                                                                                                                                                                                                                                                                                     | Icaro's                |
| `progs/player.mdl`                     | Generated (`content/base/gen/player_mdl.js`, built): a low-poly winged pilot in the look of the HUD face, one 128×96 skin drawn in the player colour ranges (shirt 16–31, trousers 96–111) so `menuplyr`-style translation works, two frames (`stand` and `air`, the QuakeC's).                                                                                                                                                                                                                                                                                                                               | Icaro's                |
| Maps                                   | Generated BSP29 from a room description (`content/base/gen/room.js`, on `tools/formats/synthetic_bsp.js`; built, see below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Icaro's                |

Not used: a font from elsewhere. An 8×8 public-domain set (for example
`font8x8`) would save drawing time, but its licence would have to be checked;
the SIL OFL, common for bitmap fonts, is not GPL-compatible by the FSF's
reading. LibreQuake's art (BSD 3-clause) stays an option for any single item the
generated version can't do well, at the cost of its licence text and size.

### `progs.dat`

Built (step 6; the route was decided on 2026-12-03, and changed later that day:
Decisions). The base needs a `progs.dat` that the Quake game module accepts and
that spawns a player who can walk, jump and change map, and the basic map
entities, nothing more.

- **Source**: `content/base/qc/`, GPL-2.0-or-later, in parts following id's QuakeC
  (`THIRD_PARTY.md`). `defs.qc` declares the system globals and fields in the
  order of id's `defs.qc`, because the engine reads them by offset
  (`progdefs.ts`, header CRC 5927); the rest is `world.qc` (`worldspawn`, which
  precaches `progs/player.mdl` and `misc/talk.wav` and sets the light styles, `main`, `StartFrame`),
  `client.qc` (the connection, the parms, `PutClientInServer`, `ClientKill`, the
  jump), `targets.qc` (firing targets), `triggers.qc` (`info_player_start`, the
  lights, the triggers, `trigger_teleport`), `run.qc` (checkpoints, the clock, the
  finish, pickups), `movers.qc` (`func_door`,
  `func_button`, `func_plat`, `func_train`, `func_wall`, `func_illusionary`) and
  `pads.qc` (`func_pad`). It has no weapons and no monsters.
- **Compiler**: FTEQCC, `-Tid -O1` (id's format, version 6): `$FTEQCC`, else
  `<data>/fteqcc`. `deno task base-qc` compiles a copy of `content/base/qc/` in a
  temporary folder (`content/base/gen/qc.js`) and writes `content/base/qc/progs.dat`, which is
  committed, and `content/base/qc/progs.sha256`; without a compiler it fails with a
  message. Nothing else runs a compiler. `content/base/qc/README.md` records the version
  the committed file was built with and its licence. FTEQCC is not in the
  repository, and no version is pinned.
- **Staleness**: `progs.sha256` is the SHA-256 of the `.qc` and `.src` files, by
  name and bytes. `content/base/tests/qc_test.js` fails when the sources no longer match
  it, so a QuakeC edit without a recompile fails in CI. It doesn't check the
  compiled bytes.
- **Checks**: `content/base/tests/qc_test.js` also loads the committed `progs.dat`
  through the engine's loader, compares its header CRC and every system def's
  offset with `progdefs.ts`, and checks the pak built with it against the
  budget; `content/base/tests/play_test.js` runs `map start` on the base alone: the
  player spawns and stands, then walks and jumps in `next` and reaches `start`
  through the trigger;
  `content/base/tests/entities_test.js` and `run_test.js` play the map entities with
  one to three players.
  All run under `deno task test`, so in CI. The map tests
  (`content/base/tests/maps_test.js`) use the stub game's progs.

### Maps

`tools/formats/synthetic_bsp.js` (moved from `tests/`) writes BSP29, BSP2 and 2PSB
from lump descriptions. The room generator (`content/base/gen/room.js`) builds a
closed, axis-aligned room from a description (`content/base/maps/<name>.json`: `title`,
`size`, a `light` range, the `start` origin and angle, an optional list of
further `spawns`, and an optional `exit` box naming the map it leads to). The room is a chain of six nodes, one per wall,
over a solid and an empty leaf, with the faces tiled at 128 units (the loader
refuses surface extents over 2000), two generated textures
(`content/base/gen/maptex.js`: `icaro_floor`, also the ceiling, and `icaro_wall`,
64×64 with four mip levels, in the look of the menu art; `deno task wad`
writes them, with the [rest of the set](wiki/trenchbroom.md#textures), to
`<data>/icaro/icaro.wad` for map authors, `content/base/gen/texture_wad.js`), a
simple-falloff
lightmap (brightest under a light three quarters of the way up), no vis (the
world model has one visible leaf), and clip nodes for hulls 1 and 2 by moving
the planes inward by Quake's hull sizes. The exit is a `trigger_changelevel`
brush model with no faces and its own hull trees, grown outward by the hull. The
entities lump holds `worldspawn`, `info_player_start`, an `info_player_coop` at
each of the `spawns`, an `info_player_deathmatch` at each of those and at the
start and, where there is an exit, the trigger. Both maps have 15 `spawns`, so each
of 16 players has a place. Two maps: `start` (the servers' default and
`GD_MAPS.hub`) and `next` (512×512×256), a generated room whose exit leads to
`start`, so that the tests have a level change. `start` is a course made in TrenchBroom
and compiled with ericw-tools (GPL-3, which a developer can run but CI doesn't
have), so its compiled files are committed
([base content](wiki/base-content.md#how-its-built)).

## How it's built and where it lives

### Sources and builder

- `content/base/`, except `gen/` and `tests/` (`Base_IsSource`, `content/base/gen/sources.js`):
  the committed sources, laid out like the pak (`content/base/gfx/`,
  `content/base/sound/`, `content/base/maps/`, `content/base/quake.rc`), as text: palettes and bitmaps
  as text grids, sounds and maps as small JSON-like descriptions, and the
  licence texts of anything third-party.
- `content/base/gen/`: the builder, plain JavaScript with no Deno or Node API in its
  core (like `src/platform/deno/data_dir.ts`), so tests (Deno), the Vite plugin (Node) and
  the task can all import it. One pure function, sources in and pak bytes out,
  plus thin I/O shims. The pak writer sorts entries and writes no timestamps, so
  the same sources (and the same `progs.dat`) always give the same bytes. The
  pak's own hash is not pinned: `progs.dat` changes with whoever recompiles it.
- `tools/formats/`: the pak, WAD, WAV, PNG and BSP writers the builder uses,
  which engine tests and other tools use too.
- `content/base/tests/`: the base's tests, run by `deno task test`.
- A test checks the pak's size against the budget, and another checks that every
  file, lump and sound the engine and the Quake game module name in tiers 1–3 is
  in the pak.

### The pak rule

AGENTS.md used to say "Never commit or publicly deploy `.pak` files". CI fails
on a tracked pak, and `tools/client-build/build.js` refuses every pak but the two
it builds from `content/base/` (the base, and the engine pak of
design/intro-design-2026-12.md) and, for
`client-build-game`, the `pakN.pak` files of one game directory in the data
folder ([apps/edge/client/README.md](../apps/edge/client/README.md)).

- **Committing**: not needed. The pak is a build artefact, gitignored like every
  other.
- **Deploying**: allowed (Decisions). The rule's purpose is id's and commercial
  data, and the base is Icaro's own content. The rule now reads: _never commit a
  pak; never deploy one, except Icaro's base pak built by `deno task base-build`
  from `content/base/`_, with `build.js` allowing exactly that path. The build packs the
  committed `progs.dat`, so it needs no compiler.

The draft's fallbacks for a rule that stayed (loose files with a preload
manifest, or building the pak in the browser at start) are no longer needed.

### Name, layout and how it's found

The name was decided on 2026-12-03 and the layout on 2026-12-18 (Decisions). The
base is a basedir, like `librequake` and `rerelease`, but its own game directory
is `icaro/` in place of `id1/`: `icaro/icaro/pak0.pak`. `-game <mod>` and
`?game=<mod>` stack a mod on it as they do on LibreQuake's `id1`.

- **Data folder (#436)**: `deno task base-build` writes
  `<data>/icaro/icaro/pak0.pak` (no network; it should take well under a second,
  not measured). Servers, `headlessInit` (`opts.base`) and
  tools find it there, as they find `<data>/librequake/`.
- **Tests**: build it in memory and mount it with `comOpenBlobPak`
  (`tests/support/test_data.ts` gets a `TD_MountBase` beside `TD_Mount`), so they need
  no data folder and no task run first. `src/platform/deno/game_data.ts` gains the base's
  constants (`GD_BASE_PAK`, its map roles) beside LibreQuake's.
- **Browser**: `?base=icaro` (a new `URLCFG_BASE_DIRS` entry, `static/icaro`).
  In dev, the Vite plugin answers `/static/icaro/icaro/pak0.pak` from an in-memory
  build, rebuilt when `content/base/` changes, so it needs no task run either.
  `client-build` writes the built pak into `dist/static/icaro/icaro/`. `sw.js`
  doesn't precache it: it stores it when the page loads it, in a cache of its
  own that survives new builds, and answers from that copy offline.
- **Name**: `icaro` passes `comGameDirIsValid` today, so a mod could be called
  that. It joins `COM_RESERVED_GAMEDIRS` (`src/platform/sys.ts`) with the other
  base names.

An alternative layout is an engine pak mounted below `id1` for every game, as
QuakeSpasm ships `quakespasm.pak` and Ironwail embeds its files. That suits
Icaro-only assets every game needs, not a base that replaces `id1`, so Icaro has
both: this base, and an engine pak
(design/intro-design-2026-12.md, "The engine
pak", which also says how the two reference engines mount theirs).

### Size budget

2 MiB for the uncompressed pak, enforced by the size test (Decisions). The
estimate below, from the formats above (everything but the wiring is built),
leaves room under it for better art and sounds than the minimum. Estimate:

| Part                                                | Estimate       |
| --------------------------------------------------- | -------------- |
| palette, colormap, `quake.rc`                       | 17 KB          |
| `conback` (320×200, built)                          | 64 KB          |
| `gfx.wad` (id1 lumps only, generated, built)        | 101 KB         |
| menu, screen and intermission pics (built)          | 119 KB         |
| six help pages (built, 64 KB each, uncompressed)    | 384 KB         |
| sounds (17 short clips, two loops, rain, thunder)   | 149 KB         |
| `progs.dat` (51 KB), the models (21 KB, built)      | 72 KB          |
| the start map (312 KB), its light (278 KB)          | 590 KB         |
| a room with generated textures and lightmap         | 24 KB (built)  |
| **Total**                                           | **1,541 KB**   |

Generated art compresses well, so the transferred size should be a fraction of
that; it was not measured.

## What it replaces, and what it doesn't

### Tests

32 test files read game data (`src/platform/deno/game_data.ts`, `TD_Mount` or
`headlessInit`). Classified by what each names; each is checked again when it
moves.

- **Candidates for the base** (boot, commands, protocol, server plumbing; they
  name `GD_MAPS.level` or only mount the pak): `conback_version`, `gl_texturemode`, `guest_powers`, `host_cheat_args`,
  `host_cmd_ironwail_fixes`, `pr_precache_lazy_pak`, `protocol_icaro`,
  `sv_engine_fixes`, `trust_flags`, `url_config`, `loose_cfg_exec`,
  `server_lobby`, `max_msglen`, `stufftext_trust`, `changelevel_missing_map`,
  `headless_record`, `headless_game_dirs`, `dedicated_model_load`, `autosave`,
  `headless_client`, `stub_game` (only its map; it already brings its own
  progs). Some assert LibreQuake specifics (a file count, a model name), which
  moves with them.
- **Stay on LibreQuake** (monsters, doors, exits, real levels): the `agent_*`
  tests (`attack`, `goto`, `map`, `cmd`, `mcp`, `mcp_content`, `screen`),
  `nav_test` and `determinism_test`.
- Tests that skip without LibreQuake (`ignore: !haveLibreQuake` and the like)
  run everywhere once they move.

### Benchmarks

None move. Their checksums are recorded per LibreQuake map and must not change
unless behaviour does (AGENTS.md), and a box room measures nothing useful. The
2D rows of `tools/bench/render_bench.js` (`gfx.wad` and the palette) could run
on the base, but their numbers would change; that is a separate decision.

### CI and smoke

- **CI** keeps fetching LibreQuake (cached by SHA-256) for the content tests and
  benchmarks. What changes is that a fresh checkout or worktree with no data
  folder can run most of `deno task test`.
- **Browser smoke** (`tools/browser/smoke.js`, `requireLibreQuake`): a short
  base-only run (`?base=icaro`: boot, console open and closed, a menu, the HUD,
  the room on both backends) needs no fetch and fails fast; the LibreQuake map
  run stays.

### Aim and the intro page

Icaro is an engine that runs Quake rather than a Quake
engine, with Quake as the first game module. The base is the first content that
belongs to the engine: it lets the engine start, be tested and be shown without
a game's data, and it is the seed of "its own standard, later". It is still
Quake-shaped, because both game modules (`games/quake/` and `games/icaro/`) read
Quake's formats; one that didn't would bring its own base, built the same way.

The intro page (`apps/web/src/intro.ts`) asks before downloading
LibreQuake. The maintainer decided that the player chooses the content there
rather than only through `?base=`, which helps players and testing. As with
`?base=`, a value is checked against the known basedirs, never used as a path as
given. A first visit starts in the base and offers LibreQuake (Decisions), in
the launcher design/intro-design-2026-12.md
designs.

## Steps

Each step is one PR of about 20 files or fewer. File counts are estimates. Steps
1 to 5 used `icaro` as a working name; it was confirmed on 2026-12-03, before
step 7 wires `?base=`.

1. **Builder and the core files** (about 13 files). `tools/base/` (pak writer,
   build function, task shim), `content/base/` with LibreQuake's palette and licence
   text, `quake.rc`, the generated colormap, the `base-build` task in
   `deno.json`, `.gitignore`, `icaro` in `COM_RESERVED_GAMEDIRS`, and the
   modified-check exemption for Icaro's pak in `game_files.ts` (a deviation from id's
   `common.c`, noted in its comment and in the PR body). Tests for the 2 MiB
   size budget, contents and the exemption. `THIRD_PARTY.md` (the palette),
   `AGENTS.md` (Game data, Commands), the lint and check file lists.
2. **Console and 2D** (about 15 files). The glyph format and `conchars`,
   `conback`, `backtile`, `disc`, `net`, `turtle`, `gfx.wad` writer; a headless
   client boot test on the base (tier 1, and the 2D lumps of tier 2, with no
   missing-file warnings; the HUD lumps `sbarInit` loads at boot are step 3's,
   so the test names them and fails on anything else).
3. **Menus and HUD** (about 15 files). The large font, menu and screen pics, the
   HUD lumps, intermission pics, help page; the manifest test extended to every
   name in tier 2.
4. **Sounds** (about 20 files). The synthesiser, the WAV writer with `cue`
   chunks, the 13 clips as descriptions in `content/base/sound/`,
   `deno task base-render` writing them as `.wav` files, and a test that reads
   each through the engine's `getWavInfo`.
5. **Maps** (about 15 files). Move `tools/formats/synthetic_bsp.js` under `tools/base/`
   (its five test importers follow), the room generator, generated textures and
   lightmap, `start` and the second room; tests load both with the stub module's
   progs. The rooms have 15 `info_player_coop` spawns besides
   `info_player_start`, and 16 `info_player_deathmatch`.
6. **`progs.dat` and `player.mdl`** (about 10 files). `content/base/qc/`, compiled by a
   compiler at hand (at first at build time; since the later 2026-12-03 decision
   the compiled file is committed), packed by `base-build`; the exemption by
   marker file instead of the pinned hash. The model generator; a test that
   starts `start` with the Quake module, walks, jumps and changes level. The
   base QuakeC picks a spawn point for each player (`SelectSpawnPoint`, after
   id's QW `client.qc`) and moves a player who is in an arrival's way to a clear
   one (`spawn_tdeath`) (#605).
7. **Wiring** (about 12 files). `?base=icaro` (`url_config.ts`), the Vite
   plugin's in-memory build, `src/platform/deno/game_data.ts` and `TD_MountBase`,
   `headlessInit`'s `opts.base` path, `docs/librequake-content.md` and
   AGENTS.md. A browser check with `?base=icaro`.
8. **Tests onto the base** (two or three PRs of up to 20 files). The candidates
   above, one group at a time.
9. **Shipping** (about 8 files). The first public deployment of the pak:
   `client-build` and `build.js` (allowing exactly the base pak, by its path),
   `sw.js`, AGENTS.md's pak rule amended (the ban
   on committing paks stays) and `THIRD_PARTY.md`.
10. **Smoke** (about 4 files). The base-only run in `tools/browser/smoke.js`.
11. **Intro `-basedir` setting** (about 6 files). A basedir choice on the intro
    page (`intro.ts`, `main.ts`, `url_config.ts`), checked against the known
    basedirs like `?base=`, remembered like the intro's other choices, and its
    tests. A browser check.

design/intro-design-2026-12.md ("Steps")
widens step 9, keeps step 10, replaces step 11 with its launcher, and adds the
engine pak.

## Open questions for the maintainer

None left here. Decided on 2026-12-02 (see Decisions): deploying the pak, the
palette, `pop.lmp` and the size budget. Decided on 2026-12-03: the name and
layout (question 1), the `progs.dat` route (question 2, changed later that day),
the intro page's default (question 3), the engine pak (question 4) and the art
(question 5). The questions the intro design raised, decided on 2026-12-03, are
at the end of design/intro-design-2026-12.md.
