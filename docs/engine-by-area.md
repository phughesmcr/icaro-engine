# Quake engine by area

Where each engine area lives under `src/`, the original Quake files it comes
from, and the port status of every row in the source map. This is the
December 2026 map of `engine-map.md`, grouped by area, with its rows rechecked
on 2026-12-10; where the two differ, this file is current. Each area below is
one canvas filter. All is this file.

Not ported counts QuakeWorld, the software renderer, and not-ported rows from
Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE. Partial is mostly those later
ports, plus QuakeWorld's SV_RunCmd, which the server now half follows.
Confirmation items sit inside each area and are not in the counts. A row that
spans areas is listed and counted once, with the other area named on the row.

Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.
Rows rechecked against `dev` and the reference trees on 2026-12-10; the
behaviour found along the way is in `audit/fidelity-2026-12.md`.

## Counts

Census rows plus Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE gaps. 147
rows, 9 areas.

| Area | Rows | Ported, split, or merged | Replaced | Partial | Not ported |
| --- | --- | --- | --- | --- | --- |
| Console | 4 | 3 | 0 | 1 | 0 |
| Client | 22 | 15 | 0 | 2 | 5 |
| Server | 23 | 11 | 0 | 4 | 8 |
| QuakeC | 24 | 7 | 0 | 2 | 15 |
| Net | 12 | 4 | 1 | 1 | 6 |
| Renderer | 29 | 12 | 1 | 4 | 12 |
| Sound | 7 | 2 | 2 | 0 | 3 |
| Platform | 16 | 4 | 4 | 2 | 6 |
| Model | 10 | 4 | 0 | 3 | 3 |
| All | 147 | 62 | 8 | 19 | 58 |

## Console

Command buffer, cvars, and the console (console.c, cmd.c, cvar.c). Console drawing
is con_draw.ts; its draw primitives sit under src/core/draw/.

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/core/console/console.ts`, `console_host.ts`, `console_system.ts`, `con_buffer.ts`, `con_tab.ts`, `con_draw.ts`, `con_state.ts`, `sprintf.ts` | conPrintf, Con_Draw, notify, tab completion, scrollback buffer, `ConsoleSystem` container, and `sprintf`. |
| `src/core/console/cmd.ts`, `cmd_system.ts`, `cbuf.ts`, `cmd_args.ts`, `cmd_state.ts` | cbufAddText, cbufExecute, tokenized args, and cmdAddCommand. |
| `src/core/console/cvar.ts`, `cvar_registry.ts`, `cvar_cmds.ts`, `cvar_state.ts` | cvarRegisterVariable, cvarSet, cvarCommand, and cvar console commands. |
| `src/core/draw/` | Console draw primitives (`Draw_Character`, `Draw_ConsoleBackground`). Console drawing orchestration lives in `src/core/console/con_draw.ts`. |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Split | console.c | Con_Printf, Con_Draw, notify, tab completion, buffer, and sprintf. Draw primitives sit under src/core/draw/. | `src/core/console/console.ts`, `console_host.ts`, `console_system.ts`, `con_buffer.ts`, `con_tab.ts`, `con_draw.ts`, `con_state.ts`, `sprintf.ts` | WinQuake; QuakeSpasm; Ironwail | Also: The source map lists this file with the client. cmd.c and cvar.c are the rest of this area. |
| Split | cmd.c | Cbuf_AddText, Cbuf_Execute, tokenized args, and Cmd_AddCommand. | `src/core/console/cmd.ts`, `cmd_system.ts`, `cbuf.ts`, `cmd_args.ts`, `cmd_state.ts` | WinQuake; QuakeSpasm; Ironwail | Also: The source map lists cmd.c and cvar.c with host, net, and sound. |
| Split | cvar.c | Cvar_RegisterVariable, Cvar_Set, Cvar_Command, and cvar console commands. | `src/core/console/cvar.ts`, `cvar_registry.ts`, `cvar_cmds.ts`, `cvar_state.ts` | WinQuake; QuakeSpasm; Ironwail; Quakespasm-Spiked |  |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

Ironwail and sezero QuakeSpasm. Source: Ironwail /tmp/ironwail/Quake and
QuakeSpasm /tmp/quakespasm/Quake, compared with src/ Origin headers and symbol
searches, December 2026.

| Tree | Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- | --- |
| Ironwail | Partial | scr_conwidth | scr_conwidth sets the console width. | scr_conscale exists in gl_screen.ts. scr_conwidth does not. Also: scr_conscale lives with the client screen. The missing cvar is console width, so the row stays here. |

### Already in src/

Ironwail and QuakeSpasm: scr_conscale, Tab completion. These are in src/, so
they are confirmation items, not gap rows.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

QuakeSpasm-Spiked: set, seta, and cvarCreate (cvar.ts cites Quakespasm-Spiked
cvar.c). These are in src/, so they are confirmation items, not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

## Client

Client state, parse, input, view, screen, HUD, menu, and demo. pmove.ts and
cl_pred.ts are QuakeWorld prediction. cl_demo.ts matches WinQuake and has
QuakeSpasm's demo pause and recording while connected.

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/core/client/` | cl_*, view, chase, QW pmove and cl_pred. |
| `src/core/keys/` (`keys.ts`, `key_state.ts`, `key_tables.ts`, `key_bindings.ts`, `key_editor.ts`, `key_system.ts`) | `KeySystem`, `KeyBindings`, `KeyEditor`, Key_Event, bindings, and Key_StringToKeynum. |
| `src/games/quake/` | Status bar, HUD, menu skins. |
| `src/games/shared/` | Menus (`menu/`) and temp entities (cl_tent.c). |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Split | client.h | client_state_t, client_static_t, usercmd_t, and kbutton_t, split across the three modules. | `src/core/client/client.ts, cl_state.ts, src/core/host/client_host.ts` | WinQuake |  |
| Split | cl_main.c | CL_Init, connect, signon, CL_ReadFromServer, CL_SendCmd. Cvars shared with cl_input.c (cl_shownet, lookspring, lookstrafe, freelook, cl_forwardspeed) are cl_shared.ts. | `src/core/client/cl_main.ts, cl_shared.ts` | WinQuake |  |
| Ported | cl_parse.c | CL_ParseServerMessage and the svc_* handlers. | `src/core/client/cl_parse.ts` | WinQuake |  |
| Ported | cl_input.c | CL_SendMove, CL_BaseMove, CL_AdjustAngles, and +forward. | `src/core/client/cl_input.ts` | WinQuake |  |
| Ported | cl_tent.c | CL_ParseTEnt, beams, and temp-entity effects. | `src/games/shared/cl_tent.ts` | WinQuake |  |
| Ported | cl_demo.c | Forward play and pause via demopaused. Matches WinQuake. `record` also starts while connected, from the signon the client kept (QuakeSpasm). Rewind is Ironwail-only. | `src/core/client/cl_demo.ts` | WinQuake; QuakeSpasm |  |
| Split | view.c | V_RenderView, V_CalcRefdef, bob, kick, and blend. Roll is v_roll.ts. | `src/core/client/view.ts, src/core/common/v_roll.ts` | WinQuake |  |
| Ported | chase.c | Chase camera. This is WinQuake chase.c, not QuakeWorld cl_cam.c. | `src/core/client/chase.ts` | WinQuake |  |
| Ported | gl_screen.c | SCR_UpdateScreen, centerprint, loading plaque, and refdef size. | `src/core/draw/gl_screen.ts` | GLQuake |  |
| Split | gl_screen.c (HUD) | Quake HUD layout, split out of gl_screen.c. | `src/games/quake/gl_screen_hud.ts` | GLQuake |  |
| Split | sbar.c | Sbar_Draw, face, ammo, inventory, and intermission. The pics, frag sort and Sbar_DrawNum shared with the modern HUD are sbar_common.ts; the shared globals are sbar_state.ts. | `src/games/quake/sbar.ts, sbar_common.ts, sbar_state.ts` | WinQuake | sbar2.ts is Ironwail's modern HUD (hudstyle 1 and 2). |
| Split | keys.c | Key_Event, bindings, line editor, history, and Key_StringToKeynum (`KeySystem`, `KeyBindings`, `KeyEditor` + thin facade). | `src/core/keys/keys.ts`, `key_state.ts`, `key_tables.ts`, `key_bindings.ts`, `key_editor.ts`, `key_system.ts` | WinQuake; QuakeSpasm; Ironwail | Also: The console reads these bindings. The file is client input. |
| Split | menu.c | M_Draw and the option menus. Shared pages and Quake skins are separate modules. | `src/games/shared/menu/menu_*.ts, src/games/quake/menu.ts` | WinQuake |  |
| Ported | QW pmove.c | PlayerMove. This is the client prediction move, not the server think. | `src/core/client/pmove.ts` | QuakeWorld |  |
| Ported | QW cl_pred.c | CL_PredictMove and CL_SetSolidPlayers. | `src/core/client/cl_pred.ts` | QuakeWorld |  |
| QuakeWorld | cl_cam.c | cl_hightrack, cl_chasecam, Cam_Track, and ptrack. | `QW/client/cl_cam.c` | QuakeWorld | chase.ts is WinQuake chase.c. It is not this file. |
| QuakeWorld | SpectatorMove | Spectator movement inside pmove. | `src/core/client/pmove.ts` | QuakeWorld | The function is present. Every clPredictUsercmd caller passes spectator false, so it does not run. |
| Software | screen.c (software) | Software screen, including SCR_EraseCenterString and SCR_UpdateWholeScreen. | `Not transcribed` | WinQuake | Those two calls are software-only. GL screen update is gl_screen.ts. |
| Software | cl_crossx, cl_crossy | Software crosshair offset cvars. | `Unused in GLQuake too` | WinQuake; GLQuake | GLQuake does not use them either, so they are not an Icaro hole. |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

