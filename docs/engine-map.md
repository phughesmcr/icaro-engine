# Quake engine areas in this repo

GLQuake-style layout of WinQuake, QuakeWorld, QuakeSpasm, and Ironwail onto
src/. Filenames follow the C tree. The server tick, world drawing, and a missing
.c file do not. The room in server/ is a Deno harness around that same src/core
loop, not a second sv_*.c. Ironwail and sezero QuakeSpasm stay under Ironwail,
QuakeSpasm, and Partial. QuakeSpasm-Spiked and FTE are the next section, under
those filters, still above the file census. A gap both forks share is one row
tagged QSS and FTE. The same rows grouped by engine area are in
`engine-by-area.md`, which
was rechecked against the code on 2026-12-10: where the two differ,
`engine-by-area.md` is current.

## The server is NetQuake

`src/core/server/sv_user.ts` keeps WinQuake's physics but runs each move of a
`clc_move` as it reads it, as QuakeWorld's `SV_RunCmd` does
(`QW/server/sv_user.c`). There is no `SV_PlayerMove` in id sources. Of
QuakeWorld's server, delta-compressed usercmds and pmove are not ported. Client
prediction is QuakeWorld, in `src/core/client/pmove.ts` and `cl_pred.ts`.

## Drawing and collision are different files

`src/render/gl_world_*.ts` draws the world. Collision is
`src/core/server/world.ts`. Only `src/app/` imports `src/render/`. The frame
path is `SCR_UpdateScreen`, `V_RenderView`, `src/app/render_browser.ts`, then
`R_RenderView`. Lightmaps are built in `GL_BuildLightmaps` on `R_NewMap`.

## Not ported is not one bucket

In the WinQuake and QuakeWorld census, a C file with no twin is stock behaviour
this tree already matches, a job the web platform replaced, a QuakeWorld-only
gap, or the software renderer left out on purpose. Ironwail and QuakeSpasm
features that src/ does not have, including partial ports, are the
community-port section. QuakeSpasm-Spiked and FTE, including rows tagged QSS and
FTE, are the section under those filters. Demo rewind is the Ironwail
`cl_demo.c` row there. `gl_softemu.ts` is a palette post-process, not a software
rasterizer.

PF_Fixme slot #5 `setabssize` and slots #63–66 `changepitch`, `TraceToss`, and
`WaterMove` match WinQuake `pr_cmds.c`, whose bodies are behind `#ifdef QUAKE2`;
Icaro's #64 is Quakespasm-Spiked's `tracetoss`. `setcolor` is not an id Quake
builtin. `PF_checkextension` answers as Quakespasm-Spiked for the names whose
builtins Icaro has (`pr_qcextensions`).

## Counts

Counts are rows in this map, not source files.

| Count | Rows |
| --- | --- |
| 84 | Census rows |
| 61 | Ported, split, or merged |
| 8 | Replaced |
| 15 | QuakeWorld or software |
| 16 | Ironwail and QuakeSpasm not ported |
| 14 | Ironwail and QuakeSpasm partial |
| 29 | Spike and FTE not ported |
| 4 | Spike and FTE partial |

