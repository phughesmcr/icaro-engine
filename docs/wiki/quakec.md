# QuakeC

The progs VM (the interpreter, edicts and `progs.dat`), the builtins, the QC
extensions, and the client's second VM for CSQC.

## In the code

- `src/vm/`: `exec.ts`, `edict.ts`, `builtins/core.ts` (builtins both VMs use,
  and `checkextension`), `progdefs.ts`.
- `src/server/builtins/`: `server_builtins.ts`, `particles.ts`, `surfaces.ts`.
- `src/client/csqc/program.ts`: the client VM; `screen_area.ts`: the `screen_*`
  globals. `content/base/csqc/`: the base game's HUD, the program to copy.
- Tests: `tests/vm/`, `tests/server/builtins/`,
  `tests/client/csqc/program_test.ts`.

## References

`WinQuake/pr_*.c`; extension builtins and `checkextension` as
Quakespasm-Spiked's `pr_ext.c`; the CSQC HUD as Ironwail's; `ftos` and `vtos`
as FTEQW's.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| id's opcodes and builtins | id | done | |
| Ironwail's extension builtins | IW | done | #255 |
| `checkextension` answers | QSS | partial | #808; the server offers `EXT_CSQC` and `EXT_CSQC_1`, the client its own list (with `FTE_STRINGS`); no to `DP_QC_TOKENIZE_CONSOLE` and names with unported builtins |
| String, cvar and maths builtins; `FRIK_FILE` | QSS | done | #857, #861 |
| Surface queries (`DP_QC_GETSURFACE`) | QSS, FTE | done | #864 |
| `spawnfunc_<classname>` | QSS, FTE | done | #816 |
| `.button3` to `.button8`, `.movement` | QSS, FTE | done | #873 |
| `EndFrame` | QSS, FTE | done | #877 |
| Particle effect, rain and snow builtins in the server's progs | QSS, FTE | done | #878, #887, #889, #892 |
| CSQC HUD | IW | done | #510, #521 |
| CSQC console, print, centerprint, damage and key hooks (`ConsoleCommand`, `Parse_Print`, `Parse_CenterPrint`, `Parse_Damage`, `InputEvent`), `+showscores` told to the program, and their builtins | QSS | done | PR 1 of the full CSQC (1022); `InputEvent` also gives a press the character it types, as FTEQW does (QSS passes 0); not yet: `setpause`, `keynumtostring_omgwtf`, the `_menu` forms, the `vid_conwidth` and `vid_conheight` autocvars |
| A program's `cmd` lines held until `begin` is sent, so Arcane Dimensions' `cmd csqcping` survives `spawn` | Icaro (QSS runs them at once) | done | PR 2 of the full CSQC (1025) |
| The client program's identity: MD4 `Com_BlockChecksum` of `csprogs.dat`, sent in the hello (`ICARO_REVISION` 10), full or HUD-only at load, `CSQC_Init`'s first argument, `serverkey` `*csprogs` and `*csprogssize`, `CSQC_Parse_StuffCmd` (full only) | QSS | done | PR 3 of the full CSQC (1028); the server's program is the one in its search path when the map spawns |
| `CSQC_UpdateView` and `CSQC_UpdateViewLoading` (full programs only) with the engine's scene: `clearscene`, `addentities` (engine masks), `setproperty`/`getproperty` for QSS's `VF_*`, `renderscene`, `project`, `unproject`, `drawworld` in `RenderFrame`; Arcane Dimensions draws its own view | QSS | done | PR 4 of the full CSQC (1035); particles still drawn with `VF_DRAWWORLD` 0; several views a frame since PR 13 |
| The world's state per VM: `World` (`src/sim/world_state.ts`: the areanodes and the owner's world model, edicts, models and time) passed to `svLinkEdict`, `svMove` and the area queries; the server's is `sv.world`, so the client's program can have one of its own | Icaro (C's `world.c` statics) | done | PR 5 of the full CSQC (1053); no behaviour change, bench checksums unchanged |
| CSQC entities, server side: `SendEntity`, `SendFlags` and `pvsflags` fields, `MSG_ENTITY`, `enablecsqc` and `disablecsqc`, a per-client mask of pending flags that a dropped datagram's frame returns, `svcdp_csqcentities` sized as `ICARO_REVISION` 11 (the client skips it until PR 9) | QSS | done | PR 8 of the full CSQC (1062); no client sends `enablecsqc` yet, so no live run exercises the loss path |
| CSQC entities, client side: `CSQC_Ent_Update`, `_Remove` and `_Spawn` (sized, and QSS's unsized form of a 999 demo), the `Read*` builtins and `ReadPicture`, `CSQC_Parse_Event` on `svcfte_cgamepacket`, `CSQC_Parse_TempEntity` (true takes the message, false rewinds to the type byte), `sendevent` as `clcfte_qcrequest` (81) with the server's `CSEv_<name>_<types>`, `enablecsqc` sent after `CSQC_Init` of a full program | QSS | done | PR 9 of the full CSQC (1064); not yet: `CSQC_Event` (DP), `WritePicture` on the server, `F`, `I` and `U` in `sendevent`; browser: Arcane Dimensions' program loads full and sends `enablecsqc`, but it has no `CSQC_Ent_Update`, so no live entity update was run |
| Downloading the server's `csprogs.dat`: `ICARO_REVISION` 12's `ICARO_EXT_CSDOWNLOAD` request and `ICARO_EXT_CSPROGS` chunks (the one file the hello names, 4 KB a chunk, at most 8 MB, paced by the client's rate), size and `Com_BlockChecksum` checked before it runs, an IndexedDB cache of the last 8 programs, `cl_download_csprogs` (default 1, a user setting a server can't change); the program counts as the server's code and is never trusted | FTE (QSS never downloads) | done | PR 21 (#1088); the hash proves the file is the one the server named, not that the server is honest |
| `uri_get` and `uri_post` (#513) with `URI_Get_Callback(id, code, body, length)` (200 is 0, a network error -1), over `fetch` with no credentials, redirects or referrer; at most 32 in flight, a reply cut at 1 MB, dropped when the program unloads, `pr_enable_uriget`; the program's own origin is free, any other origin (and every origin for a downloaded program) needs `csqc_uri_allow <origin>`, per program hash for the session; FTE's string-buffer form is refused | FTE (QSS's is a stub) | done | PR 24 (#1090); the client program only, the server's `uri_get` stays missing |
| `sendpacket` (#242) and the server program's `SV_ParseConnectionlessPacket(sender, body)`: `ICARO_REVISION` 13's `ICARO_EXT_PACKET`, FTE's out-of-band packet carried on the game connection to the server the client is connected to (any other address is `NETERR_NOROUTE`), at most 1023 bytes, 10 a second with a burst of 10 on each side, run for a spawned client with `self` the client's player and the client's address as the sender; a progs without the hook drops it | FTE (QSS has neither) | done | PR 25 (#1097); no UDP: nothing leaves the connection, so no other host is reachable |
| MenuQC | QSS, FTE | missing | |
| Precache or `setmodel` during play | QSS, FTE | partial | a name already precached works (#871); a new one ends the map (N4) |
| `tracebox`, and `traceline`'s extra `MOVE_*` flags and forms | QSS, FTE | missing | `traceline` takes id's four arguments; the flags are FTE's |
| `findfloat`, `findchain`, `findflags`, `copyentity` | QSS, FTE | missing | also FTE's `findradius_list` |
| `bitshift`, `whichpack`, `search_begin`, string buffers (`buf_*`) | QSS, FTE | missing | |
| `te_*` temp entity builtins, other than rain and snow | QSS, FTE | missing | |
| `multicast`, `globalstat` | QSS, FTE | done | PR 30: `MSG_MULTICAST` as QSS's `SV_Multicast` (a private datagram per client for the unreliable PVS and one-client forms; PHS reaches every client, as in QSS) |
| `registercvar`, `forceinfokey` | QSS, FTE | missing | |
| `checkbuiltin`, `builtin_find` | QSS, FTE | missing | |
| `uri_get` (server program), `digest_hex`, `isbackbuffered` | QSS, FTE | missing | the client program's `uri_get` is done (PR 24) |
| `addprogs`, `externcall` and the other `extern*` | FTE | missing | designed in the design doc |
| `sleep`, `fork`, `abort` | FTE | done | PR 27 |
| `skel_*` (create, build, bone queries and matrices, copy, delete), `skeletonindex`, the base-frame fields and the model events | FTE | partial | PR 19 (#1091); not the ragdoll builtins (Decision 5), `skel_mmap` or the `_ptr` ones |
| `shaderforname`, RGB `lightstyle` | FTE | missing | |
| `calltimeofday`, `stuffcmdflags`, `pointcontentsmask` | FTE | missing | |
| `SV_PausedTic` | FTE | missing | |
| The `GameCommand` entry point | QSS | missing | |
| `sv_gameplayfix_random` | IW | missing | `random()` can return 0, which Ironwail's default never does |

## Open issues

- Quoth and Copper haven't been run against the current `checkextension`
  answers. (unchecked)

## Projects

| Project | Status | PR |
| --- | --- | --- |
| The program's own edicts: a client table (`edAlloc`/`edFree` on the client VM, slot 1 first, `time` of the program), the model list (`precache_model`, `setmodel`, `setmodelindex`, `getmodelindex`, negative indices), id's entity builtins on that table (`makevectors`, `setorigin`, `setsize`, `spawn`, `remove`, `find*`, `findchain*`, `findradius`, `nextent`, `pointcontents`, `traceline`, `tracebox`, `tracetoss`, `checkpvs`, `touchtriggers`, `copyentity`, `wasfreed`, `edict_num`, `num_for_edict`, `etof`/`ftoe`), `addentity` and `addentities` (`drawmask`, `predraw`, `alpha`, `scale`, `frame2`/`lerpfrac`/`frame1time`/`frame2time` as `LERP_EXPLICIT`, `RF_VIEWMODEL`, `RF_EXTERNALMODEL`, `RF_WEIRDFRAMETIMES`), a stable `Entity` per edict, `setattachment` (`tag_entity` as an offset in the parent's axes) and the entity-field reflection builtins (`numentityfields` to `putentityfieldstring`) | QSS | partial | PR 6 of the full CSQC (1061); not yet: `colormod`, `RF_DEPTHHACK`/`ADDITIVE`/`USEAXIS`/`NOSHADOW`, tag lookup (`gettagindex`, `gettaginfo`, `rotatevectorsbytag`), `pushmove`, `getlight`, `frameforname` and kin, `getsurface*` on a client model, `loadfromdata`, `getentitytoken`, `findbox`, clipping against the server's entities |
| The program's effects and sound: `sound`, `pointsound`, `localsound`, `ambientsound`, `stopsound`, `precache_sound`, `soundlength`, `SetListener`, `CSQC_Event_Sound` (the wire's sound, volume 0 to 255, can swallow it); `lightstyle`, `getlightstyle`, `getlightstylergb`; `particle`, `particleeffectnum` (the program's own effects are negative), `pointparticles`, `trailparticles`; `te_*` through the game module's `TempEntities.spawn` (the wire's own code, so the beams, explosions and sounds are the same), `te_muzzleflash`, `dynamiclight_add`/`adddynamiclight` (one frame), `dynamiclight_spawnstatic`/`_get`/`_set` (the program's own persistent lights, drawn as client dynamic lights: origin, colour, radius, style, die time and decays; the other fields are kept and read back; at most 32 drawn at once; none of the map's own lights, since the BSP's are lightmapped) | QSS | partial | PR 7 of the full CSQC (1065); not yet: the DarkPlaces particle spawner (`initparticlespawner` to `spawnparticle`, the `particle_*` globals), `adddecal`, `boxparticles`, `getsoundtime`, `getchannellevel`, `soundupdate`, `getsoundindex`, `soundnameforindex`, `particleeffectquery`, `te_bloodshower`, `te_explosionrgb`, `te_particlecube`, `effect` and the scripted-only `te_blood`, `te_spark`, `te_smallflash`, `te_plasmaburn`, `te_flamejet` (unbound, so `checkextension` stays false), `CSQC_Parse_TempEntity` (PR 9) |
| The program's input and player physics: `CSQC_Input_Frame` (full programs; the `input_*` globals and `clientcommandframe`/`servercommandframe`, what it leaves is sent, angles included) and `getinputstate` (`input_*` for a move still held or the one in the making); `runstandardplayerphysics` on the client's own prediction (pmove for `WALK`, QSS's `PM_FLY` for `FLY`, NetQuake's arm for `NOCLIP`, as the server's #347), writing back what QSS's does: the jump held and the ladder in `.pmove_flags`, `groundentity` (one of the program's own solids, which are in the way as the server's are, or world) and the water jump in `teleport_time`; `setcursormode`/`getcursormode` (pointer lock released, `CSQC_InputEvent` `CSIE_MOUSEABS`), `CSIE_MOUSEDELTA` (swallows the look), `setsensitivityscaler`/`setsensitivityscale` (mouse, stick and touch look) | QSS | partial | PR 10 of the full CSQC (1067); not yet: `getmousepos`, `setmousepos`, `CL_RotateMoves` and `CSQC_Parse_SetAngles` (the revision-9 teleport turns the moves), gyroscope and axis events, `input_cursor_*`, `input_clienttime`, the VR `input_*`, `pmove_*` and `movevar_*` globals, `controller_*`/`gp_*` rumble and layout |
| The engine's entities in the program: `deltalisten` (a listener per model name or `"*"`, run on a mirror edict of the frame's entity with `isnew`, a true return keeps the engine from drawing it; `RSES_NOLERP`/`NOROTATE`; mirrors freed through `CSQC_Ent_Remove` when an entity leaves the frame) and `getentity`/`getentityvec` (QSS's `GE_*` fields: origin, vectors, scale, alpha, colours of a player's pants and shirt, skin, model index, effects, frame, angles); full programs only | QSS, FTE | partial | PR 20 (#1083); not yet: the entity state Icaro doesn't keep (solid, velocity, `colormod`, glow, tags), `RSES_NOLIGHTS`/`NOTRAILS` (the engine's lights and trails still run), FTE's `GE_MINS` to `GE_LIGHT` |
| The program's polygons, lines and turned pictures (FTEQW's): `R_BeginPolygon`/`R_PolygonVertex`/`R_EndPolygon` (2D by the third argument or `DRAWFLAG_2D`, drawn at once as a fan with a colour a vertex; 3D into a fixed 16384-vertex scene list that `clearscene` empties and `renderscene` draws, depth-tested, clockwise faces only unless `DRAWFLAG_TWOSIDED`), `R_EndPolygonRibbon`, `drawline`, `drawrotpic`, `drawrotsubpic`, `drawrotpic_dp`; the optional `drawflag` of `drawpic`, `drawsubpic`, `drawfill`, `drawstring`, `drawrawstring` and `drawcharacter`; additive and modulate blends in the 2D pass | FTE | partial | PR 12 (#1085); not yet: a DarkPlaces program's 2D-or-3D guess (PR 28), repeating texture coordinates, `addtrisoup_simple` (PR 27) |
| Custom skins and per-entity light: `setcustomskin`, `loadcustomskin`, `applycustomskin` and `releasecustomskin` (FTEQW's id rules; a skin's `replace` image, from the paks, and `q1upper` and `q1lower` colours are drawn on alias and MD5 models) and `addentity_lighting` (the average and range as the entity's light) | FTE | partial | PR 14's skins (#1099); not yet: `compose`, `geomset`, `qwskin` and `h2class` (read, not drawn), `replace` for a model of several surfaces, `addentity_lighting`'s direction |
| Several `renderscene`s a frame (up to four, each drawn as called into its `VF_MIN` and `VF_SIZE` rectangle, over the views before it, with depth cleared and colour kept; the fifth is dropped with one warning), 2D drawn before a `renderscene` going under it and after it over it (the 2D list is drawn and emptied at each scene), a view with `VF_DRAWWORLD` 0 blended over the views and 2D before it, the water warp and gamma applied in each view's own rectangle, `VF_SKYROOM_CAMERA` (the skyroom drawn from that place, with an optional axis and angle to turn it), `VF_VRBASEORIENTATION` (where a WebXR headset's room is in the world: angles and origin) | FTE | partial | PR 13 (#1089); not yet: the camera's place in the server's PVS (a skyroom outside it shows nothing), more than one view in WebXR (only the first is drawn, and 2D stays over it); `VF_VRBASEORIENTATION` is untested on a headset |
| Render targets: `setviewprop(VF_RT_DESTCOLOUR0, name, format, size)` makes a texture (RGBA8, RGBA16F or RGBA32F, up to 2048 a side, 8 at once); `renderscene` draws into it until it is set to `""`; `drawpic`, `drawsubpic` and polygons draw it by name | FTE | partial | PR 14 (#1095); not yet: 2D drawn into a target, `VF_RT_DESTCOLOUR1` to 7, `VF_RT_DEPTH`, `VF_RT_SOURCECOLOUR`, `VF_RT_RIPPLE`, `VF_ENVMAP` and `precache_cubemap` (accepted, not drawn), `r_uploadimage` and `r_readimage` (need pointers, PR 27), targets in WebXR |
| Fonts: `loadfont` and `findfont` (a TrueType or OpenType file in a pak, through the browser's `FontFace`; up to 32 slots of 16 sizes) and the `drawfont` global, which `drawstring`, `drawrawstring` and `stringwidth` obey; the character set draws until a font has loaded or when it fails | DarkPlaces, FTE | partial | PR 17 (#1096); not yet: `loadfont`'s `scale=`, `outline=`, `blur=` and `voffset=`, fontmap and system-font names, `drawfontscale`, a font that is a loose file |
| The client program's own `checkextension` list: the server's names and the client-only `EXT_CSQC`, `EXT_CSQC_1`, `DP_GFX_FONTS`, `FTE_QC_CUSTOMSKINS`, `DP_QC_STRINGBUFFERS`, `DP_QC_CRC16`, `DP_QC_URI_ESCAPE`, `DP_QC_FS_SEARCH`, `DP_QC_FS_SEARCH_PACKFILE`, `DP_QC_WHICHPACK`, `FTE_CSQC_SERVERBROWSER` and `FTE_CSQC_ALTCONSOLES`, each offered only while every builtin it lists is bound in the asking VM (with `FTE_STRINGS` bound) (the server never offers them; `FRIK_FILE` is the server's list's, answered here too) | FTE | partial | PR 29 adds the three string-buffer, CRC and URI names; the follow-up (#1105) adds the file-search, pack, server-browser and console names; `FTE_INFOBLOBS` is not offered (it needs a protocol extension); not yet: the other client names (`FTE_CSQC_*`, `DP_CSQC_*`, polygons, scenes, targets) which wait for a decision on each one's whole promise |
| Full CSQC: every client entry point, global, field and builtin of Quakespasm-Spiked, with FTEQW's and DarkPlaces' where QSS lacks them | in progress: design merged (#1010); PRs 1 (1022), 2 (1025), 3 (1028), 4 (1035), 5 (1053), 6 (1061), 7 (1065), 8 (1062), 9 (1064), 10 (1067), 11 (1024, 1027, 1029, 1038), 12 (1085), 13 (1089), 14 (1095, skins 1099), 15 (1087), 16 (1092), 17 (1096), 18 (1084), 19 (1091), 20 (1083), 21 (1088), 22 (1094), 23 (1098), 24 (1090), 25 (1097), 26 (1100), 27 (1086), 28 (1093, follow-up 1101), 29 (1103) and 30 (1104) merged, with the client's own extension list (1102), PR 26's leftovers (1105) and csqctest's view (`view_angles`, the view-height and ideal-pitch stats; 1108), persistent lights (`dynamiclight_get`, `_set`, `_spawnstatic`; 1111) and the typed character in `CSQC_InputEvent` (1114); `CSIE_PASTE` is not built (FTEQW's own code for it is commented out); not yet: `addprogs` and `extern*` (design note only), `r_uploadimage` and `r_readimage`, ragdoll (`skel_ragupdate`, `skel_set_bone_world`), `skel_mmap` and the `skel_*_ptr` builtins, so `FTE_CSQC_SKELETONOBJECTS` is not advertised | #1010 |

Designed in csqc-full-design, whose appendix
gives each of the three engines' CSQC symbols a PR or a reason. 29 PRs:

- **Arcane Dimensions runs (PRs 1 to 4):** the console and event hooks,
  `csqcping`, the csprogs identity, and `CSQC_UpdateView` with the engine's
  scene.
- **The core (PRs 5 to 10 and 15):** client edicts, effects, CSQC entity
  networking, input and prediction, and the common builtins.
- **The rest:**
  - renderer work: 2D on the GPU, several scenes a frame, 3D over 2D, render
    targets, fonts, GPU skinning and IQM;
  - 2D and FTE's 3D polygons and `deltalisten`;
  - binding writes and files, with rules for a downloaded
    program;
  - progs version 7 with FTE's opcodes, and FTE- and DarkPlaces-header
    programs.

MenuQC is a follow-on project. FTE's editor, physics, navmesh, shader scripts
and debugger are not planned until a mod needs one, and `js_run_script` is
refused (the design's Decisions).

## Making a HUD

A client program, `csprogs.dat`, runs on each player's screen. One with a
`CSQC_DrawHud` and no `CSQC_UpdateView` is **HUD-only**: the engine draws the
world and the program draws over it. Start from Icaro's own,
[hud.qc](../../content/base/csqc/hud.qc); `HUD_More` in it is the place for
ammo, keys or a score.

1. Copy `content/base/csqc/` and change it. `progs.src` names the output and
   the files; `defs.qc` declares the few globals and builtins the program uses.
2. Compile it in that folder with [FTEQCC](https://www.fteqcc.org/):
   `fteqcc -Tid -O1`. Its warning Q208 ("system defs not recognised") is
   expected, because `defs.qc` leaves out the server's globals.
3. Put `csprogs.dat` in your game's folder or its pak, beside `progs.dat`. It
   is read when a level loads. A guest who has none, or another one, gets the
   host's over the connection.

To change the base game's own HUD, edit it in place and run `deno task base-qc`
([README](../../content/base/qc/README.md)).

The engine calls, if the program has them:

| Function | When |
| --- | --- |
| `CSQC_Init` | the program loads, at the start of every level: load pictures here |
| `CSQC_DrawHud(virtsize, showscores)` | each frame |
| `CSQC_DrawScores(virtsize, showscores)` | after it, and by itself when the level is over (`intermission` 1 or 2) |
| `CSQC_Parse_Damage(save, take, dir)` | the player was hurt; return `FALSE` to keep the engine's tint |

Everything is drawn in units, not pixels: `virtsize` is the screen's size in
them, about 560 by 260 on a phone on its side and 390 by 840 on one held
upright. `scr_sbarscale` changes it.

Declare any of these globals and the engine fills them in, in the same units,
before each drawing call (Icaro only):

| Global | What it is |
| --- | --- |
| `vector screen_safe_min, screen_safe_max` | the corners of the area that no notch, rounded corner or home bar hides |
| `vector screen_touch_min, screen_touch_max` | the corners of the row of touch buttons along the top; equal when there are none |
| `float screen_message_top` | the program sets it: the engine's messages start below it |

On a phone, thumbs cover the lower corners, so draw along the top.

`cl_nocsqc 1` turns client programs off. A program with an error is unloaded
and the console says why; the base game then shows its health as a line of text.

## Decisions

- A `csprogs.dat` is used only by the game module it came with: content that
  names its own module (`icaro-module.txt`) over Icaro's base doesn't get the
  base's HUD, and a game folder that names none does.
- The globals `screen_*` are set by name and not read with `getproperty`, so
  that they need no number another engine might use.
- `intermission` and `intermission_time` are set before every drawing call, so
  `CSQC_DrawHud` can tell a cutscene (3) from play.

- #80 is `infokey`, as in Quakespasm-Spiked and FTEQW; the rerelease's
  `finaleFinished` and `localsound` bind by name. Ironwail gives them #79 and
  #80 (D7, #806).
- `ftos` and `vtos` print as FTEQW; `pr_brokenfloatconvert 1` brings back id's
  `%5.1f` (D8, #806).
- The runaway-loop limit is Quakespasm-Spiked's, not id's 100000 (#809).
- A broken `progs.dat` or entity string is a `hostError`, as in Ironwail,
  where id calls `Sys_Error`. Bad edict, function and field numbers are QuakeC
  run errors (#779).
- `remove` refuses the world and client entities, as FTEQW does (#785).
- `traceline` zeroes NaN vectors and `lightstyle` ignores an out-of-range
  style, as QuakeSpasm and Ironwail do.
- `clientstat` refuses strings, as QuakeSpasm, Quakespasm-Spiked and Ironwail
  do, though Arcane Dimensions asks for them.
- The temporary string ring stays, as QuakeSpasm (#882).
- A progs' `SV_RunClientCommand` moves its players, per step after
  `PlayerPreThink` and the player's think, with the `input_*` globals set
  (`input_timelength`, `input_angles`, `input_movevalues`, `input_buttons`,
  `input_impulse`, `input_sequence`, `input_servertime`); `PlayerPostThink`
  follows once per packet. What `PlayerPreThink` leaves stays, as in QSS;
  #347 on the player reads a `teleport_time` it wrote as the lock from before
  it, as a pmove step does. No fill move runs for a client that falls
  behind. A step where `runstandardplayerphysics` (#347, any
  edict) didn't link the player links it with triggers. Clients predict the
  walk in the standard hull. A progs' `SV_PlayerPhysics` runs in place of
  `SV_ClientThink`, with the `input_*` globals, and its players are not
  predicted; `pr_no_playerphysics 1` (read as the progs loads) skips it, as
  FTEQW (stage 5 PR 7). Not yet: `input_weapon`, `input_cursor_*`,
  `input_clienttime`, `input_lightlevel`.
- The server moves a `MOVETYPE_WALK` player by pmove, after `PlayerPreThink`,
  unless the progs defines `SV_RunClientCommand` or `SV_PlayerPhysics`, the
  player has `.customphysics` or a running `.pausetime`, or its hull is not
  the standard one. id1's jump
  writes in `PlayerPreThink` are undone so pmove jumps; a mod's own jump speed
  is kept. Clients predict id1's `WaterMove` drag when the server sees the
  progs apply it; a mod the detection misreads sets `sv_predict_waterdrag`
  (`0` never, `1` always) from its config or with `cvar_set` (stage 5 PR 6).

## Design notes

csqc-full-design ([deleted](../README.md#deleted-documents)): every CSQC symbol of QSS,
FTE and DarkPlaces with its PR or reason, the test mods, the csprogs identity
and download, the renderer work, networking, security by program origin, and
the plan of PRs.