Ironwail and sezero QuakeSpasm. Source: Ironwail /tmp/ironwail/Quake and
QuakeSpasm /tmp/quakespasm/Quake, compared with src/ Origin headers and symbol
searches, December 2026.

| Tree | Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- | --- |
| Ironwail | Not ported | cl_demo.c, keys.c, gl_screen.c | demospeed, CL_AdvanceTime, CL_UpdateDemoSpeed, demo speed keys, SCR_DrawDemoControls, and negative demospeed rewind. | cl_demo.ts plays forward at 1x and can pause. Rewind is Ironwail-only. Also: keys.c and gl_screen.c in this row are the same client demo controls, so the row is not split. |
| Ironwail | Partial | menu.c | ui_live_preview, ui_mouse_sound, ui_sound_throttle, and ui_search_timeout. | ui_mouse is ported. Those four cvars are not. |
| QuakeSpasm | Partial | gl_screen.c | fov_adapt can disable Hor+. | gl_screen.ts SCR_CalcRefdef always applies Hor+. |

### Already in src/

Ironwail and QuakeSpasm: Chase camera, Viewmodel cvars (r_viewmodel_quake,
cl_gun_fovscale and Ironwail's cl_gun_x, cl_gun_y and cl_gun_z), Demo pause
(cls.demopaused). These are in src/, so they are confirmation items, not gap
rows.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

FTE: QuakeWorld client prediction. These are in src/, so they are confirmation
items, not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

## Server

Server physics, movement, client think, world collision, and the host map
commands. sv_user.ts runs each move of a clc_move as it reads it, as QW's
SV_RunCmd does, with WinQuake's physics: one SV_ClientThink and
SV_Physics_Client per move. WinQuake's one SV_ClientThink per frame runs only
before a client's first move in a level.

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/core/server/` | sv_main, sv_phys, sv_move, sv_user, sv_send, world, server.h, and Icaro's sv_antilag. QW sv_nchan reliable-buffer behaviour is inside sv_main.ts svUpdateToReliableMessages. |
| `src/core/host/host.ts` | Host_ServerFrame, as in WinQuake. QuakeWorld's name for this tick is SV_Frame. |
| `src/core/host/host_cmd.ts` | map, changelevel, save and load, prespawn, spawn, begin, pause. |
| `server/` | Thin Deno harness that calls the same src/core server loop. Not a second sv_*.c. |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Merged | sv_main.c, QW sv_ents.c, QW sv_nchan | SV_Init, spawn, signon, baselines, PVS, client messages, and delta entities. Reliable-buffer updates are SV_UpdateToReliableMessages in this file. | `src/core/server/sv_main.ts` | WinQuake; QuakeWorld |  |
| Split | sv_main.c (event messages) | Particles, sounds, prints, and datagram marks, split out of sv_main.c. | `src/core/server/sv_send.ts` | WinQuake |  |
| Ported | sv_phys.c | SV_Physics, movetypes, SV_PushMove, SV_Impact, SV_RunThink. | `src/core/server/sv_phys.ts` | WinQuake |  |
| Split | sv_phys.c (sv_gravity) | sv_gravity, shared with the client, split out of sv_phys.c. | `src/core/common/phys_cvars.ts` | WinQuake | Also: The client reads the same cvar. This row stays with server physics. |
| Ported | sv_move.c | SV_movestep, SV_CheckBottom, SV_MoveToGoal, SV_NewChaseDir. | `src/core/server/sv_move.ts` | WinQuake |  |
| Ported | sv_user.c | SV_ClientThink, SV_AirMove, SV_WaterMove, SV_UserFriction, SV_RunClients. Each move of a clc_move runs as it is read (QW SV_RunCmd row below). id sources have no SV_PlayerMove. | `src/core/server/sv_user.ts` | WinQuake |  |
| Ported | world.c | SV_Move, SV_LinkEdict, hulls, areanodes. Collision only. Drawing is src/render/gl_world_*.ts. | `src/core/server/world.ts` | WinQuake | Also: Model load is the Model area. This row is server collision. |
| Split | server.h | server_t, client_t, sv, svs, and the limits, split across the two modules. | `src/core/server/server.ts, src/core/common/engine_defs.ts` | WinQuake |  |
| Ported | host.c (server tick) | Host_ServerFrame, as in WinQuake. QuakeWorld's name for this tick is SV_Frame. | `src/core/host/host.ts` | WinQuake |  |
| Ported | host_cmd.c | map, changelevel, save and load, prespawn, spawn, begin, pause. | `src/core/host/host_cmd.ts` | WinQuake | Host_Give_f is Quake's, so it is in the game module, `src/games/quake/game.ts`. |
| Ported | QW net_chan.c (rate only) | SV_RateCanPacket and SV_RateCharge follow Netchan_CanPacket. The QW packet format is not ported. | `src/core/server/sv_main.ts` | QuakeWorld | Also: The packet format is the Net QuakeWorld row. These two rate checks stay on the server. |
| Partial | QW sv_user.c SV_RunCmd | Per-command msec physics, three delta usercmds, and loss replay. | `src/core/server/sv_user.ts` | QuakeWorld | PROTOCOL_ICARO revision 5: sv_user.ts SV_RunCmd runs each move for its own msec, halving moves over 100 ms (QW: 50), and each clc_move resends the last CLC_MOVE_BACKUP (3) moves. Not ported: delta-compressed usercmds, and pmove on the server; each move is WinQuake's SV_ClientThink and SV_Physics_Client. sv_user.ts's Origin line does not cite QW/server/sv_user.c. |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

Ironwail and sezero QuakeSpasm. Source: Ironwail /tmp/ironwail/Quake and
QuakeSpasm /tmp/quakespasm/Quake, compared with src/ Origin headers and symbol
searches, December 2026.

| Tree | Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- | --- |
| Ironwail | Not ported | host_cmd.c | Host_Loadgame_f accepts SAVEGAME_VERSION_KEX 6. | host_cmd.ts accepts save version 5 only. |
| Ironwail | Not ported | sv_phys.c | sv_gameplayfix_elevators nudges a rider up when a lift would crush them. | sv_phys.ts svPushMove blocks the rider. |
| Ironwail | Not ported | sv_main.c | sv_netsort keeps the nearest edicts when the client entity cap is hit. | No sv_netsort in sv_main.ts. Also: It changes which edicts the server sends. The cap is a net limit; the sort is server-side. |
| Ironwail | Not ported | host.c | map_checks and Map_Checks_f. | Not in src/. Also: This is host.c, grouped with the server map path. |
| Ironwail | Partial | host_cmd.c maps list | The maps list also prints the level title from Mod_LoadMapDescription. | The maps list prints filenames only. Also: The title would be read at model load. The command is the server maps list. |
| QuakeSpasm | Partial | host_cmd.c | maps <gamedir> and maps_mod. | maps is the Ironwail substring filter. There is no maps_mod in host_cmd.ts. |
| QuakeSpasm | Partial | sv_user.c | sv_altnoclip defaults to "1". | The default is "0" in sv_user.ts. The movement is ported. |

QuakeSpasm-Spiked and FTE. A gap both share is one row tagged QSS and FTE.
Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

| Engine | Status | Where | Gap | In src/ |
| --- | --- | --- | --- | --- |
| QuakeSpasm-Spiked | Not ported | movement cvars | sv_nqplayerphysics, pm_bunny*, pm_slidefix, and sv_airaccelerate. Also: pm_bunny and pm_slidefix are client prediction. sv_nqplayerphysics and sv_airaccelerate are server movement, so the row stays here. | cl_nopred is ported in cl_pred.ts. Those cvars are not. |
| FTE | Not ported | sv_phys.c | sv_gameplayfix_* suite: stepdown, trappedwithin, multiplethinks, and honest tracelines. | Distinct from the Ironwail cvars sv_gameplayfix_elevators and sv_gameplayfix_random. setmodelrealbox is not needed: setmodel gives an alias model its real bounds, as QuakeSpasm (Mod_CalcAliasBounds). |
| FTE | Not ported | EXT_DIMENSION_* | EXT_DIMENSION_* visibility layers. Also: An extension name with no builtin row of its own. Visibility would also change what the renderer draws. Counted with the server because it selects which entities exist. | Not in src/. |
| FTE | Not ported | specs/spawning-entities-from-external-bsps.md | Spawning entities from external BSPs. Also: Loading the BSP is the model path. This gap is spawning entities from that model. | This is not BSP2. BSP2 is ported. |

### Already in src/

Ironwail and QuakeSpasm: Autosave, sv_altnoclip movement (the default differs),
Noclip. These are in src/, so they are confirmation items, not gap rows.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

QuakeSpasm-Spiked: trigger-touch fix in world.ts, sv_aim's default of 1
(autoaim off, also QuakeSpasm and Ironwail). These are in src/, so they are
confirmation items, not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

FTE: NetQuake server think, rotating movers. These are in src/, so they are
confirmation items, not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

### Undecided

These comparisons stayed open, so they are not rows. The KEX save body after the
version-6 header is separate from the version check in the Ironwail host_cmd.c
row.

## QuakeC

Progs VM: interpreter, edicts, progs.dat, shared and server builtins, and CSQC.
Builtin slots that match WinQuake are in the source-map note, not missing rows
here.

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/core/progs/` | Interpreter, edicts, progs.dat, shared builtins, svQcvm and clQcvm. |
| `src/core/server/progdefs.ts` | EntVars, GlobalVars, and PROGHEADER_CRC 5927. |
| `src/core/server/pr_cmds.ts` | Server builtins from pr_cmds.c. |
| `src/core/client/cl_csqc.ts` | Client progs VM and CSQC builtins. Draw helpers live in gl_draw.ts. |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Ported | pr_exec.c | PR_ExecuteProgram and opcodes 0–65. | `src/core/progs/pr_exec.ts` | WinQuake |  |
| Ported | pr_comp.h | OP_* values and the progs statement, function, and header structs. | `src/core/progs/pr_comp.ts` | WinQuake |  |
| Split | pr_edict.c | ED_Alloc, ED_LoadFromFile, and progs.dat load. The file is read in pr_file.ts, values are printed in pr_print.ts. | `src/core/progs/pr_edict.ts, pr_file.ts, pr_print.ts` | WinQuake |  |
| Split | progs.h | edict_t, string temps, and VM globals, split across the two modules. | `src/core/progs/progs.ts, progs_state.ts` | WinQuake |  |
| Ported | progdefs.h | entvars_t, globalvars_t, and PROGHEADER_CRC 5927. | `src/core/server/progdefs.ts` | WinQuake |  |
| Split | pr_cmds.c | Server builtins in pr_cmds.ts. Shared math, strings, and checkextension in pr_builtins.ts. Ironwail's PF_sprintf in pr_sprintf.ts. | `src/core/server/pr_cmds.ts, src/core/progs/pr_builtins.ts, pr_sprintf.ts` | WinQuake |  |
| Ported | Ironwail CSQC | Client progs VM and CSQC builtins. Draw helpers live in gl_draw.ts (Canvas2D). | `src/core/client/cl_csqc.ts, src/core/draw/gl_draw.ts` | Ironwail | Also: gl_draw.ts is also the Renderer replacement for gl_draw.c. This row is the client VM. |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

Ironwail and sezero QuakeSpasm. Source: Ironwail /tmp/ironwail/Quake and
QuakeSpasm /tmp/quakespasm/Quake, compared with src/ Origin headers and symbol
searches, December 2026.

| Tree | Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- | --- |
| Ironwail | Not ported | pr_cmds.c | sv_gameplayfix_random and the PF_random formula. | pfRandom uses Sys_Random() in pr_builtins.ts. Also: The cvar is server gameplay. The missing piece is the builtin, so the row stays with QuakeC. |

QuakeSpasm-Spiked and FTE. A gap both share is one row tagged QSS and FTE.
Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

| Engine | Status | Where | Gap | In src/ |
| --- | --- | --- | --- | --- |
| QSS and FTE | Partial | pr_builtins.ts | pfCheckextension answers as QSS for the names whose builtins src/ has, in the asking VM, with QSS's rerelease and protocol gates and pr_ext_<name> cvars (D10). It still says no to EXT_CSQC, DP_SV_ROTATINGBMODEL and the names whose builtins aren't ported, so mods that gate on those take the fallback. Also: The rotating push is server physics and is already in. This row is the extension check. | Many of those builtins already exist. Rotating .avelocity push is in sv_phys.ts. As in QSS (PR_CanPushRotate), a progs that asks for DP_SV_ROTATINGBMODEL turns it on; otherwise avelocity is ignored, with one warning. The check still answers false, because world.ts doesn't clip rotated brush models. |
| QSS and FTE | Not ported | pr_cmds.ts | tracebox (#90; QSS pr_ext.c PF_tracebox, FTE PF_traceboxdp), and FTE's PF_svtraceline, which passes its third argument whole to World_Move as MOVE_* bits (3 world only, 4 model meshes, 16 triggers, 32 everything, 64 lag-compensated, 128 entity chain, 256 other only), takes self as the ignore entity in a 3-argument call and mins/maxs in a 6-argument call, and sets trace_endcontents, trace_surfaceflags, trace_dphittexturename and the other DP/FTE trace globals. Also: QSS keeps id's four arguments (SV_Move uses type & 3, plus MOVE_HITALLCONTENTS 1<<9). The trace runs in server world collision. The missing piece is the builtin. | traceline takes id's four arguments (v1, v2, nomonsters, ignore entity) and zeroes NaN vectors, as QuakeSpasm does; nomonsters goes to SV_Move unmasked, whose === tests make 3, or 1 with a higher bit set, a normal trace that hits monsters (FTE: world only). Only id's trace globals are set. No tracebox. |
| QSS and FTE | Not ported | file builtins | whichpack and search_begin. | FRIK_FILE's fopen, fgets, fputs and fclose are in pr_files.ts. |
| QSS and FTE | Not ported | find builtins | findfloat, findchain, findflags, findradius_list, and copyentity. | findradius still uses .chain. |
| QSS and FTE | Not ported | bitshift | bitshift. | Not in the builtin set. |
| QSS and FTE | Partial | cl_csqc.ts | Missing renderscene, setproperty, getentity, getinputstate, runstandardplayerphysics, UpdateView, InputEvent, Parse_Event, Parse_Damage, Parse_Print, particleeffectnum, setattachment, and getentitytoken. Also: renderscene would be the renderer, and input would be the client. The missing calls are the client progs VM. | CSQC is HUD-only: CSQC_Init, DrawHud, DrawScores, Shutdown, plus draw and stat builtins. |
| QuakeSpasm-Spiked | Not ported | pr_ext.c | multicast, registercvar, forceinfokey, and globalstat. Also: registercvar writes a cvar. The row is the builtin set. | Not in the builtin set. infokey (#80, as QSS) and infokeyf are in pr_cmds.ts. |
| QuakeSpasm-Spiked | Not ported | pr_ext.c | checkbuiltin and builtin_find. | Not in the builtin set. |
| QuakeSpasm-Spiked | Not ported | menu.c | MenuQC, a third VM (cls.menu_qcvm, m_draw, m_toggle). Also: The client menu under Client stays the C menu. This row is the third progs VM. | No menu_qcvm in src/. |
| QSS and FTE | Not ported | QSS pr_ext.c, FTE pr_cmds.c | te_gunshot, te_spark, and the other QC temp-entity helpers (QSS registers #405 to 433 as well as FTE), except te_particlerain and te_particlesnow (#409, #410), which are in. Also: The effects would be temp entities on the client. The gap is the builtin set. | Not in the builtin set. |
| FTE | Not ported | pr_cmds.c | addprogs and externcall (FTE_MULTIPROGS), isbackbuffered, uri_get, digest_hex, and sleep, fork, and abort. | Not in the builtin set. |
| FTE | Not ported | pr_cmds.c | PF_lightstyle RGB vector (PEXT_LIGHTSTYLECOL). Also: The renderer applies lightstyles. The missing argument is the builtin. PEXT_LIGHTSTYLECOL is the net flag. | PF_lightstyle is 2-arg. |
| FTE | Not ported | pr_cmds.ts | String clientstat. prCustomStat rejects ev_string. Also: svWriteStats is the server send path. This row is the QC stat type. | svWriteStats can send strings. Numeric clientstat is ported. |
| FTE | Not ported | CSQC | skel_* skeletal CSQC, and shaderforname / forceshader (FTE_GFX_QUAKE3SHADERS). Also: shaderforname and forceshader are renderer features. The row is the CSQC VM. | Not in the HUD CSQC VM. |
| FTE | Not ported | pr_cmds.c | timeofday and PF_calltimeofday. | Not in the builtin set. |
| FTE | Not ported | builtins | stuffcmdflags and pointcontentsmask. Also: stuffcmdflags is the command buffer. pointcontentsmask is server world collision. The row is the builtin set. | Not in the builtin set. |

### Already in src/

Ironwail and QuakeSpasm: CSQC, Extension builtin table. These are in src/, so
they are confirmation items, not gap rows.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

QuakeSpasm-Spiked: clientstat, HUD CSQC draw, DP math and FRIK strings that
prExtbuiltins already implements, pr_checkextension cvar (default 1), and
checkextension's answers (see the shared row). These are in src/, so they are confirmation items,
not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

FTE: core SSQC, Ironwail-class extension builtins that are implemented, HUD
CSQC, numeric clientstat, ftos and vtos number formats (Q_ftoa; the
pr_brokenfloatconvert cvar restores id's %5.1f). These are in src/, so they are confirmation items, not
gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

### Undecided

These comparisons stayed open, so they are not rows. None is open for this
area: a pusher's .avelocity turns it only after the progs asks
checkextension for DP_SV_ROTATINGBMODEL, as in QSS.

## Net

NetQuake drivers, protocol messages, and the browser transports that replace UDP
and IPX. WebTransport, WebSocket, and WebRTC register from
src/app/net_browser.ts.

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/core/net/` | NET_Init, NET_GetMessage, NET_SendMessage, and the loopback driver. |
| `src/core/common/protocol_defs.ts` | svc_*, clc_*, protocol 15, signon, and protocols 666 and 999. |
| `src/games/shared/protocol.ts` | Protocol re-exports for any Quake-format game. |
| `src/app/net_browser.ts` | Registers WebTransport, WebSocket, and WebRTC with net_main.ts. The drivers are in `src/platform/browser/net/`, their shared framing and channel code in `src/platform/net/`. There is no landriver table: NET_Init puts Loopback and those drivers in net_drivers. |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Ported | Protocols 666 and 999, BSP2, .lit | Fitz and RMQ protocol, BSP2 brushes, and lit lightmaps. | `src/core/common/protocol_defs.ts, src/core/model/mod_brush.ts, bsp_bspx.ts, bsp_external.ts, bsp_geometry.ts, bsp_tree.ts, src/core/pak/pak.ts` | QuakeSpasm; Ironwail | Also: BSP2 brushes and .lit lightmaps are the model half. pak.ts is the file search. Counted here because the row leads with the protocols. |
| Split | net_main.c | NET_Init, NET_GetMessage, NET_SendMessage, and the open sockets. netNewQSocket and netFreeQSocket are in net_qsocket.ts, the module globals in net_state.ts. | `src/core/net/net_main.ts, net_qsocket.ts, net_state.ts` | WinQuake |  |
| Ported | net_loop.c | Loopback net driver. | `src/core/net/net_loop.ts` | WinQuake |  |
| Split | protocol.h | svc_*, clc_*, protocol 15, and signon. Re-exported for any Quake-format game. | `src/core/common/protocol_defs.ts, src/games/shared/protocol.ts` | WinQuake |  |
| Replaced | net_dgrm.c, net_win.c | Datagram driver and landriver registration. There is no landriver table; netInit in net_main.ts registers the browser drivers in netDrivers. net_dgrm.c's NET_Stats_f is in net_main.ts. | `src/app/net_browser.ts, src/platform/browser/net/, src/platform/net/` | WinQuake | WebTransport, WebSocket, and WebRTC replace UDP and IPX. The legacy C drivers are in the software list. |
| QuakeWorld | COM_BlockSequenceCRCByte | Block-sequence CRC used by QuakeWorld netchan. | `QW/client/common.c` | QuakeWorld | This is not in WinQuake crc.c. |
| QuakeWorld | QW net_chan.c packet format | QuakeWorld packet header and reliable sequencing. | `QW/client/net_chan.c` | QuakeWorld | The packet format is not ported. svRateCanPacket and svRateCharge in sv_main.ts still follow Netchan_CanPacket. Also: The rate checks are the Server row for QW net_chan.c. This row is the packet format. |
| Software | net_udp.c, net_bsd.c, net_wins.c, net_vcr.c, IPX | Legacy landrivers. net_vcr.c records packets; it is not cl_demo.c. | `Not transcribed` | WinQuake | Connect is WebTransport, WebSocket, or WebRTC. src/ has no landriver table. |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

QuakeSpasm-Spiked and FTE. A gap both share is one row tagged QSS and FTE.
Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

| Engine | Status | Where | Gap | In src/ |
| --- | --- | --- | --- | --- |
| QSS and FTE | Partial | cl_parse.ts, cl_fte.ts | No FTE PEXT handshake, so Icaro joins no server with extensions and never sends them. A serverinfo naming an extension QSS's client would refuse is an error, and so is a CSQC entity or game packet. Also: clFindReader is the client parser. | A demo with FTE extensions plays: replacement entity deltas, their stats and PROTOCOL_VERSION_FTE baselines (QSS's defaults). Protocols are 15, 666, 999, and PROTOCOL_ICARO (1015). |
| QuakeSpasm-Spiked | Not ported | cmd.c, protocol.h | Protocols BJP3 (10002) and DP7 (3504), plus the cmd pext and cmd protocols handshake. Also: The cmd pext handshake is the command buffer. The protocol numbers are this row. | Not in the protocol set. |
| QuakeSpasm-Spiked | Not ported | cl_nopext | cl_nopext. Also: It would be a client cvar. It disables protocol extensions, so it stays with net. | Not in src/. |
| FTE | Not ported | protocol extensions | PEXT_CHUNKEDDOWNLOADS, PEXT_SHOWPIC, and PEXT_CUSTOMTEMPEFFECTS / CSQC_Parse_TempEntity. Also: SHOWPIC and custom temp entities would be drawn on the client. The row is the protocol bits. | Not in src/. |

### Already in src/

Ironwail and QuakeSpasm: Protocols 666 and 999. These are in src/, so they are
confirmation items, not gap rows.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

QuakeSpasm-Spiked: protocols 666 and 999. These are in src/, so they are
confirmation items, not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

FTE: protocols 15, 666, and 999, PROTOCOL_ICARO. These are in src/, so they are
confirmation items, not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

### Undecided

These comparisons stayed open, so they are not rows. FTE demo and server join
without PEXT is open.

## Renderer

World and entity drawing on Three.js (WebGPU, WebGL2 fallback). Frame path:
SCR_UpdateScreen, vRenderView, src/app/render_browser.ts, rRenderView.
Lightmaps are built in glBuildLightmaps on rNewMap. gl_softemu.ts is a palette
post-process, beside the software rasterizer.

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/render/` | GLQuake on Three.js. gl_world_*.ts draws the world. Only src/app/ imports this folder. |
| `src/app/render_browser.ts` | Renderer bridge on the frame path, before rRenderView. |
| `src/core/draw/gl_draw.ts` | Draw_Pic, Draw_Character, and Draw_Fill on Canvas2D. CSQC draw helpers use this file. |
| `src/core/draw/gl_fog.ts` | Fog commands and sky fog. |
| `src/core/draw/image.ts` | PNG, TGA, and external textures. |
| `src/core/draw/wad.ts` | gfx.wad lumps for pics and conchars. |
| `src/core/draw/gl_refrag.ts` | Efrags and entities in leaves. |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Split | gl_rmain.c | R_RenderView, R_RenderScene, and the entity list. Frustum culling and mirrors are split out. | `src/render/gl_rmain.ts, gl_frustum.ts, gl_rmirror.ts` | GLQuake |  |
| Split | gl_rsurf.c | World surfaces, texture chains, lightmaps, brush models, and water. | `src/render/gl_rsurf.ts, gl_world_meshes.ts, gl_lightmap.ts, gl_brush.ts, gl_water.ts, gl_surf_state.ts, gl_surf_anim.ts, gl_surf_polys.ts, gl_mirrorchain.ts, gl_rmirror.ts, gl_materials.ts` | GLQuake | Also: Collision for this world is Server world.ts. Model load is the Model area. |
| Split | gl_warp.c | Water warp and R_DrawSkyChain. | `src/render/gl_warp.ts, gl_skychain.ts, gl_water.ts, gl_surf_state.ts, gl_surf_anim.ts, gl_materials.ts` | GLQuake |  |
| Ported | Skyboxes | Sky_LoadSkyBox. | `src/render/gl_sky.ts` | Ironwail |  |
| Ported | Skyrooms | The worldspawn `skyroom` key, the `skyroom` command and the server's PVS. Not in WebXR. | `src/render/gl_sky.ts, gl_rmain.ts, gl_skychain.ts, src/core/server/sv_main.ts` | Quakespasm-Spiked |  |
| Ported | gl_rlight.c | R_AnimateLight, dynamic lights, and lightstyles. | `src/render/gl_rlight.ts` | GLQuake |  |
| Ported | gl_mesh.c | Alias-model draw. | `src/render/gl_mesh.ts` | GLQuake | Also: Alias load is the Model area. This row is the draw. |
| Merged | r_sprite.c | Sprite orientations, folded into R_DrawSpriteModel. | `src/render/gl_rmain.ts` | GLQuake |  |
| Ported | r_part.c | Particle init, effects, and R_DrawParticles. | `src/render/r_part.ts` | WinQuake |  |
| Ported | gl_refrag.c | Efrags and entities in leaves. | `src/core/draw/gl_refrag.ts` | GLQuake |  |
| Ported | gl_fog.c | Fog commands and sky fog. | `src/core/draw/gl_fog.ts` | Ironwail |  |
| Ported | image.c | PNG, TGA, and external textures. | `src/core/draw/image.ts` | QuakeSpasm |  |
| Ported | wad.c | gfx.wad lumps for pics and conchars. | `src/core/draw/wad.ts` | WinQuake | Also: conchars also feed the console. Pics are the 2D draw path. |
| Replaced | gl_draw.c | Draw_Pic, Draw_Character, Draw_Fill, and cache pics. | `src/core/draw/gl_draw.ts` | GLQuake | Canvas2D, not GL quads. CSQC draw helpers use this same file. Also: CSQC itself is the QuakeC row. This row is the 2D draw. |
| Software | d_*.c | Every software span buffer and edge raster file. | `Not transcribed` | WinQuake | Omitted because this port is GLQuake. |
| Software | r_main, r_bsp, r_surf, r_edge, r_draw, r_light, r_sky, r_misc | Software refresh. r_part.c and r_sprite.c are not in this list; both are ported. | `Not transcribed` | WinQuake | The GL world is src/render/. These eight software files are omitted. |
| Software | draw.c (software) | Software 2D pics and characters. | `Not transcribed` | WinQuake | The GL pic path is gl_draw.ts on Canvas2D, under Replaced. |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

Ironwail and sezero QuakeSpasm. Source: Ironwail /tmp/ironwail/Quake and
QuakeSpasm /tmp/quakespasm/Quake, compared with src/ Origin headers and symbol
searches, December 2026.

| Tree | Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- | --- |
| Ironwail | Not ported | gl_sky.c | r_skyalpha, r_fastsky, and skywind. | Skybox load is ported in gl_sky.ts. Those commands are not. |
| Ironwail | Not ported | gl_rmain.c | r_oit, r_alphasort, and gl_zfix. | No those cvars under src/render/. Three.js transparency is used instead. |
| Ironwail | Partial | image.c | png, jpg, tga, pcx, and lmp, including loose server files. Skybox load is not limited to tga. | png, jpg, and tga from paks, and from a game directory's loose files the engine knows of (on disk, stored, or in the web server's `icaro-files.json`). No pcx or lmp. Image_FindExternal asks the server for no unlisted name. Sync skybox load is tga only. |
| Ironwail | Partial | r_showbboxes | Filters, links, and health colors on entity boxes. | Basic 0/1/2 in gl_rdebug.ts. Those extras are not. |
| QuakeSpasm | Not ported | gl_warp.c, r_world.c | r_oldwater. | r_litwater is ported in gl_water.ts. r_oldwater is not. |
| QuakeSpasm | Not ported | gl_warp.c | r_waterquality. | Not in src/. |
| QuakeSpasm | Not ported | gl_rmain.c | r_oldskyleaf. | Not in src/. |
| QuakeSpasm | Not ported | r_part.c | r_quadparticles. | Particle style is r_particles 0/1/2 in src/render/r_part.ts. |
| QuakeSpasm | Not ported | host.c, gl_rmisc.c | devstats, plus r_drawflat, r_pos, r_stereo, and r_stereodepth. | Not in src/. Also: devstats is host.c. The other names are renderer debug, so the row stays with the renderer. |
| QuakeSpasm | Partial | gl_model.c | r_noshadow_list and MOD_NOSHADOW skip shadows on listed models. | MOD_NOLERP is ported in mod_alias.ts. gl_rmain.ts still draws shadows for every alias model. Also: The flag would be set at model load. The gap that shows is the renderer drawing every alias shadow. |

QuakeSpasm-Spiked and FTE. A gap both share is one row tagged QSS and FTE.
Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

| Engine | Status | Where | Gap | In src/ |
| --- | --- | --- | --- | --- |
| QuakeSpasm-Spiked | Partial | r_part_fte.c | effectinfo .cfg particle scripts and r_particledesc. Ported: r_part configs named by r_particledesc and the map's particles/map_<name>.cfg, the keys falling and splashing particles use, DarkPlaces rain and snow, DarkPlaces effectinfo.txt (with its particlefont atlas, chains and lights), temp entities and svc_particle drawn by loaded effects, clipping against brush entities, model trails drawn by the loaded TR_* effects, the particleeffectnum, pointparticles and trailparticles builtins, entities' .traileffectnum and .emiteffectnum with their map keys, ramps, beams, clipped decals, rain and snow from surfaces, models' r_effect and r_trail, r_part_maxparticles, lightning and grapple beams' effects, the trails and bursts particles emit, +name chains, uniformcircle, types' sounds, assoc and inwater, the colour keys, and spawnchance, spawntime, perframe, rotation and bounce, and the spawn modes and trail shapes (not syncfield). A full pool frees 256 particles, as QSS's does. Also the older effect names, r_partredirect, r_part namespace and te_explosion2_<start>_<length> recolouring. Also r_part_density, r_bouncysparks, r_particle_tracelimit and r_partinfo. Also r_part's light keys with r_lightflicker, clipbounce -2 splats, and splat marks that stay 20 s. Also types' pictures (texture, tcoords, atlas), blend modes and beam texture keys. Also line, fan and textured sparks, with the r_part_sparks cvars. Also QSS's draw order, syncfield and r_part_maxdecals. r_part_adaptive (Icaro's) lowers their limit below r_part_maxparticles while a touch device's frames are slow. Stains and clippeddecal's surface mask are compiled out of QSS; the lightmap stains (r_stains, off by default) are ported from FTEQW. | `src/core/client/part_script.ts, src/core/client/part_effectinfo.ts, src/core/client/part_decal.ts, src/core/client/part_surface.ts, src/render/r_part_script.ts` |
| FTE | Partial | client/p_script.c, p_classic.c | svc_particle and QC particle() go through the scripted system (pscriptRunParticleEffect): a loaded config's `pe_<colour>` effect, else pe_size3 (count over 130), pe_size2 (over 20) or pe_default, colour & ~7 with 8 random; count 255 runs pt_explosion. With no config, the defaults of a PSET_CLASSIC build (r_particlesystem "script", r_particledesc "classic"; without PSET_CLASSIC r_particledesc is "") hand everything to p_classic.c Classic_RunParticleEffect, id's NQ maths scaled by r_part_density (1). Per-map `particles/map_<name>.cfg`, r_part, particleeffectnum, pointparticles and trailparticles restyle or add effects. | As QSS: a loaded config's `pe_*` effects (`te_explosion` for count 255) take svc_particle, else id's (cl_parse.ts clParseParticleEffect, part_script.ts pscriptRunParticle, r_part.ts rRunParticleEffect), without r_part_density. No svcfte_particle2/3/4. |

### Already in src/

Ironwail and QuakeSpasm: Fog and skyfog, Skyboxes, Colored light, Entity alpha,
External png, tga, and jpg, r_litwater, r_waterwarp, Anisotropy. These are in
src/, so they are confirmation items, not gap rows.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

QuakeSpasm-Spiked: external images as QC pics (gl_draw.c Draw_TryCachePic, in
gl_draw.ts). These are in src/, so they are confirmation items, not gap rows.
Its ^ colour markup (pr_ext.c PR_Markup_Parse) is not in src/: gl_draw.ts
Draw_MarkupStringEx takes only the leading \1 or \2 and draws ^ codes as
written, as Ironwail (which compiles the markup out) does.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

FTE: fog, skyboxes. These are in src/, so they are confirmation items, not gap
rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

### Undecided

These comparisons stayed open, so they are not rows. Alpha pass order versus
Ironwail R_GetEffectiveAlphaMode is not settled.

Settled: r_lightmapwide is QuakeSpasm's read-only flag for its 10-bit packed
lightmap upload (set from gl_packed_pixels). gl_lightmap.ts uploads each
style's raw 8-bit samples and the world shader scales them by the lightstyle
values and gl_overbright in floating point, so style light never hits the
8-bit ceiling QuakeSpasm widens. Only the dynamic-light plane is stored as
clamped bytes (rBuildDynamicLightmap, rLightmapByte), as QuakeSpasm's
narrow path does, and it adds to the style light in the shader. There is no
cvar to port.

## Sound

Sound start and placement, WAV load, the Web Audio mix that replaces snd_mix.c,
and CD/tracker music.

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/core/sound/snd_dma.ts` | sInit, sStartSound, sStaticSound, and sUpdate. Channel paint is the snd_mix replacement. |
| `src/core/sound/snd_mem.ts` | sLoadSound and WAV load. |
| `src/platform/browser/audio/cd_audio.ts` | CDAudio_Play and pause. Music files. There is no CD-ROM. |
| `src/platform/browser/audio/bgm_tracker.ts` | Tracker music from bgmusic.c. |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Ported | snd_dma.c | S_Init, S_StartSound, S_StaticSound, and S_Update. Channel paint is the snd_mix replacement. | `src/core/sound/snd_dma.ts` | WinQuake; Ironwail | Ironwail adds the snd_waterfx underwater filter. |
| Ported | snd_mem.c | S_LoadSound and WAV load. | `src/core/sound/snd_mem.ts` | WinQuake; QuakeSpasm; Ironwail |  |
| Replaced | snd_mix.c, snd_win.c | S_PaintChannels and the paintbuffer. | `src/core/sound/snd_dma.ts` | WinQuake | A Web Audio graph replaces the mixer. snd_dma.ts still starts and places sounds. |
| Replaced | cd_audio.c, bgmusic.c | CDAudio_Play, pause, and tracker music. | `src/platform/browser/audio/cd_audio.ts, bgm_tracker.ts` | WinQuake; QuakeSpasm; Ironwail | Music files and a tracker. There is no CD-ROM and no cd command. bgm_tracker.ts is Icaro's (libopenmpt). Also: The source map lists CD and tracker music with the platform layer. They are the music half of sound. |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

Ironwail and sezero QuakeSpasm. Source: Ironwail /tmp/ironwail/Quake and
QuakeSpasm /tmp/quakespasm/Quake, compared with src/ Origin headers and symbol
searches, December 2026.

| Tree | Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- | --- |
| Ironwail | Not ported | snd_dma.c | snd_filterquality. | Not in snd_dma.ts. Nor are sndspeed and snd_mixspeed, which tune a mixer the port does not have; _snd_mixahead is registered, for configs, and does nothing. |

QuakeSpasm-Spiked and FTE. A gap both share is one row tagged QSS and FTE.
Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

| Engine | Status | Where | Gap | In src/ |
| --- | --- | --- | --- | --- |
| QuakeSpasm-Spiked | Not ported | snd_voip.c | Opus voice and PEXT2_VOICECHAT. Also: PEXT2_VOICECHAT is the net flag. The feature is voice playback. | Not in src/. |
| QuakeSpasm-Spiked | Not ported | protocol_defs.ts | SND_FTE_* sound fields: time offset, pitch, velocity, and loop. Also: The fields would sit in the net protocol header. They describe sounds, so the row stays with sound. | Fitz SND_LARGEENTITY and SND_LARGESOUND only. |

### Already in src/

Ironwail and QuakeSpasm: snd_umx, bgmusic order, and the snd_codec.c music
formats (QuakeSpasm's codecs serve music only; the browser decodes ogg, opus,
mp3, flac, and wav in cd_audio.ts, and libopenmpt plays it, s3m, xm, and mod in
bgm_tracker.ts). Sound effects are WAV only in snd_mem.ts, as in QuakeSpasm.
These are in src/, so they are confirmation items, not gap rows.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

## Platform

Process, zone, common file and message helpers, math, localization, default.cfg,
the video context, and mouse input.

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/platform/sys.ts` | Sys_Printf, Sys_Error and Sys_FloatTime. The Windows process layer is the browser host. |
| `src/platform/browser/vid.ts` | VID_Init, the window, and the GL context. Three.js owns the context. |
| `src/platform/browser/in_web.ts` | IN_Init, IN_Move, mouse, and joystick. Pointer lock replaces the OS input layer. |
| `src/core/common/` | comInit (`common.ts`), comParse / `ComParser` (`parse.ts`, `parse_state.ts`), `SizeBuf` (`sizebuf.ts`), `msgRead*` (`msg.ts`), `msgWrite*` (`msg_io.ts`), `msg_state.ts`, `CommandArgs` (`com_args_host.ts`, `com_args.ts`, `com_args_state.ts`). |
| `src/core/pak/` | Virtual filesystem (`PakFileSystem`, binary `.pak` format/validation, lazy disk/Range/Blob readers) + thin `COM_*` facade (`pak.ts`). Search order as Quakespasm-Spiked's `COM_AddGameDirectory`: each game directory's loose files above its own paks, its paks are those in `pak.lst`, `pakN.pak` and every other `*.pak` (`-nowildpaks`), and a game directory needs no pak; over HTTP a directory's loose files come from its `icaro-files.json` listing. |
| `src/core/common/mathlib.ts` | angleVectors, boxOnPlaneSide, and anglemod. |
| `src/core/common/loc_store.ts`, `loc.ts`, `unicode_translit.ts` | Localization strings (`LocalizationStore` + thin `loc*` facade, `utf8ToQuake`). |
| `src/core/common/zone.ts` | Only `memoryInit` and the no-op `flush` command; the JS heap replaces the C zone, hunk, and cache allocators. |
| `src/games/quake/default_cfg.ts` | Stock default configuration. |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Replaced | gl_vidnt.c | VID_Init, the window, and the GL context. | `src/platform/browser/vid.ts`, `src/platform/vid_state.ts` (vid_t, vid_vsync), `src/platform/browser/vid_vsync.ts` | GLQuake | Three.js owns the context (WebGPU, with a WebGL2 fallback). Also: The source map lists this with the renderer. It is the window the renderer draws into. |
| Replaced | in_win.c, in_sdl.c | IN_Init, IN_Move, mouse, and joystick. | `src/platform/browser/in_web.ts` | WinQuake | Pointer lock and browser mouse events replace the OS input layer. Also: The source map lists this with the client. IN_Move feeds client movement. |
| Split | common.c | COM_Init, COM_Parse, pak search, SZ_*, and MSG_Read / MSG_Write, split across those modules. | `src/core/common/` (`common.ts`, `sizebuf.ts`, `msg_io.ts`, `msg.ts`, `msg_state.ts`, `com_args_host.ts`, `com_args.ts`, `com_args_state.ts`, `parse.ts`, `parse_state.ts`, `link.ts`, `path.ts`, `wordwrap.ts`, `con_print.ts`), `src/core/pak/` (`pak.ts`, `pak_format.ts`, `pak_readers.ts`, `pak_fs.ts`) | WinQuake | Also: MSG_Read and MSG_Write also serve net. pak search serves every area. The row stays with common. |
| Ported | mathlib.c | angleVectors, boxOnPlaneSide, and anglemod. | `src/core/common/mathlib.ts` | WinQuake |  |
| Split | common.c (LOC_*) | Localization strings (`LocalizationStore` + thin `loc*` facade, `utf8ToQuake`). | `src/core/common/loc_store.ts`, `loc.ts`, `unicode_translit.ts` | Ironwail |  |
| Ported | default.cfg | Stock default configuration. | `src/games/quake/default_cfg.ts` | Ironwail | Ironwail's embedded default_cfg.h (QuakeSpasm's qs_pak default.cfg), run when no pak has a default.cfg; id's ships in pak0, not in the source. Leaves out scr_autoscale, bind F11 zoom_in, and contrast 1.2. |
| Replaced | zone.c | Zone, hunk, and cache allocators (`Z_Malloc`, `Hunk_Alloc`, `Cache_Alloc`). | `src/core/common/zone.ts` | WinQuake | Replaced by the JS garbage-collected heap; `zone.ts` keeps only `Memory_Init` and the no-op `flush` command for console/config parity. |
| Replaced | sys_win.c | Sys_Printf, Sys_Error and Sys_FloatTime. | `src/platform/sys.ts` | WinQuake | The Windows process layer is the browser host. |
| QuakeWorld | md4.c | CD-key hash. | `QW md4.c` | QuakeWorld | QuakeWorld-only. Not part of WinQuake. |
| QuakeWorld | buildnum.c | QuakeWorld build number. | `QW buildnum.c` | QuakeWorld | QuakeWorld-only. Not part of WinQuake. |
| QuakeWorld | gas2masm, qwfwd | Assembler build helper and the QuakeWorld proxy. | `QW tools` | QuakeWorld | Tools, not the game. Not part of WinQuake. Also: qwfwd is a net proxy. The source map groups it with the assembler helper as tools, so both stay on this one row. |
| Software | DOS and other sys_*, vid_*, snd_*, in_*, cd_*; conproc.c, nonintel.c, mplib.c, dos_v2.c | Platform variants of the C port. | `Not transcribed` | WinQuake | The roles this game needs (time, video, input, sound, music) are under Replaced. Also: Video is the vid.ts row, input is in_web.ts, and sound and music are the Sound area. This row is the leftover C platform variants. |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

Ironwail and sezero QuakeSpasm. Source: Ironwail /tmp/ironwail/Quake and
QuakeSpasm /tmp/quakespasm/Quake, compared with src/ Origin headers and symbol
searches, December 2026.

| Tree | Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- | --- |
| Ironwail | Not ported | host_cmd.c | HTTP add-on mod list and KEX CDN install. | Not ported. The web build uses its own data path. Also: map, save, and spawn in the same file are the Server host_cmd.c row. |
| Ironwail | Partial | in_sdl.c | joy_invert, joy_sensitivity_*, joy_flick*, joy_swapmovelook, joy_deadzone_trigger, joy_device, and gyro_* (gamepad gyro). | in_web.ts has deadzone, outer threshold, exponent, rumble, and enable. Also: Same input layer as the in_win.c replacement. It feeds the client. |
| QuakeSpasm | Partial | common.c | LOC_LoadFile falls back to localization/loc_*.txt inside QuakeEX.kpf. | loc.ts uses COM_LoadFile only. |

QuakeSpasm-Spiked and FTE. A gap both share is one row tagged QSS and FTE.
Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

| Engine | Status | Where | Gap | In src/ |
| --- | --- | --- | --- | --- |
| QuakeSpasm-Spiked | Not ported | fs_zip.c | pakN.pk3, .kpf, and zip mounts. | pak.ts is .pak only. The QuakeEX.kpf loc fallback is already the sezero QuakeSpasm partial. This row is the general archive mount. |

### Already in src/

Ironwail and QuakeSpasm: LOC text via COM_LoadFile, host_timescale, vid_vsync,
Dynamic resolution. These are in src/, so they are confirmation items, not gap
rows.

QuakeSpasm-Spiked: ex_centerprint, ex_bprint, and ex_sprint placeholders. The
"{#}" in QSS's pr_ext.c descriptions means {N}: its LOC_ParseArg accepts {} and
{N}, as parseArg (src/core/common/loc_store.ts) does. The builtins map to
pfCenterprint, pfBprint, and pfSprint, whose pfVarString runs locFormat
when the string has placeholders, as Ironwail's does.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

### Undecided

None. The QSS {#} placeholder comparison is settled under Already in src/.

## Model

BSP, alias, and sprite load. WinQuake model.c and gl_model.c are one loader in
src/core/model/. World collision is Server (world.ts). World drawing is Renderer
(gl_world_*.ts).

### Where it lives

Directories from the source map that hold this area. Source: id-Software/Quake
WinQuake and QW, sezero/quakespasm, andrei-drexler/ironwail, compared with src/
Origin headers. December 2026.

| Folder | Quake pieces |
| --- | --- |
| `src/core/model/` | `ModelCache` (`model_cache.ts`, `model.ts`, `mod_shared.ts`, `model_state.ts`, `mod_types.ts`), BSP (`mod_brush.ts`, `bsp_bspx.ts`, `bsp_external.ts`, `bsp_geometry.ts`, `bsp_tree.ts`), alias (`mod_alias.ts`), and sprite (`mod_sprite.ts`). WinQuake model.c and gl_model.c are merged here. |
| `src/core/model/bspfile.ts` | BSP lumps, including BSP2. |
| `src/render/gl_model_upload.ts` | Texture upload, split out of model load. Drawing stays in src/render/. |

### Files and status

Each row is an original Quake file and the module that holds it. Ported, Split,
and Merged are in src/. Replaced still does the job on the JS heap, in the
browser, or in Three.js. QuakeWorld and Software are the census rows left
unported. Source: id-Software/Quake WinQuake and QW, sezero/quakespasm,
andrei-drexler/ironwail, compared with src/ Origin headers. December 2026.

| Status | C file | Symbol | In src/ | Upstream | Note |
| --- | --- | --- | --- | --- | --- |
| Merged | model.c, gl_model.c | Mod_ForName for BSP, alias, and sprite. The two C files are one model loader. | `src/core/model/` | WinQuake; GLQuake; QuakeSpasm; Ironwail; Quakespasm-Spiked | Also: The source map lists this loader with the renderer. GPU upload is the next row. World drawing stays under Renderer. |
| Split | gl_model.c (GPU upload) | Texture upload, split out of model load. | `src/render/gl_model_upload.ts` | GLQuake; QuakeSpasm; Ironwail; Quakespasm-Spiked | Also: The file is under src/render/. Alias and world drawing stay under Renderer. |
| Ported | bspfile.h | BSP lumps, including BSP2. | `src/core/model/bspfile.ts` | WinQuake; QuakeSpasm; Ironwail | Also: The source map lists the header with the renderer. It is the world and model file format. |

### Source-port gaps

Ironwail, QuakeSpasm, QuakeSpasm-Spiked, and FTE rows for this area. QuakeWorld
and the software renderer stay in the file table above, under those statuses. A
row that spans areas is listed once, with the other area named on the row.

Ironwail and sezero QuakeSpasm. Source: Ironwail /tmp/ironwail/Quake and
QuakeSpasm /tmp/quakespasm/Quake, compared with src/ Origin headers and symbol
searches, December 2026.

| Tree | Status | C file | What that tree does | What src/ does |
| --- | --- | --- | --- | --- |
| Ironwail | Not ported | gl_model.c | Mod_LoadMD3Model, and r_enhancedmodels_priority "md3,md5". | MD5 is ported. MD3 is not, in mod_alias.ts. |
| QuakeSpasm | Ported | gl_model.c | MOD_FBRIGHTHACK forces flames and Chthon bright. | progs/flame.mdl, flame2.mdl and boss.mdl are in src/games/quake/assets.ts fullLightModels; gl_rmain.ts applies it with gl_overbright_models 0. |
| QuakeSpasm | Partial | gl_model.c | external_textures can disable loose texture lookup. | bsp_external.ts always uses Icaro's external rules. Intentional. |

QuakeSpasm-Spiked and FTE. A gap both share is one row tagged QSS and FTE.
Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

| Engine | Status | Where | Gap | In src/ |
| --- | --- | --- | --- | --- |
| QSS and FTE | Partial | bsp_bspx.ts, bsp_external.ts, bsp_lightscale.ts | BSPX lumps past RGBLIGHTING, LIGHTING_E5BGR9 and LIGHTGRID_OCTREE: LIGHTINGDIR, BRUSHLIST, VERTEXNORMALS / FACENORMALS, and ENVMAP. Also: The renderer would consume the extra lighting. The lumps are ignored at model load. | Those lumps are ignored. RGBLIGHTING, LIGHTGRID_OCTREE (mod_lightgrid), LMSHIFT / LMOFFSET, DECOUPLED_LM, LMSTYLE16 / LMSTYLE (four styles a face), LIGHTING_E5BGR9 and the HDR .lit (version 0x10001) are ported, the HDR ones clipped to 8-bit lightmaps. |
| QuakeSpasm-Spiked | Not ported | gl_model.c | MAX_MOD_KNOWN 8192. | src/core/model/model_cache.ts uses 2048, on purpose (QuakeSpasm and Ironwail use 4096). |
| QuakeSpasm-Spiked | Not ported | gl_model.c | IQM and r_replacemodels. | MD5 is ported. MD3 is already the Ironwail gl_model.c row, so it is not repeated here. |
| QuakeSpasm-Spiked | Partial | gl_model_upload.ts | gl_load24bit, and _pants and _shirt skin groups. Also: The upload file is under src/render/. The skins belong to model load. | _glow and _luma are ported. |

### Already in src/

Ironwail and QuakeSpasm: BSP2, .lit, MD5 (r_enhancedmodels), external_vis and
external_ents. These are in src/, so they are confirmation items, not gap rows.

Source: Ironwail /tmp/ironwail/Quake and QuakeSpasm /tmp/quakespasm/Quake,
compared with src/ Origin headers and symbol searches, December 2026.

QuakeSpasm-Spiked: BSPX RGBLIGHTING, external _glow and _luma, unsigned clipnode
children in bsp_tree.ts and Mod_MakeHull0 in mod_brush.ts. These are in src/, so they are
confirmation items, not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

FTE: BSP2 and 2PSB, .lit, BSPX RGBLIGHTING. These are in src/, so they are
confirmation items, not gap rows.

Source: Shpoike/Quakespasm qsrebase and fte-team/fteqw, compared with src/,
December 2026, on top of the earlier WinQuake (127 .c), QuakeWorld (109 .c),
Ironwail, and sezero QuakeSpasm passes.

### Undecided

These comparisons stayed open, so they are not rows. Which shipped maps need
LMSHIFT versus RGBLIGHTING is open.