Census: 34 ported, 24 split, 3 merged, 8 replaced, 7 QuakeWorld, 1 partial
(QuakeWorld's SV_RunCmd), 7 software groups (71 WinQuake .c files). Those add to
84. Ironwail and sezero QuakeSpasm: 11 not ported, 7 partial, 5 not ported, 7
partial. Those add to 30. QuakeSpasm-Spiked and FTE: 6 shared not ported, 3
shared partial, 12 QSS not ported, 1 QSS partial, 11 FTE not ported. Those add
to 33. Shared rows are tagged QSS and FTE and counted once.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

## Where each area lives

Each row is a directory and the Quake pieces stored there. server/ calls the
src/core loop; it does not contain another sv_*.c.

Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/core/server/` | sv_main, sv_phys, sv_move, sv_user, sv_send, world, server.h, progdefs, server builtins, and Icaro's sv_antilag. QW sv_nchan reliable-buffer behaviour is inside sv_main.ts SV_UpdateToReliableMessages, not its own file. |
| `src/core/client/` | cl_*, view, chase, QW pmove and cl_pred. |
| `src/core/progs/` | Interpreter, edicts, progs.dat, shared builtins, sv_qcvm and cl_qcvm. |
| `src/core/console/` | console, cmd, cvar (`ConsoleSystem`, `CommandSystem`, `CvarRegistry`, `ConsoleHost`, `cbuf`, `cmd_args`, `con_buffer`, `con_tab`, `con_draw`, `sprintf`). |
| `src/core/common/` | `common.ts`, `SizeBuf` (`sizebuf.ts`), `msgRead*` (`msg.ts`), `msgWrite*` (`msg_io.ts`), `msg_state.ts`, `CommandArgs` (`com_args_host.ts`, `com_args.ts`, `com_args_state.ts`), `ComParser`/`comParse` (`parse.ts`, `parse_state.ts`), `LocalizationStore` (`loc_store.ts`, `loc.ts`, `unicode_translit.ts`), `link.ts`, `path.ts`, `wordwrap.ts`, `con_print.ts`. |
| `src/core/pak/` | `PakFileSystem` (`pak_fs.ts`), binary `.pak` format/validation/CRC/Latin-1 (`pak_format.ts`), lazy disk/HTTP-Range/Blob readers (`pak_readers.ts`), and `COM_*` facade (`pak.ts`). |
| `src/core/keys/` | `KeySystem` (`key_system.ts`), keybinding table (`key_bindings.ts`), console/chat editor & history (`key_editor.ts`), `keys.ts`, `key_state.ts`, `key_tables.ts`. |
| `src/core/host/` | host, host_cmd, host state and errors, and the `ClientHost` and server-context ports. |
| `src/core/sound/` | snd_dma, snd_mem, the UMX reader, the underwater worklet, and sound state. |
| `src/core/draw/` | What core draws through, without `three`: the `Renderer` port (`render_port.ts`, `render.ts`, `r_bind.ts`), gl_draw, gl_screen, fog state, efrags (`gl_refrag.ts`), texture filters, image and WAD loading. |
| `src/core/game/` | The game-module interface (`game_module.ts`) and its client hooks (`game_client.ts`). |
| `src/core/net/` | net_main, the loopback driver, qsockets. |
| `src/core/model/` | `ModelCache` (`model_cache.ts`, `model.ts`, `mod_shared.ts`, `model_state.ts`, `mod_types.ts`), BSP (`mod_brush.ts`, `bsp_bspx.ts`, `bsp_external.ts`, `bsp_geometry.ts`, `bsp_tree.ts`), alias (`mod_alias.ts`), and sprite (`mod_sprite.ts`). WinQuake model.c and gl_model.c are merged here. GPU upload is src/render/gl_model_upload.ts. |
| `src/render/` | GLQuake on Three.js (WebGPU, WebGL2 fallback). gl_world_*.ts draws the world. Lightmaps are built in GL_BuildLightmaps on R_NewMap. Only src/app/ imports this folder. |
| `src/games/quake/` | Status bar, HUD, menu skins, item bits, default cfg. |
| `src/games/shared/` | Temp entities (cl_tent.c), protocol re-exports, HUD and menu cvars; the menus are in `menu/`. |
| `src/platform/` | sys and vid state; the ports core calls (`ports/`) and the net channel and framing (`net/`). `browser/` holds the browser host, with its WebTransport, WebSocket and WebRTC drivers in `net/`, touch controls in `touch/`, and CD and tracker music in `audio/`. |
| `src/app/` | Boot, renderer bridge (render_browser.ts), net driver registration (net_browser.ts). Frame path: SCR_UpdateScreen, V_RenderView, render_browser.ts, R_RenderView. |
| `server/` | Thin Deno harness that calls the same src/core server loop. Not a second sv_*.c. |

This file lists every row. The canvas filters are the sections below: All,
Ported, Replaced, QuakeWorld, Software, Ironwail, QuakeSpasm, QuakeSpasm-Spiked,
FTE, and Partial.

Ported includes split and merged census rows. Replaced, QuakeWorld, and Software
are the WinQuake and QuakeWorld census. Ironwail, QuakeSpasm, and Partial are
the sezero community-port deltas. QuakeSpasm-Spiked and FTE are the later forks.
Partial also shows partial rows from those forks. A shared gap is one row.

## QuakeSpasm-Spiked and FTE

Spike's fork and FTEQW, kept apart from the sezero QuakeSpasm and Ironwail
lists. A gap both engines share is one row tagged QSS and FTE.

Feature rows for those two trees, not a file-by-file census of either.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

### Shared by QSS and FTE

Gaps both engines share. Each row is tagged QSS and FTE and listed once.
Not-ported and partial rows share this table.

| Tag | Status | Where | Gap | In src/ |
| --- | --- | --- | --- | --- |
| QSS and FTE | partial | pr_builtins.ts | PF_checkextension answers as QSS for the names whose builtins src/ has (D10). Mods that gate on EXT_CSQC, or DP_SV_ROTATINGBMODEL still take the fallback. | Many of those builtins already exist. Rotating .avelocity push is in sv_phys.ts. As in QSS (PR_CanPushRotate), a progs that asks for DP_SV_ROTATINGBMODEL turns it on; otherwise avelocity is ignored, with one warning. The check still answers false, because world.ts doesn't clip rotated brush models. |
| QSS and FTE | not ported | pr_cmds.ts | tracebox (#90; QSS pr_ext.c PF_tracebox, FTE PF_traceboxdp), and FTE's PF_svtraceline, which passes its third argument whole to World_Move as MOVE_* bits (3 world only, 4 model meshes, 16 triggers, 32 everything, 64 lag-compensated, 128 entity chain, 256 other only), takes self as the ignore entity in a 3-argument call and mins/maxs in a 6-argument call, and sets trace_endcontents, trace_surfaceflags, trace_dphittexturename and the other DP/FTE trace globals. Also: QSS keeps id's four arguments (SV_Move uses type & 3, plus MOVE_HITALLCONTENTS 1<<9). The trace runs in server world collision. The missing piece is the builtin. | traceline takes id's four arguments (v1, v2, nomonsters, ignore entity) and zeroes NaN vectors, as QuakeSpasm does; nomonsters goes to SV_Move unmasked, whose === tests make 3, or 1 with a higher bit set, a normal trace that hits monsters (FTE: world only). Only id's trace globals are set. No tracebox. |
| QSS and FTE | not ported | QSS pr_ext.c, FTE pr_cmds.c | te_gunshot, te_spark, and the other QC temp-entity helpers (QSS registers #405 to 433 as well as FTE). Also: The effects would be temp entities on the client. The gap is the builtin set. | Not in the builtin set. |
| QSS and FTE | not ported | file builtins | whichpack and search_begin. | FRIK_FILE's fopen, fgets, fputs and fclose are in pr_files.ts. |
| QSS and FTE | not ported | find builtins | findfloat, findchain, findflags, findradius_list, and copyentity. | findradius still uses .chain. |
| QSS and FTE | not ported | bitshift | bitshift. | Not in the builtin set. |
| QSS and FTE | partial | bsp_bspx.ts, bsp_external.ts | BSPX lumps past RGBLIGHTING: LMSHIFT / LMOFFSET, DECOUPLED_LM, LMSTYLE16, LIGHTING_E5BGR9, LIGHTINGDIR, LIGHTGRID_OCTREE, BRUSHLIST, VERTEXNORMALS / FACENORMALS, and ENVMAP. | Those lumps are ignored. RGBLIGHTING is ported. |
| QSS and FTE | partial | cl_parse.ts, cl_fte.ts | No FTE PEXT handshake, so Icaro joins no server with extensions and never sends them. | A demo with FTE extensions plays: replacement entity deltas, their stats and PROTOCOL_VERSION_FTE baselines. Protocols are 15, 666, 999, and PROTOCOL_ICARO (1015). CL_FindReader picks the reader. |
| QSS and FTE | partial | cl_csqc.ts | Missing renderscene, setproperty, getentity, getinputstate, runstandardplayerphysics, UpdateView, InputEvent, Parse_Event, Parse_Damage, Parse_Print, particleeffectnum, setattachment, and getentitytoken. | CSQC is HUD-only: CSQC_Init, DrawHud, DrawScores, Shutdown, plus draw and stat builtins. |

Spike's modernisation fork, pr_ext.c ~9k lines, not sezero QuakeSpasm.

### QuakeSpasm-Spiked not ported

QuakeSpasm-Spiked behaviour with no port. Each row is Shpoike/Quakespasm
qsrebase only. Shared gaps stay in the table above. MD3 stays on the Ironwail
gl_model.c row.

| Status | Where | Gap | In src/ |
| --- | --- | --- | --- |
| not ported | cmd.c, protocol.h | Protocols BJP3 (10002) and DP7 (3504), plus the cmd pext and cmd protocols handshake. | Not in the protocol set. |
| not ported | cl_nopext | cl_nopext. | Not in src/. |
| not ported | pr_ext.c | multicast, registercvar, forceinfokey, and globalstat. | Not in the builtin set. infokey (#80, as QSS) and infokeyf are in pr_cmds.ts. |
| not ported | pr_ext.c | checkbuiltin and builtin_find. | Not in the builtin set. |
| partial | r_part_fte.c | effectinfo .cfg particle scripts and r_particledesc. | part_script.ts, part_effectinfo.ts and r_part_script.ts: r_part configs, DarkPlaces effectinfo.txt, rain, snow, temp entities, svc_particle, model trails, particleeffectnum, pointparticles, trailparticles, entity trail and emit effects and clipping against brush entities. No beams or decals. |
| not ported | menu.c | MenuQC, a third VM (cls.menu_qcvm, m_draw, m_toggle). | No menu_qcvm in src/. |
| not ported | fs_zip.c | pakN.pk3, .kpf, and zip mounts. | pak.ts is .pak only. The QuakeEX.kpf loc fallback is already the sezero QuakeSpasm partial. This row is the general archive mount. |
| not ported | snd_voip.c | Opus voice and PEXT2_VOICECHAT. | Not in src/. |
| not ported | protocol_defs.ts | SND_FTE_* sound fields: time offset, pitch, velocity, and loop. | Fitz SND_LARGEENTITY and SND_LARGESOUND only. |
| not ported | movement cvars | sv_nqplayerphysics, pm_bunny*, pm_slidefix, and sv_airaccelerate. | cl_nopred is ported in cl_main.ts. Those cvars are not. |
| not ported | gl_model.c | MAX_MOD_KNOWN 8192. | src/core/model/model_cache.ts uses 2048, on purpose (QuakeSpasm and Ironwail use 4096). |
| not ported | gl_model.c | IQM and r_replacemodels. | MD5 is ported. MD3 is already the Ironwail gl_model.c row, so it is not repeated here. |

### QuakeSpasm-Spiked partial

QuakeSpasm-Spiked behaviour ported only in part. Each row is in src/ only in
part.

| Status | Where | Gap | In src/ |
| --- | --- | --- | --- |
| partial | gl_model_upload.ts | gl_load24bit, and _pants and _shirt skin groups. | _glow and _luma are ported. |

### QuakeSpasm-Spiked already in src/

set, seta, and cvarCreate (cvar.ts cites Quakespasm-Spiked cvar.c), BSPX
RGBLIGHTING, protocols 666 and 999, clientstat, HUD CSQC draw, DP math and FRIK
strings that pr_extbuiltins already implements, pr_checkextension cvar (default
1), and checkextension's answers (see the shared row), external _glow and _luma, external images as
QC pics (gl_draw.ts), trigger-touch
fix in world.ts, unsigned clipnode children in bsp_tree.ts and Mod_MakeHull0 in mod_brush.ts. These are in src/, so they are confirmation items, not gap
rows. Its ^ colour markup (pr_ext.c PR_Markup_Parse) is not in src/: gl_draw.ts
Draw_MarkupStringEx takes only the leading \1 or \2 and draws ^ codes as
written, as Ironwail (which compiles the markup out) does. Its ex_centerprint,
ex_bprint and ex_sprint placeholders are in src/ too: "{#}" means {N}, which
parseArg (loc_store.ts) accepts.

Confirmation list for features already in src/. Source: Shpoike/Quakespasm
qsrebase and fte-team/fteqw, compared with src/, December 2026, on top of the
earlier WinQuake (127 .c), QuakeWorld (109 .c), Ironwail, and sezero QuakeSpasm
passes.

FTEQW is a multi-game engine. This list is Quake and QuakeWorld content only.

### FTE not ported

FTE behaviour with no port. Each row is fte-team/fteqw only, beyond the shared
table. PF_svtraceline extra flags stay on the shared traceline row.
DP_SV_ROTATINGBMODEL stays on the shared checkextension row.

| Status | Where | Gap | In src/ |
| --- | --- | --- | --- |
| partial | client/p_script.c, p_classic.c | svc_particle and QC particle() go through the scripted system (PScript_RunParticleEffect): a loaded config's `pe_<colour>` effect, else pe_size3 (count over 130), pe_size2 (over 20) or pe_default, colour & ~7 with 8 random; count 255 runs pt_explosion. With no config, the defaults of a PSET_CLASSIC build (r_particlesystem "script", r_particledesc "classic"; without PSET_CLASSIC r_particledesc is "") hand everything to p_classic.c Classic_RunParticleEffect, id's NQ maths scaled by r_part_density (1). Per-map `particles/map_<name>.cfg`, r_part, particleeffectnum, pointparticles and trailparticles restyle or add effects. | As QSS: a loaded config's `pe_*` effects (`te_explosion` for count 255) take svc_particle, else id's (cl_parse.ts CL_ParseParticleEffect, part_script.ts PScript_RunParticle, r_part.ts R_RunParticleEffect), without r_part_density. No svcfte_particle2/3/4. |
| not ported | pr_cmds.c | addprogs and externcall (FTE_MULTIPROGS), isbackbuffered, uri_get, digest_hex, and sleep, fork, and abort. | Not in the builtin set. |
| not ported | pr_cmds.c | PF_lightstyle RGB vector (PEXT_LIGHTSTYLECOL). | PF_lightstyle is 2-arg. |
| not ported | pr_cmds.ts | String clientstat. PR_CustomStat rejects ev_string. | SV_WriteStats can send strings. Numeric clientstat is ported. |
| not ported | sv_phys.c | sv_gameplayfix_* suite: stepdown, trappedwithin, multiplethinks, and honest tracelines. | Distinct from the Ironwail cvars sv_gameplayfix_elevators and sv_gameplayfix_random. setmodelrealbox is not needed: setmodel gives an alias model its real bounds, as QuakeSpasm (Mod_CalcAliasBounds). |
| not ported | protocol extensions | PEXT_CHUNKEDDOWNLOADS, PEXT_SHOWPIC, and PEXT_CUSTOMTEMPEFFECTS / CSQC_Parse_TempEntity. | Not in src/. |
| not ported | CSQC | skel_* skeletal CSQC, and shaderforname / forceshader (FTE_GFX_QUAKE3SHADERS). | Not in the HUD CSQC VM. |
| not ported | EXT_DIMENSION_* | EXT_DIMENSION_* visibility layers. | Not in src/. |
| not ported | pr_cmds.c | timeofday and PF_calltimeofday. | Not in the builtin set. |
| not ported | specs/spawning-entities-from-external-bsps.md | Spawning entities from external BSPs. | This is not BSP2. BSP2 is ported. |
| not ported | builtins | stuffcmdflags and pointcontentsmask. | Not in the builtin set. |

### FTE partial

None.

### FTE already in src/

core SSQC, Ironwail-class extension builtins that are implemented, HUD CSQC,
numeric clientstat, BSP2 and 2PSB, .lit, BSPX RGBLIGHTING, fog, skyboxes,
protocols 15, 666, and 999, PROTOCOL_ICARO, QuakeWorld client prediction,
NetQuake server think, rotating movers. These are in src/, so they are
confirmation items, not gap rows.

Confirmation list for features already in src/. Source: Shpoike/Quakespasm
qsrebase and fte-team/fteqw, compared with src/, December 2026, on top of the
earlier WinQuake (127 .c), QuakeWorld (109 .c), Ironwail, and sezero QuakeSpasm
passes.

## Community-port gaps

What Ironwail or sezero QuakeSpasm does that src/ does not. QuakeSpasm-Spiked
and FTE are under those filters. The WinQuake and QuakeWorld census is under
File verdicts.

### Already ported from these trees

Fog and skyfog, Skyboxes, BSP2, .lit, Colored light, Protocols 666 and 999, LOC
text via COM_LoadFile, CSQC, Extension builtin table, MD5 (r_enhancedmodels),
Entity alpha, External png, tga, and jpg, Autosave, Chase camera,
host_timescale, Viewmodel cvars
(r_viewmodel_quake and cl_gun_fovscale), r_litwater, r_waterwarp, Anisotropy, vid_vsync,
Dynamic resolution, scr_conscale, Tab completion, Demo pause (cls.demopaused),
snd_umx, bgmusic order, the snd_codec.c music
codecs, external_vis and external_ents, sv_altnoclip movement
(the default differs), Noclip. These are in src/, so they are confirmation
items, not gap rows.

QuakeSpasm volumetric fog is an empty stub in both trees. QuakeSpasm has no demo
rewind and no sv_gameplayfixes, so neither is a QuakeSpasm gap. Demo rewind is
the Ironwail cl_demo.c row.

Confirmation list for features already in src/. Source: Ironwail
/tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake, compared with src/
Origin headers and symbol searches, December 2026.

### Ironwail not ported

Ironwail behaviour with no port. Each row is Ironwail behaviour src/ does not
have. Skybox load, MD5, and demo pause are already ported and stay off this
table.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

| Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- |
| not ported | host_cmd.c | Host_Loadgame_f accepts SAVEGAME_VERSION_KEX 6. | host_cmd.ts accepts save version 5 only. |
| not ported | sv_phys.c | sv_gameplayfix_elevators nudges a rider up when a lift would crush them. | sv_phys.ts SV_PushMove blocks the rider. |
| not ported | pr_cmds.c | sv_gameplayfix_random and the PF_random formula. | PF_random uses Sys_Random() in pr_builtins.ts. |
| not ported | gl_model.c | Mod_LoadMD3Model, and r_enhancedmodels_priority "md3,md5". | MD5 is ported. MD3 is not, in mod_alias.ts. |
| not ported | sv_main.c | sv_netsort keeps the nearest edicts when the client entity cap is hit. | No sv_netsort in sv_main.ts. |
| not ported | cl_demo.c, keys.c, gl_screen.c | demospeed, CL_AdvanceTime, CL_UpdateDemoSpeed, demo speed keys, SCR_DrawDemoControls, and negative demospeed rewind. | cl_demo.ts plays forward at 1x and can pause. Rewind is Ironwail-only. |
| not ported | gl_sky.c | r_skyalpha, r_fastsky, and skywind. | Skybox load is ported in gl_sky.ts. Those commands are not. |
| not ported | gl_rmain.c | r_oit, r_alphasort, and gl_zfix. | No those cvars under src/render/. Three.js transparency is used instead. |
| not ported | snd_dma.c | snd_filterquality. | Not in snd_dma.ts. |
| not ported | host.c | map_checks and Map_Checks_f. | Not in src/. |
| not ported | host_cmd.c | HTTP add-on mod list and KEX CDN install. | Not ported. The web build uses its own data path. |

### Ironwail partial

Ironwail behaviour ported only in part. Each row is in src/ only in part. The
src/ column is the missing piece.

| Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- |
| partial | gl_fullbrights | A cvar controls fullbright textures. | The behaviour is always on. There is no cvar. |
| partial | image.c | png, jpg, tga, pcx, and lmp, including loose server files. Skybox load is not limited to tga. | png, jpg, and tga from paks. No pcx or lmp. Image_FindExternal skips loose server files. Sync skybox load is tga only. |
| partial | in_sdl.c | joy_invert, joy_sensitivity_*, joy_flick*, joy_swapmovelook, joy_deadzone_trigger, joy_device, and gyro_* (gamepad gyro). | in_web.ts has deadzone, outer threshold, exponent, rumble, and enable. |
| partial | host_cmd.c maps list | The maps list also prints the level title from Mod_LoadMapDescription. | The maps list prints filenames only. |
| partial | scr_conwidth | scr_conwidth sets the console width. | scr_conscale exists in gl_screen.ts. scr_conwidth does not. |
| partial | menu.c | ui_live_preview, ui_mouse_sound, ui_sound_throttle, and ui_search_timeout. | ui_mouse is ported. Those four cvars are not. |
| partial | r_showbboxes | Filters, links, and health colors on entity boxes. | Basic 0/1/2 in gl_rdebug.ts. Those extras are not. |

### QuakeSpasm not ported

QuakeSpasm behaviour with no port. Each row is QuakeSpasm behaviour src/ does
not have. r_fastsky, r_skyalpha, scr_conwidth, and pcx are Ironwail rows and are
not repeated here. r_litwater is ported.

| Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- |
| not ported | gl_warp.c, r_world.c | r_oldwater. | r_litwater is ported in gl_water.ts. r_oldwater is not. |
| not ported | gl_warp.c | r_waterquality. | Not in src/. |
| not ported | gl_rmain.c | r_oldskyleaf. | Not in src/. |
| not ported | r_part.c | r_quadparticles. | Particle style is r_particles 0/1/2 in r_part.ts. |
| not ported | host.c, gl_rmisc.c | devstats, plus r_drawflat, r_pos, r_stereo, and r_stereodepth. | Not in src/. |

### QuakeSpasm partial

QuakeSpasm behaviour ported only in part. Each row is in src/ only in part.
external_textures staying on is intentional. sv_altnoclip movement is ported;
the default differs.

| Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- |
| partial | gl_model.c | r_noshadow_list and MOD_NOSHADOW skip shadows on listed models. | MOD_NOLERP is ported in mod_alias.ts. gl_rmain.ts still draws shadows for every alias model. |
| partial | gl_model.c | MOD_FBRIGHTHACK forces flames bright. | progs/boss.mdl is missing from src/games/quake/assets.ts fullLightModels. |
| partial | gl_model.c | external_textures can disable loose texture lookup. | bsp_external.ts always uses Icaro's external rules. Intentional. |
| partial | common.c | LOC_LoadFile falls back to localization/loc_*.txt inside QuakeEX.kpf. | loc.ts uses COM_LoadFile only. |
| partial | host_cmd.c | maps &lt;gamedir&gt; and maps_mod. | maps is the Ironwail substring filter. There is no maps_mod in host_cmd.ts. |
| partial | gl_screen.c | fov_adapt can disable Hor+. | gl_screen.ts SCR_CalcRefdef always applies Hor+. |
| partial | sv_user.c | sv_altnoclip defaults to "1". | The default is "0" in sv_user.ts. The movement is ported. |

## Undecided

These comparisons stayed open, so they are not rows. Alpha pass order versus
Ironwail R_GetEffectiveAlphaMode is not settled. The KEX save body after the
version-6 header is separate from the version check in the Ironwail host_cmd.c
row. Which shipped maps need LMSHIFT versus RGBLIGHTING is open. FTE demo and
server join without PEXT is open.

Settled: r_lightmapwide is QuakeSpasm's read-only flag for its 10-bit packed
lightmap upload; gl_lightmap.ts scales raw 8-bit samples by the lightstyles in
the world shader, so there is nothing to port.

## File verdicts

Ported matches the upstream named on that row. Split and merged mean one C file
became several modules, or several C files became one. Replaced means the
browser, Three.js, or the JS heap does the job. QuakeWorld and the software
renderer are the census gaps. QuakeSpasm-Spiked, FTE, and the Ironwail and
sezero QuakeSpasm deltas are the sections above.

Groups follow the C architecture.

### Ported and split

#### Server

**Server symbols.**

Each row is a server C file and the module that holds that symbol. sv_user.ts
keeps WinQuake's physics and runs each move of a clc_move as it reads it.

| Verdict | C file | Symbol | In this repo | Upstream |
| --- | --- | --- | --- | --- |
| Merged | sv_main.c, QW sv_ents.c, QW sv_nchan | SV_Init, spawn, signon, baselines, PVS, client messages, and delta entities. Reliable-buffer updates are SV_UpdateToReliableMessages in this file. | src/core/server/sv_main.ts | WinQuake; QuakeWorld |
| Split | sv_main.c (event messages) | Particles, sounds, prints, and datagram marks, split out of sv_main.c. | src/core/server/sv_send.ts | WinQuake |
| Ported | sv_phys.c | SV_Physics, movetypes, SV_PushMove, SV_Impact, SV_RunThink. | src/core/server/sv_phys.ts | WinQuake |
| Split | sv_phys.c (sv_gravity) | sv_gravity, shared with the client, split out of sv_phys.c. | src/core/common/phys_cvars.ts | WinQuake |
| Ported | sv_move.c | SV_movestep, SV_CheckBottom, SV_MoveToGoal, SV_NewChaseDir. | src/core/server/sv_move.ts | WinQuake |
| Ported | sv_user.c | SV_ClientThink, SV_AirMove, SV_WaterMove, SV_UserFriction, SV_RunClients. Each move of a clc_move runs as it is read (QW SV_RunCmd row below). id sources have no SV_PlayerMove. | src/core/server/sv_user.ts | WinQuake |
| Ported | world.c | SV_Move, SV_LinkEdict, hulls, areanodes. Collision only. Drawing is src/render/gl_world_*.ts. | src/core/server/world.ts | WinQuake |
| Split | server.h | server_t, client_t, sv, svs, and the limits, split across the two modules. | src/core/server/server.ts, src/core/common/engine_defs.ts | WinQuake |
| Ported | host.c (server tick) | Host_ServerFrame, as in WinQuake. QuakeWorld's name for this tick is SV_Frame. | src/core/host/host.ts | WinQuake |
| Ported | host_cmd.c | map, changelevel, save and load, prespawn, spawn, begin, pause. | src/core/host/host_cmd.ts | WinQuake |
| Ported | QW net_chan.c (rate only) | SV_RateCanPacket and SV_RateCharge follow Netchan_CanPacket. The QW packet format is not ported. | src/core/server/sv_main.ts | QuakeWorld |

#### Client

**Client symbols.**

Each row is a client C file and the module that holds that symbol. pmove.ts and
cl_pred.ts are QuakeWorld prediction. cl_demo.ts matches WinQuake; QuakeSpasm's
record while connected is not ported.

| Verdict | C file | Symbol | In this repo | Upstream |
| --- | --- | --- | --- | --- |
| Split | client.h | client_state_t, client_static_t, usercmd_t, and kbutton_t, split across the three modules. | src/core/client/client.ts, cl_state.ts, src/core/host/client_host.ts | WinQuake |
| Split | cl_main.c | CL_Init, connect, signon, CL_ReadFromServer, CL_SendCmd. Cvars shared with cl_input.c (cl_shownet, lookspring, lookstrafe, freelook, cl_forwardspeed) are cl_shared.ts. | src/core/client/cl_main.ts, cl_shared.ts | WinQuake |
| Ported | cl_parse.c | CL_ParseServerMessage and the svc_* handlers. | src/core/client/cl_parse.ts | WinQuake |
| Ported | cl_input.c | CL_SendMove, CL_BaseMove, CL_AdjustAngles, and +forward. | src/core/client/cl_input.ts | WinQuake |
| Ported | cl_tent.c | CL_ParseTEnt, beams, and temp-entity effects. | src/games/shared/cl_tent.ts | WinQuake |
| Ported | cl_demo.c | Forward play and pause via demopaused. Matches WinQuake. QuakeSpasm's record while connected is not ported: CL_Record_f still refuses. Rewind is Ironwail-only. | src/core/client/cl_demo.ts | WinQuake; QuakeSpasm |
| Split | view.c | V_RenderView, V_CalcRefdef, bob, kick, and blend. Roll is v_roll.ts. | src/core/client/view.ts, src/core/common/v_roll.ts | WinQuake |
| Ported | chase.c | Chase camera. This is WinQuake chase.c, not QuakeWorld cl_cam.c. | src/core/client/chase.ts | WinQuake |
| Ported | gl_screen.c | SCR_UpdateScreen, centerprint, loading plaque, and refdef size. | src/core/draw/gl_screen.ts | GLQuake |
| Split | gl_screen.c (HUD) | Quake HUD layout, split out of gl_screen.c. | src/games/quake/gl_screen_hud.ts | GLQuake |
| Split | sbar.c | Sbar_Draw, face, ammo, inventory, and intermission. The pics, frag sort and Sbar_DrawNum shared with the modern HUD are sbar_common.ts; the shared globals are sbar_state.ts. | src/games/quake/sbar.ts, sbar_common.ts, sbar_state.ts | WinQuake |
| Split | console.c | Con_Printf, Con_Draw, notify, tab completion, buffer, and sprintf. Draw primitives sit under src/core/client/. | src/core/console/console.ts, console_host.ts, console_system.ts, con_buffer.ts, con_tab.ts, con_draw.ts, con_state.ts, sprintf.ts | WinQuake; QuakeSpasm; Ironwail |
| Split | keys.c | Key_Event, bindings, line editor, history, and Key_StringToKeynum (`KeySystem`, `KeyBindings`, `KeyEditor` + thin facade). | src/core/keys/keys.ts, key_state.ts, key_tables.ts, key_bindings.ts, key_editor.ts, key_system.ts | WinQuake; QuakeSpasm; Ironwail |
| Split | menu.c | M_Draw and the option menus. Shared pages and Quake skins are separate modules. | src/games/shared/menu/menu_*.ts, src/games/quake/menu.ts | WinQuake |
| Ported | QW pmove.c | PlayerMove. This is the client prediction move, not the server think. | src/core/client/pmove.ts | QuakeWorld |
| Ported | QW cl_pred.c | CL_PredictMove and CL_SetSolidPlayers. | src/core/client/cl_pred.ts | QuakeWorld |

#### QuakeC

**QuakeC symbols.**

Each row is a progs file and the module that holds that symbol. Builtin slots
that match WinQuake are in the note above, not missing rows here.

| Verdict | C file | Symbol | In this repo | Upstream |
| --- | --- | --- | --- | --- |
| Ported | pr_exec.c | PR_ExecuteProgram and opcodes 0–65. | src/core/progs/pr_exec.ts | WinQuake |
| Ported | pr_comp.h | OP_* values and the progs statement, function, and header structs. | src/core/progs/pr_comp.ts | WinQuake |
| Split | pr_edict.c | ED_Alloc, ED_LoadFromFile, and progs.dat load. The file is read in pr_file.ts, values are printed in pr_print.ts. | src/core/progs/pr_edict.ts, pr_file.ts, pr_print.ts | WinQuake |
| Split | progs.h | edict_t, string temps, and VM globals, split across the two modules. | src/core/progs/progs.ts, progs_state.ts | WinQuake |
| Ported | progdefs.h | entvars_t, globalvars_t, and PROGHEADER_CRC 5927. | src/core/server/progdefs.ts | WinQuake |
| Split | pr_cmds.c | Server builtins in pr_cmds.ts. Shared math, strings, and checkextension in pr_builtins.ts. Ironwail's PF_sprintf in pr_sprintf.ts. | src/core/server/pr_cmds.ts, src/core/progs/pr_builtins.ts, pr_sprintf.ts | WinQuake |
| Ported | Ironwail CSQC | Client progs VM and CSQC builtins. Draw helpers live in gl_draw.ts (Canvas2D). | src/core/client/cl_csqc.ts, src/core/draw/gl_draw.ts | Ironwail |

#### Renderer

**Renderer symbols.**

Each row is a draw or model file and the module that holds that symbol. Frame
path: SCR_UpdateScreen, V_RenderView, src/app/render_browser.ts, R_RenderView.
Lightmaps are built in GL_BuildLightmaps on R_NewMap. gl_draw.c is under
Replaced.

| Verdict | C file | Symbol | In this repo | Upstream |
| --- | --- | --- | --- | --- |
| Split | gl_rmain.c | R_RenderView, R_RenderScene, and the entity list. Frustum culling and mirrors are split out. | src/render/gl_rmain.ts, gl_frustum.ts, gl_rmirror.ts | GLQuake |
| Split | gl_rsurf.c | World surfaces, texture chains, lightmaps, brush models, and water. | src/render/gl_rsurf.ts, gl_world_meshes.ts, gl_lightmap.ts, gl_brush.ts, gl_water.ts, gl_surf_state.ts, gl_surf_anim.ts, gl_surf_polys.ts, gl_mirrorchain.ts, gl_rmirror.ts, gl_materials.ts | GLQuake |
| Split | gl_warp.c | Water warp and R_DrawSkyChain. | src/render/gl_warp.ts, gl_skychain.ts, gl_water.ts, gl_surf_state.ts, gl_surf_anim.ts, gl_materials.ts | GLQuake |
| Ported | Skyboxes | Sky_LoadSkyBox. | src/render/gl_sky.ts | Ironwail |
| Ported | gl_rlight.c | R_AnimateLight, dynamic lights, and lightstyles. | src/render/gl_rlight.ts | GLQuake |
| Ported | gl_mesh.c | Alias-model draw. | src/render/gl_mesh.ts | GLQuake |
| Merged | r_sprite.c | Sprite orientations, folded into R_DrawSpriteModel. | src/render/gl_rmain.ts | GLQuake |
| Ported | r_part.c | Particle init, effects, and R_DrawParticles. | src/render/r_part.ts | WinQuake |
| Merged | model.c, gl_model.c | Mod_ForName for BSP, alias, and sprite. The two C files are one model loader. | src/core/model/ | WinQuake; GLQuake |
| Split | gl_model.c (GPU upload) | Texture upload, split out of model load. | src/render/gl_model_upload.ts | GLQuake |
| Ported | gl_refrag.c | Efrags and entities in leaves. | src/core/draw/gl_refrag.ts | GLQuake |
| Ported | gl_fog.c | Fog commands and sky fog. | src/core/draw/gl_fog.ts | Ironwail |
| Ported | image.c | PNG, TGA, and external textures. | src/core/draw/image.ts | QuakeSpasm |
| Ported | bspfile.h | BSP lumps, including BSP2. | src/core/model/bspfile.ts | WinQuake; QuakeSpasm |
| Ported | wad.c | gfx.wad lumps for pics and conchars. | src/core/draw/wad.ts | WinQuake |
| Ported | Protocols 666 and 999, BSP2, .lit | Fitz and RMQ protocol, BSP2 brushes, and lit lightmaps. | src/core/common/protocol_defs.ts, src/core/model/mod_brush.ts, bsp_bspx.ts, bsp_external.ts, bsp_geometry.ts, bsp_tree.ts, src/core/pak/pak.ts | QuakeSpasm; Ironwail |

#### Platform

**Host, net, and sound symbols.**

Each row is a host, net, sound, or command file and the module that holds that
symbol.

| Verdict | C file | Symbol | In this repo | Upstream |
| --- | --- | --- | --- | --- |
| Split | net_main.c | NET_Init, NET_GetMessage, NET_SendMessage, and the open sockets. NET_NewQSocket and NET_FreeQSocket are in net_qsocket.ts, the module globals in net_state.ts. | src/core/net/net_main.ts, net_qsocket.ts, net_state.ts | WinQuake |
| Ported | net_loop.c | Loopback net driver. | src/core/net/net_loop.ts | WinQuake |
| Split | protocol.h | svc_*, clc_*, protocol 15, and signon. Re-exported for any Quake-format game. | src/core/common/protocol_defs.ts, src/games/shared/protocol.ts | WinQuake |
| Ported | snd_dma.c | S_Init, S_StartSound, S_StaticSound, and S_Update. Channel paint is the snd_mix replacement. | src/core/sound/snd_dma.ts | WinQuake |
| Ported | snd_mem.c | S_LoadSound and WAV load. | src/core/sound/snd_mem.ts | WinQuake |
| Split | common.c | COM_Init, COM_Parse, pak search, SZ_*, and MSG_Read / MSG_Write, split across those modules. | src/core/common/ (common.ts, sizebuf.ts, msg_io.ts, msg.ts, msg_state.ts, com_args_host.ts, com_args.ts, com_args_state.ts, parse.ts, parse_state.ts, link.ts, path.ts, wordwrap.ts, con_print.ts), src/core/pak/ (pak.ts, pak_format.ts, pak_readers.ts, pak_fs.ts) | WinQuake |
| Split | cmd.c | Cbuf_AddText, Cbuf_Execute, tokenized args, and Cmd_AddCommand. | src/core/console/cmd.ts, cmd_system.ts, cbuf.ts, cmd_args.ts, cmd_state.ts | WinQuake; QuakeSpasm; Ironwail |
| Split | cvar.c | Cvar_RegisterVariable, Cvar_Set, Cvar_Command, and cvar console commands. | src/core/console/cvar.ts, cvar_registry.ts, cvar_cmds.ts, cvar_state.ts | WinQuake; QuakeSpasm; Ironwail; Quakespasm-Spiked |
| Ported | mathlib.c | AngleVectors, BoxOnPlaneSide, and anglemod. | src/core/common/mathlib.ts | WinQuake |
| Split | common.c (LOC_*) | Localization strings (`LocalizationStore` + thin `loc*` facade, `utf8ToQuake`). | src/core/common/loc_store.ts, loc.ts, unicode_translit.ts | Ironwail |
| Ported | default.cfg | Stock default configuration. | src/games/quake/default_cfg.ts | Ironwail |

### Replaced, still accounted for

Each row is a C file whose job still happens on the JS heap, in the browser, or
in Three.js. The QuakeWorld packet format is under QuakeWorld. The rate checks
from that file are in the server map.

| Area | C file | Original job | What replaced it | In this repo | Upstream |
| --- | --- | --- | --- | --- | --- |
| Platform | zone.c | Zone, hunk, and cache allocators (`Z_Malloc`, `Hunk_Alloc`, `Cache_Alloc`). | Replaced by the JS garbage-collected heap; `zone.ts` keeps only `memoryInit` and the no-op `flush` command for console/config parity. | src/core/common/zone.ts | WinQuake |
| Platform | sys_win.c | Sys_Printf, Sys_Error and Sys_FloatTime. | The Windows process layer is the browser host. | src/platform/sys.ts | WinQuake |
| Client | in_win.c, in_sdl.c | IN_Init, IN_Move, mouse, and joystick. | Pointer lock and browser mouse events replace the OS input layer. | src/platform/browser/in_web.ts | WinQuake |
| Renderer | gl_vidnt.c | VID_Init, the window, and the GL context. | Three.js owns the context (WebGPU, with a WebGL2 fallback). | src/platform/browser/vid.ts, src/platform/vid_state.ts, src/platform/browser/vid_vsync.ts | GLQuake |
| Platform | snd_mix.c, snd_win.c | S_PaintChannels and the paintbuffer. | A Web Audio graph replaces the mixer. snd_dma.ts still starts and places sounds. | src/core/sound/snd_dma.ts | WinQuake |
| Platform | cd_audio.c, bgmusic.c | CDAudio_Play, pause, and tracker music. | Music files and a tracker. There is no CD-ROM. | src/platform/browser/audio/cd_audio.ts, bgm_tracker.ts | WinQuake |
| Platform | net_dgrm.c, net_win.c | Datagram driver and landriver registration. There is no landriver table; NET_Init in net_main.ts registers the browser drivers in net_drivers. net_dgrm.c's NET_Stats_f is in net_main.ts. | WebTransport, WebSocket, and WebRTC replace UDP and IPX. The legacy C drivers are in the software list. | src/app/net_browser.ts, src/platform/browser/net/, src/platform/net/ | WinQuake |
| Renderer | gl_draw.c | Draw_Pic, Draw_Character, Draw_Fill, and cache pics. | Canvas2D, not GL quads. CSQC draw helpers use this same file. | src/core/draw/gl_draw.ts | GLQuake |

### QuakeWorld and software

This block is QuakeWorld gaps and the software renderer. Software rows group 71
WinQuake .c files. gl_softemu.ts is a palette post-process, not a software
rasterizer.

#### QuakeWorld only

QuakeWorld symbols with no port. Each row is a QuakeWorld symbol WinQuake does
not have. Client prediction (pmove.ts, cl_pred.ts) is ported and listed under
Ported. Path is the row's cited file.

| Status | C file or group | What is not ported | Upstream | Path | How to read this row |
| --- | --- | --- | --- | --- | --- |
| Partial | SV_RunCmd | Per-command msec physics, three delta usercmds, and loss replay. | QuakeWorld | src/core/server/sv_user.ts | PROTOCOL_ICARO revision 5: sv_user.ts SV_RunCmd runs each move for its own msec, halving moves over 100 ms (QW: 50), and each clc_move resends the last CLC_MOVE_BACKUP (3) moves. Not ported: delta-compressed usercmds, and pmove on the server; each move is WinQuake's SV_ClientThink and SV_Physics_Client. sv_user.ts's Origin line does not cite QW/server/sv_user.c. |
| QuakeWorld | COM_BlockSequenceCRCByte | Block-sequence CRC used by QuakeWorld netchan. | QuakeWorld | QW/client/common.c | This is not in WinQuake crc.c. |
| QuakeWorld | cl_cam.c | cl_hightrack, cl_chasecam, Cam_Track, and ptrack. | QuakeWorld | QW/client/cl_cam.c | chase.ts is WinQuake chase.c. It is not this file. |
| QuakeWorld | QW net_chan.c packet format | QuakeWorld packet header and reliable sequencing. | QuakeWorld | QW/client/net_chan.c | The packet format is not ported. SV_RateCanPacket and SV_RateCharge in sv_main.ts still follow Netchan_CanPacket. |
| QuakeWorld | SpectatorMove | Spectator movement inside pmove. | QuakeWorld | src/core/client/pmove.ts | The function is present. Every CL_PredictUsercmd caller passes spectator false, so it does not run. |
| QuakeWorld | md4.c | CD-key hash. | QuakeWorld | QW md4.c | QuakeWorld-only. Not part of WinQuake. |
| QuakeWorld | buildnum.c | QuakeWorld build number. | QuakeWorld | QW buildnum.c | QuakeWorld-only. Not part of WinQuake. |
| QuakeWorld | gas2masm, qwfwd | Assembler build helper and the QuakeWorld proxy. | QuakeWorld | QW tools | Tools, not the game. Not part of WinQuake. |

#### Software renderer

WinQuake software files left out on purpose. Rows group the 71 WinQuake .c files
in this class: the software renderer and the platform variants named here.
cl_crossx and cl_crossy are cvars, not extra files. 71 WinQuake .c files. Path
is the row's cited file.

| Status | C file or group | What is not ported | Upstream | Path | How to read this row |
| --- | --- | --- | --- | --- | --- |
| Software | d_*.c | Every software span buffer and edge raster file. | WinQuake | Not transcribed | Omitted because this port is GLQuake. |
| Software | r_main, r_bsp, r_surf, r_edge, r_draw, r_light, r_sky, r_misc | Software refresh. r_part.c and r_sprite.c are not in this list; both are ported. | WinQuake | Not transcribed | The GL world is src/render/. These eight software files are omitted. |
| Software | draw.c (software) | Software 2D pics and characters. | WinQuake | Not transcribed | The GL pic path is gl_draw.ts on Canvas2D, under Replaced. |
| Software | screen.c (software) | Software screen, including SCR_EraseCenterString and SCR_UpdateWholeScreen. | WinQuake | Not transcribed | Those two calls are software-only. GL screen update is gl_screen.ts. |
| Software | cl_crossx, cl_crossy | Software crosshair offset cvars. | WinQuake; GLQuake | Unused in GLQuake too | GLQuake does not use them either, so they are not an Icaro hole. |
| Software | DOS and other sys_*, vid_*, snd_*, in_*, cd_*; conproc.c, nonintel.c, mplib.c, dos_v2.c | Platform variants of the C port. | WinQuake | Not transcribed | The roles this game needs (time, video, input, sound, music) are under Replaced. |
| Software | net_udp.c, net_bsd.c, net_wins.c, net_vcr.c, IPX | Legacy landrivers. net_vcr.c records packets; it is not cl_demo.c. | WinQuake | Not transcribed | Connect is WebTransport, WebSocket, or WebRTC. src/ has no landriver table. |

## File census

127 WinQuake .c files and 109 QuakeWorld .c files were already censused: ported,
merged, replaced, or not ported. Ironwail and sezero QuakeSpasm deltas sit on
that census. QuakeSpasm-Spiked and FTE rows are feature gaps from
Shpoike/Quakespasm qsrebase and fte-team/fteqw, not a file-by-file pass of
either tree. Origin citations for WinQuake, QuakeWorld, QuakeSpasm, and Ironwail
were checked against local clones and exist.

Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.
