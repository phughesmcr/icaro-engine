# Fidelity audit, December 2026

A check of `engine-by-area.md` against the code and of ported behaviour against
its reference, area by area. Snapshot of `dev` at `ed534fa` (2026-12-10).
Nothing here is fixed yet; each finding is a candidate PR.

References, shallow clones:

- id `id-Software/Quake` `bf4ac42` (`WinQuake/`, `QW/`)
- QuakeSpasm `sezero/quakespasm` `13f16f2`
- Ironwail `andrei-drexler/ironwail` `d5979e2`
- Quakespasm-Spiked `Shpoike/Quakespasm` `qsrebase` `4c0c55f`

Each finding is judged against its layer's reference (AGENTS.md, Compatibility
and fidelity): id for vanilla behaviour, QuakeSpasm then Ironwail for the
community standard (protocols 666/999, BSP2, raised limits), Ironwail for the
2021 rerelease, Quakespasm-Spiked for QC extensions. Where `src/` follows id
and QuakeSpasm or Ironwail differ, and nothing settles which layer the
behaviour belongs to, the item is under [Decisions](#decisions), not ranked as
a bug.

## Method

Six readers took one or more areas each: Console, Sound and Model; Client;
Server; QuakeC and Net; Renderer; Platform. Each checked every row of its
areas in `engine-by-area.md` (files, functions, status) and fixed the wrong
ones in the same PR as this file, then spot-checked the ported behaviour that
players or content see: cvars and their defaults and flags, commands, QuakeC
builtins, protocol fields, physics, and message and file formats. A seventh
reader tried to refute every content-breaking finding by reading both sides
again.

Confidence: **read** means the reader read both the `src/` code and the C;
**inferred** means one side, or the effect on real content, was reasoned
rather than read or run. Nothing was run in a browser or against real mod
content.

Ranking: content-breaking first (a map, mod, demo, save or protocol stops
working or plays wrong), then visible differences (a player sees or feels
them), then cosmetic ones (console text, rare cases, maintainers only). Within
a tier, wider reach and smaller size come first. Size: **S** is a small,
local change with a test; **M** touches several functions or a format; **L**
is a feature.

## Content-breaking

CONTENT_BREAKING_PLACEHOLDER

## Visible

### V1. Rotating MOVETYPE_PUSH runs without the extension, and drops linear motion

- **Where:** Server. `src/core/server/sv_phys.ts` `SV_Physics_Pusher`,
  `SV_PushRotate`. Reference: `WinQuake/sv_phys.c` `SV_Physics_Pusher` (the
  rotate path is `#ifdef QUAKE2`); `Quakespasm-Spiked Quake/sv_phys.c`
  `SV_PushMove`.
- **Differs:** `src/` rotates any pusher with a non-zero `avelocity`. Vanilla,
  QuakeSpasm and Ironwail ignore `avelocity` on pushers; QSS rotates only when
  the progs asked for `DP_SV_ROTATINGBMODEL`, and then also applies
  `velocity`. `src/`'s `SV_PushRotate` moves angles only, so a pusher with both
  doesn't travel.
- **Who notices:** mods that set `avelocity` on a door or platform without the
  extension (it spins here only), and DP-style movers that rotate and move.
  Which shipped mods do either is inferred.
- **Size:** M. **Confidence:** read.

### V2. The deathmatch scoreboard's title and rows are offset differently

- **Where:** Client (HUD). `src/games/quake/sbar.ts`
  `Sbar_DeathmatchOverlay`. Reference: `WinQuake/sbar.c`
  `Sbar_DeathmatchOverlay` with `WinQuake/menu.c` `M_DrawPic`; Ironwail
  `Quake/sbar.c`.
- **Differs:** `src/` draws `gfx/ranking.lmp` at
  `8 + ((vid.height - 200) >> 1)` but the rows at `y = 40` with no offset.
  id's `M_DrawPic` offsets x only, and Ironwail draws both on one canvas. On a
  virtual screen taller than 200 the title moves down onto or below the rows.
- **Who notices:** every deathmatch player holding Tab, and at deathmatch
  intermission. Not checked in a browser.
- **Size:** S. **Confidence:** read.

### V3. Water opacity, shadows and r_novis are not saved

- **Where:** Renderer. `src/render/glquake.ts` `r_wateralpha`, `r_shadows`,
  `r_novis`. Reference: `QuakeSpasm Quake/gl_rmain.c` (all three
  `CVAR_ARCHIVE`); Ironwail `Quake/gl_rmain.c` (`r_wateralpha`, `r_novis`).
- **Differs:** `src/` declares them without `archive: true`, so the cvar
  registry never stores them. The advanced menu offers Water opacity and
  Shadows, and its comment says the change is saved.
- **Who notices:** anyone who sets either in the menu; it resets on reload.
- **Size:** S. **Confidence:** read.

### V4. Level names are cut to 39 characters

- **Where:** Client. `src/core/client/cl_parse.ts` `CL_ParseServerInfo`.
  Reference: `QuakeSpasm Quake/client.h` and Ironwail `levelname[128]`
  ("johnfitz -- was 40").
- **Differs:** `src/` keeps id's 40-byte limit
  (`str.substring(0, 39)`); the ported `Sbar_SoloScoreboard` already scrolls
  titles longer than 40 characters, so long titles scroll cut short.
- **Who notices:** players of custom maps with long titles (Tab, solo
  scoreboard).
- **Size:** S. **Confidence:** read.

### V5. The save and load menus have 12 slots, not 20

- **Where:** Client (menu). `src/games/shared/menu/menu_save.ts`
  `MAX_SAVEGAMES`. Reference: `QuakeSpasm Quake/menu.c` and Ironwail
  `MAX_SAVEGAMES 20` ("johnfitz -- increased from 12").
- **Differs:** `src/` has id's 12; saves `s12` to `s19` don't show in the
  menu, though `load` at the console still reads them.
- **Who notices:** players bringing QuakeSpasm saves or wanting more slots.
- **Size:** S. **Confidence:** read.

### V6. `record` while connected is refused

- **Where:** Client. `src/core/client/cl_demo.ts` `CL_Record_f`. Reference:
  `QuakeSpasm Quake/cl_demo.c` `CL_Record_f` (id's refusal is `#if 0`; it
  writes serverinfo, precaches, statics, baselines and signon to start the
  demo mid-game), Ironwail the same.
- **Differs:** `src/` prints "Can not record - already connected to server";
  QuakeSpasm and Ironwail start recording from the current point. The
  `demoplayback`/`demorecording` guards at the top are missing too.
- **Who notices:** anyone typing `record name` in a game, a common habit in
  source ports.
- **Size:** M. **Confidence:** read.

### V7. Key names from QuakeSpasm and Ironwail configs are rejected

- **Where:** Client and Platform (keys). `src/core/keys/key_tables.ts`
  `keynames`. Reference: `QuakeSpasm Quake/keys.c` and Ironwail `Quake/keys.c`
  `keynames`.
- **Differs:** `src/` lacks `BACKQUOTE` and `TILDE` (QuakeSpasm's read
  aliases for the console keys), `COMMAND`, and Ironwail's `CAPSLOCK`,
  `NUMLOCK`, `SCROLLLOCK`, `*_ALT`, `MISC1`, `PADDLE1`-`4`, `TOUCHPAD`,
  `JOY_BACK`, `JOY_START`. A `bind BACKQUOTE ...` line prints "isn't a valid
  key". `KP_*` and `DPAD_*` are absent by a documented choice (`in_web.ts`:
  the numpad maps to the shared key codes, as WinQuake's `scantokey` does).
- **Who notices:** players pasting a QuakeSpasm or Ironwail `config.cfg`.
- **Size:** S for the aliases, M for gamepad names that need new key codes.
  **Confidence:** read.

### V8. Player names lose Quake's high-bit characters

- **Where:** Server. `src/core/host/host_cmd.ts` `Host_Name_f`. Reference:
  `WinQuake/host_cmd.c` `Host_Name_f`.
- **Differs:** `src/` strips everything outside `\x20`-`\x7E` and turns an
  empty result into "player"; C only truncates to 15 characters and keeps
  bytes 128 to 255, the gold and red charset players use in names. `src/`
  also skips the `svc_updatename` broadcast when the name is unchanged. The
  stripping came in with a security commit; control characters are what it
  needs to remove, not the high half.
- **Who notices:** players with coloured or glyph names from other engines.
- **Size:** S. **Confidence:** read.

### V9. Mouse Y with +strafe in noclip moves forward, not up

- **Where:** Platform (input). `src/platform/browser/in_web.ts` `IN_Move`.
  Reference: `WinQuake/in_win.c` `IN_MouseMove`; QuakeSpasm and Ironwail
  `Quake/in_sdl.c` `IN_MouseMove`.
- **Differs:** C does `cmd->upmove -= m_forward.value * dmy` when strafe is
  held and `noclip_anglehack` is set; `src/` always changes `forwardmove`,
  though `host_state.noclip_anglehack` exists and `noclip` sets it. Already
  noted in `archive/port-review.md` as omitted, never fixed.
- **Who notices:** players flying in noclip with +strafe or mouse look off.
- **Size:** S. **Confidence:** read.

### V10. A player edict with movetype 11 doesn't move

- **Where:** Server. `src/core/server/sv_phys.ts` `SV_Physics_Client`.
  Reference: Ironwail `Quake/sv_phys.c` `SV_Physics_Client`
  (`case MOVETYPE_GIB: SV_Physics_Toss`).
- **Differs:** `src/` puts 11 with the unknown movetypes that don't move this
  frame (an FTEQW-style deviation); Ironwail, the rerelease reference, tosses
  it. Non-client entities with 11 already match Ironwail.
- **Who notices:** only if rerelease QC sets movetype 11 on a player (as the
  gib after death may); inferred, not checked in the rerelease QC.
- **Size:** S. **Confidence:** inferred.

## Cosmetic

| # | Area | `src/` | Reference | Differs | Who notices | Size |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | QuakeC | `src/core/progs/pr_print.ts` `PF_Format5_1f` (`ftos`, `vtos`, `PR_ValueString`) | `WinQuake/pr_cmds.c` `PF_ftos`, `PF_vtos` (`%5.1f`) | `toFixed(1)` rounds ties up (0.25 gives `0.3`; libc gives `0.2`) and drops the sign of -0; `NaN`/`Infinity` where C prints `nan`/`inf`. | Players reading HUD or centerprint numbers at exact quarters; mods that round-trip `vtos` through `stov`. | S |
| C2 | QuakeC | `src/core/progs/pr_exec.ts` `OP_MUL_V`; `pr_builtins.ts` `PF_normalize`, `PF_vlen`; `src/core/server/pr_cmds.ts` `PF_walkmove` | `WinQuake/pr_exec.c`, `WinQuake/pr_cmds.c` (`float` locals) | Double intermediates where C rounds to float32 (dot product, length, walkmove's yaw in radians). An ulp or so, but it can tip a boundary test on rare frames; AGENTS.md lists float32 rounding as behaviour to keep. | Deterministic runs compared with C; bench checksums. | S |
| C3 | QuakeC | `src/core/progs/pr_print.ts` `PR_UglyValueString` | `WinQuake/pr_edict.c` `PR_UglyValueString` (`%f`) | Save files and autocvar defaults write floats with `String()` (`0.10000000149011612`, `1e-7`) where C writes `0.100000`. Other engines still load them. | Anyone diffing `.sav` text; autocvar strings in the console. | S |
| C4 | Server | `src/core/server/sv_move.ts` `SV_NewChaseDir` | `WinQuake/sv_move.c` `SV_NewChaseDir`; QuakeSpasm `abs((int)deltay)` | Compares float distances where C truncates to int first, so near-equal axes swap in rare frames. | Monster chase direction in rare frames; AI determinism. | S |
| C5 | Server | `src/core/host/host_cmd.ts` `Host_Noclip_f`, `Host_Fly_f` | `QuakeSpasm Quake/host_cmd.c` `Host_Noclip_f`, `Host_Fly_f` (Ironwail the same) | Always toggle; QuakeSpasm sets on `noclip 1`/`noclip 0` and prints usage on extra args. `god` and `notarget` already take the argument. | Binds and scripts using `noclip 0` or `fly 1`. | S |
| C6 | Sound | `src/core/sound/snd_dma.ts` `S_Init` | `WinQuake/snd_dma.c` (`_snd_mixahead` archived) | `_snd_mixahead` isn't registered, so exec'ing an id or QuakeSpasm `config.cfg` prints "Unknown command". `snd_noextraupdate` is kept for exactly this reason. | Players importing a `config.cfg`. | S |
| C7 | Console | `src/core/console/` (not registered) | Ironwail `Quake/console.c` | `con_notifycenter`, `con_notifyfade`, `con_notifyfadetime`, `con_maxcols` don't exist; Ironwail configs print "Unknown command". | Ironwail users carrying configs over. | S |
| C8 | Client | `src/core/client/view.ts`, `src/core/draw/gl_screen.ts` | `QuakeSpasm Quake/view.c` `tracepos`; Ironwail `Quake/gl_screen.c` `cl_gun_x`/`y`/`z` | `tracepos` and the gun offset cvars aren't registered. | Mappers using `tracepos`; Ironwail gun-offset configs. | S |
| C9 | Client | `src/core/client/view.ts`, `src/core/common/v_roll.ts`, `src/core/draw/gl_screen.ts` | Ironwail `Quake/view.c`, `Quake/gl_screen.c` (`CVAR_ARCHIVE`) | `gl_cshiftpercent` and its four per-type cvars, `cl_bob`, `cl_rollangle` and `fov` aren't archived, as in id and QuakeSpasm; Ironwail archives them. | Players who change bob, roll, fov or flashes. | S |
| C10 | Console | `src/core/console/cvar_registry.ts` `#setInternal` | `QuakeSpasm Quake/cvar.c` `Cvar_SetQuick` (`CVAR_ROM`), `Quake/common.c` | No read-only flag: `registered` and `cmdline` can be set at the console or by QC `cvar_set`. WinQuake had none either. | Rarely anyone. | S |
| C11 | Console | `src/core/console/cmd_system.ts` `#alias` | Ironwail `Quake/cmd.c` `Cmd_Alias_f` | With no argument, prints id's listing; with one, Ironwail's. Mixed formats. | Console users. | S |
| C12 | Console | `src/core/console/cvar_registry.ts` `writeVariables` | Ironwail `Quake/cvar.c` `Cvar_RegisterVariable`, `Cvar_WriteVariables` | `config.cfg` lists archived cvars newest-first (WinQuake's prepended list, commented); QuakeSpasm and Ironwail sort them. | Someone diffing `config.cfg`. | S |
| C13 | Client | `src/games/quake/sbar.ts` `Sbar_IntermissionNumber` | `WinQuake/sbar.c` `Sbar_IntermissionNumber` | Uses `Math.abs`, so a negative count loses its minus sign. | Only mods that drive kills or secrets negative. | S |
| C14 | Net | `src/core/net/net_main.ts` `PrintSlist` | `WinQuake/net_main.c` `PrintSlist` (`%-15.15s %-15.15s %2u/%2u`) | Columns no longer line up with the header, and long names aren't cut. | Players running `slist`. | S |
| C15 | Server | `src/core/host/host_cmd.ts` `Host_Ping_f` | `WinQuake/host_cmd.c` `Host_Ping_f` (`%4i %s`) | Fixed two-space prefix, so the columns don't line up. | Players reading `ping`. | S |
| C16 | Platform | `src/core/common/com_args_host.ts` `CommandArgs.initArgv`; `src/core/pak/pak_fs.ts` | `WinQuake/common.c` `COM_InitFilesystem` (`-game` sets `com_modified`), `COM_CheckRegistered` | `-game` alone doesn't mark the game modified, so shareware data plus a mod with no pak of its own runs, where C stops with the registered-version error. | Shareware users only. | S |
| C17 | Platform | `src/core/pak/pak_format.ts` `loadPackDirectory`, `loadPackFile` | `QuakeSpasm Quake/common.c` `COM_LoadPackFile`, `COM_AddGameDirectory` | An empty pak is mounted and the `pakN` loop goes on; QuakeSpasm warns "has no files, ignored" and stops there. | Someone with a stray empty pak. | S |
| C18 | Platform | `src/core/common/path.ts` `COM_StripExtension`, `COM_FileBase` | `WinQuake/common.c`, `QuakeSpasm Quake/common.c` | Strips at a `.` in a directory name (`a.b/c` gives `a`); `COM_FileBase` doesn't return `?model?` for one-letter names. | Almost nobody. | S |
| C19 | Renderer | `src/render/r_part.ts` `R_BlobExplosion` | `WinQuake/r_part.c` `R_BlobExplosion` (`(rand()&8)*0.05`) | Lifetime is 1.0 to 1.35 s in eight steps; C's `&8` gives 1.0 or 1.4 s. | Watching a Spawn explode; demo comparisons. | S |
| C20 | Renderer | `src/render/gl_rlight.ts` `R_RenderDlight`, `R_RenderDlights` | `WinQuake/gl_rlight.c` `R_RenderDlight` | With `gl_flashblend 1`, the corona is still drawn when the view is inside the light, where C only adds the blend and returns. | Only with `gl_flashblend 1` (default 0). | S |
| C21 | Renderer | `src/render/gl_rmain.ts` `R_SetupAliasLighting` | `QuakeSpasm Quake/r_alias.c` `R_SetupAliasLighting` | With `gl_overbright_models 1` (the default) the gun's minimum light is applied before dynamic lights, in id's order, not after them as in QuakeSpasm. | Barely; the gun in a dark spot as a light passes. | S |
| C22 | Renderer | `src/render/r_part.ts` `R_DrawParticles` | `WinQuake/r_part.c` `R_DrawParticles` | Replaces a negative or over-0.5 s frametime with 0.016; C uses it as is. | Only after hitches and map changes. | S |
| C23 | Model | `src/games/quake/assets.ts` `fullLightModels` | `QuakeSpasm Quake/gl_model.c` `Mod_SetExtraFlags` | `boss.mdl` isn't in the fullbright list; only matters with `gl_overbright_models 0`, where `src/` follows id's flame-only list on purpose. | Fighting Chthon with overbright models off. | S |
| C24 | Server | `src/core/server/sv_user.ts` header | `QW/server/sv_user.c` `SV_RunCmd` | The Origin line doesn't list QW, though the file ports `SV_RunCmd`'s per-move loop, so `deno task layers --origins` undercounts QW. | Maintainers. | S |

## Decisions

In each of these `src/` matches id (or a deliberate choice) and QuakeSpasm or
Ironwail differ. They need a call on which reference governs before anyone
changes code.

DECISIONS_PLACEHOLDER

## Doc corrections in this PR

`engine-by-area.md` rows fixed in the same PR, by area:

- **Console:** the draw primitives are in `src/core/draw/`, not
  `src/core/client/`.
- **Client:** `client_host.ts` is in `src/core/host/` and the menu in
  `src/games/shared/menu/`; `cl_main.c` and `sbar.c` are Split, not Ported;
  `cl_demo.c` doesn't match QuakeSpasm (no recording while connected);
  `SpectatorMove` never runs (every caller passes spectator false); Ironwail's
  `cl_gun_x`/`y`/`z` aren't ported.
- **Server:** `sv_user.ts` runs each move of a `clc_move` as it reads it, QW
  `SV_RunCmd` style with WinQuake physics, so the QW `SV_RunCmd` row is
  Partial, not QuakeWorld; `SV_Frame` is QuakeWorld's name, WinQuake's is
  `Host_ServerFrame`; `sv_antilag.ts` added; `give` is in
  `src/games/quake/game.ts`.
- **QuakeC:** `traceline` takes id's four arguments (the gap is `tracebox`);
  `pr_cmds.c` also covers `pr_sprintf.ts`.
- **Net:** there is no `net_numlandrivers` (`NET_Init` fills `net_drivers`);
  the browser drivers are in `src/platform/browser/net/` and
  `src/platform/net/`; `net_main.c` is Split (`net_qsocket.ts`,
  `net_state.ts`).
- **Renderer:** `gl_rmain.c` is Split (`gl_frustum.ts`, `gl_rmirror.ts`);
  more files listed for `gl_rsurf.c` and `gl_warp.c`; the QSS `^` markup row
  was false and now names what `gl_draw.ts` does port (external images as QC
  pics); the FTE particle row's `src/` half was wrong; `r_lightmapwide` is
  settled with nothing to port.
- **Sound:** the QuakeSpasm `snd_codec.c` row moves to "Already in src/"
  (its codecs decode music, and `src/` plays every format, trackers through
  libopenmpt).
- **Model:** `MAX_MOD_KNOWN` is in `model_cache.ts`; Upstream columns
  completed.
- **Platform:** `sys_determinism.ts` is gone (`Sys_FloatTime` is in
  `sys.ts`); `default.cfg` follows Ironwail's `default_cfg.h`; `gl_vidnt.c`
  also covers `vid_state.ts` and `vid_vsync.ts`; the Ironwail `in_sdl.c` row
  adds the `gyro_*` cvars; the QSS `loc.c` `{#}` row moves to "Already in
  src/".

Counts: 149 rows become 147 (Sound and Platform lose one each); Server gains a
Partial and loses a Not ported; Platform loses a Partial; All Not ported is
58.

## Not covered

- The mission-pack HUDs, most of `cl_pred.c` and `menu.c`, gamma, and pitch
  drift (Client).
- Some Server functions were matched against the C from the reader's
  knowledge rather than reopened: the `sv_user.c` movement functions,
  `SV_movestep`, `kill`, `pause`, `status`, `color`.
- No FTEQW tree was on disk, so the FTE halves of the `traceline` and particle
  rows are unchecked.
- Nothing was run in a browser or against real mod content; who notices is
  reasoned from the code.
- `engine-map.md` still has the rows this PR corrects here (the NetQuake
  server section, `net_numlandrivers`, `SV_Frame`); it now says
  `engine-by-area.md` is current.
- Two candidate gap rows were not added: QuakeSpasm `cl_parse.c`'s Nehahra
  `U_TRANS` and Ironwail's console cvars (C7). Q64 BSP has no row either.
