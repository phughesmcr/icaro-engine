# Engine interfaces

The interfaces Phase 2 implements: the per-frame snapshot the renderer draws
(`RenderFrame`), the map-lifetime calls (`RenderSession`), the `Renderer` port,
what sound needs, and the `GameModule` a game hands the engine. The design
starts from a measurement of what crosses today's boundaries.

Measured on `dev` at `791098b` (the #346 merge). A snapshot: check counts
against the code before relying on them. Numbers marked _estimated_ were
reasoned from reading code, not measured.

Where this sits: `docs/architecture-plan.md` defines the platform, core and game
layers and the seams G1 to G6. The layer checker (`deno task layers`) reports 0
upward imports today, because the file-level violations have already been cut by
hook setters. What remains is what this doc addresses:

- `r_scene` (`src/core/engine_defs.ts`), an untyped bag of client state the
  renderer and sound code read (`cl: unknown`, `cls: unknown`);
- the hook setters, which wire game code into core at import time;
- game-side files that import renderer modules directly;
- three.js inside `src/core/` (21 files import it).

Step names used below come from the maintainer's staged plan for this work,
which is not in the repository:

- **1B**: one trust model for cvars and commands (`SERVER_OK`, `CLIENT_OK`,
  `URL_SAFE` flags), running now.
- **2D**: put the renderer behind the port this doc defines.
- **2E**: untangle the server (the 7-file cycle, `sv`/`svs`/host timing in owned
  objects, the `SV_*` setters), in parallel with 2D.
- **2F**: a mechanical PR after 2D and 2E: creates `src/render/`, renames files.
  2D and 2E rename and move nothing.
- **Phase 3**: client state objects and TypeScript, one subsystem at a time.
- **Phase 4**: the engine/game split; `games/quake/` exports one `GameModule`,
  and a stub game boots the engine headless in a test.

Where this design departs from the brief it answers:

- Model upload hangs off the `Renderer` (`renderer.models`), not the session: it
  is registered once at init and outlives maps.
- The session has no console-command method: renderer commands keep registering
  themselves (1.7).
- Particles go through a `ParticleSink` on the port, not the frame, because the
  client spawns them while parsing, before the frame is filled.
- The headless host passes no renderer. This was offered as an open question and
  is now decided (section 6, decision 4).

## 1. Measurement

### 1.1 `r_scene` reads by phase

Unit: lines containing `r_scene.` in `src/core/`, excluding `engine_defs.ts`
(where it is defined, 21 lines) and tests. Command:
`rg -c "r_scene\." src/core -g '!engine_defs.ts'`. Each line was classified by
its enclosing function and that function's callers.

Phases:

- **frame**: runs every rendered frame (or every client frame).
- **load**: map load, model load or shader warm-up.
- **command**: runs only when a console command or a server message that acts
  like one (`svc_fog`) is handled.
- **event**: runs at message or UI time, before the frame is filled: a sound
  starts, a player's colours change.
- **debug**: runs only when a debug cvar is set.

| file                 | frame  | load   | command | event | debug | test  | total   |
| -------------------- | ------ | ------ | ------- | ----- | ----- | ----- | ------- |
| `r_part.js`          | 25     | 0      | 5       | 0     | 0     | 0     | 30      |
| `gl_rmain.js`        | 20     | 4      | 0       | 0     | 0     | 2     | 26      |
| `gl_rsurf.js`        | 22     | 2      | 0       | 0     | 0     | 0     | 24      |
| `mod_alias.js`       | 0      | 6      | 0       | 0     | 0     | 0     | 6       |
| `gl_rdebug.js`       | 0      | 0      | 0       | 0     | 6     | 0     | 6       |
| `snd_dma.js`         | 3      | 0      | 0       | 2     | 0     | 0     | 5       |
| `gl_mesh.js`         | 5      | 0      | 0       | 0     | 0     | 0     | 5       |
| `mod_brush.js`       | 0      | 3      | 0       | 0     | 0     | 0     | 3       |
| `gl_rmisc.js`        | 0      | 0      | 1       | 2     | 0     | 0     | 3       |
| `gl_gamma.js`        | 3      | 0      | 0       | 0     | 0     | 0     | 3       |
| `gl_fog.js`          | 2      | 0      | 1       | 0     | 0     | 0     | 3       |
| `gl_softemu.js`      | 2      | 0      | 0       | 0     | 0     | 0     | 2       |
| `gl_rlight.js`       | 2      | 0      | 0       | 0     | 0     | 0     | 2       |
| `gl_model_upload.js` | 0      | 2      | 0       | 0     | 0     | 0     | 2       |
| **total**            | **84** | **17** | **7**   | **4** | **6** | **2** | **120** |

Notes on the classification:

- **22 of the 84 frame lines are particle spawners** in `r_part.js`
  (`R_ParticleExplosion`, `R_ParticleExplosion2`, `R_BlobExplosion`,
  `R_RunParticleEffect`, `R_LavaSplash`, `R_TeleportSplash`, `R_RocketTrail`,
  `R_EntityParticles`). The client calls them while parsing and relinking,
  before the frame is filled; they read `cl.time`. That leaves 62 lines read
  while drawing.
- **Mixed-phase functions** were counted under their most frequent phase:
  - `R_BuildLightMap` and `R_BuildLightMapRGBA` (4 lines): frame, and load
    through `GL_CreateSurfaceLightmap`.
  - `R_TextureAnimation`: frame, and load through `R_BuildWorldMeshes`.
  - `Fog_GetColor` and `Fog_GetDensity`: frame, and warm-up through
    `Fog_SetupFrame`.
  - `SND_Spatialize`: frame (`S_Update`), and event (`S_StartSound`,
    `S_StaticSound`).
  - `R_TranslatePlayerSkin`: event (svc updates, `CL_NewTranslation`), and a
    frame-time retranslate at `gl_mesh.js:1049`.
- **command**: `R_ReadPointFile_f` (`pointfile`), `R_TimeRefresh_f`
  (`timerefresh`), and `Fog_Update` (the `fog` command and `svc_fog`).
- **event**: `SND_PickChannel` (from `S_StartSound`), `S_LocalSound`, and
  `R_TranslatePlayerSkin`.
- **debug**: `R_ShowTris` and `R_ShowBoundingBoxes`. `R_RenderView` calls them
  every frame, but they return at once unless their cvar is set.
- **test**: `R_CountRenderedDlights`, used only by `gl_rmain_test.js`.
- **load**: `R_NewMap`, `R_BuildWorldMeshes`, `GL_BuildLightmaps`, and the
  `isDedicated()` checks in `mod_alias.js`, `mod_brush.js` and
  `gl_model_upload.js`.

Per field (unit: occurrences, command
`rg -o "r_scene\.\w+" src/core -g '!engine_defs.ts'`): `cl` 95, `isDedicated`
11, `dlights` 6, `entities` 4, `visedicts` 3, then 2 each for `v_gamma`,
`v_contrast`, `lightstyle`, `getNumVisEdicts` and `SV_FatPVS`, and 1 each for
`temp_entities`, `static_entities`, `setNumVisEdicts`, `isConnectedAndSignedOn`,
`getSv`, `getSvPlayer`, `getRealtime`, `chase_active`, `V_SetContentsColor` and
`V_CalcBlend`. `r_scene.cls` is never read.

The 95 `r_scene.cl` occurrences fall on 79 lines in 9 files: `r_part.js` 32,
`gl_rsurf.js` 22, `gl_rmain.js` 17, `snd_dma.js` 9, `gl_fog.js` 5, `gl_mesh.js`
5, `gl_rdebug.js` 2, `gl_rmisc.js` 2, `gl_softemu.js` 1. The Phase 2 plan's
figure of 86 reads across 11 files was not reproduced at this commit with any
unit tried.

### 1.2 The `cl` fields actually used

Unit: occurrences of `r_scene.cl.<field>`, and of `<alias>.<field>` where the
alias is a local copy of `r_scene.cl` (`const cl = r_scene.cl`, `cl_ref`),
comments stripped. Parameters that receive `cl` (`R_NewMap(cl)`,
`R_LightPoint(p, cl)`, `gl_refrag.js`'s `_cl`) are not counted here; 1.3 lists
those channels. Counted that wider way the totals grow: every
`<name>.worldmodel` in `src/core/` outside tests and `engine_defs.ts` gives 65
(`gl_rsurf.js` 23, `gl_rmisc.js` 16, `gl_rlight.js` 8, `r_part.js` 5,
`gl_rmain.js` 4, `gl_refrag.js` 3, `gl_softemu.js`, `snd_dma.js` and
`gl_warmup.js` 2 each); an independent review counted about 58 with its own
alias rule. The field list is the same either way. Ten fields:

| field            | uses | notes                                                                                                                                    |
| ---------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `time`           | 35   | particles, animation, lightstyles, fog fades, water warp                                                                                 |
| `worldmodel`     | 35   | subfields `entities`, `haslitwater`, `leafs`, `lightdata`, `litfile`, `name`, `nodes`, `numleafs`, `numtextures`, `surfaces`, `textures` |
| `viewent`        | 8    | the viewmodel entity                                                                                                                     |
| `maxclients`     | 6    | multiplayer `r_fullbright` lock, player skin slots                                                                                       |
| `model_precache` | 5    |                                                                                                                                          |
| `viewentity`     | 4    | player entity: skip its model, its sounds aren't spatialized                                                                             |
| `scores`         | 4    | `.colors`, for skin translation                                                                                                          |
| `stats`          | 2    | `STAT_HEALTH`, viewmodel visibility                                                                                                      |
| `items`          | 1    | `IT_INVISIBILITY` (524288), viewmodel visibility                                                                                         |
| `oldtime`        | 1    |                                                                                                                                          |

`cl` writes happen in `cl_main.js` (`CL_ClearState` 214–224, `CL_LerpPoint`
696–716, `CL_ReadFromServer` 1399–1400), `cl_parse.js` (`maxclients` 622,
`worldmodel` 746, `viewentity` 2057) and `cl_demo.js:144`.

### 1.3 Channels that bypass `r_scene`

These carry client state into the renderer without going through `r_scene`, so
removing `r_scene` alone would not cut the dependency:

- **`cl` passed as an argument:** `R_NewMap(cl)` (`gl_rmisc.js:380`, called from
  `cl_parse.js:748`), `R_WarmupStart(cl)` (`cl_parse.js:749`),
  `R_PushDlights(cl)` (`view.js:988`), `R_LightPoint(p, cl)`,
  `R_AnimateLight(cl, cl_lightstyle)`, `R_RenderDlights(cl, scene)`.
- **`R_Efrag_SetExternals({ cl })`** (`cl_host.js:330`): `gl_refrag.js` reads
  `cl.free_efrags` (6 times) and `cl.worldmodel` (3).
- **`R_SetParticleExternals`**: `{ sv_gravity }` from `cl_host.js:191`, and
  `{ scene }` from `gl_rmain.js:1915` and `tools/bench/render_bench.js:55`.

### 1.4 What flows back

The flow is not one-way. The renderer writes into client state, and game code
reads renderer outputs:

- **Visedicts append.** `R_RecursiveWorldNode` calls `R_StoreEfrags`, which
  appends static entities to the client's visedicts through `setNumVisEdicts`,
  as C's `R_StoreEfrags` does.
- **Contents colour.** `R_SetupFrame` (`gl_rmain.js:487`) finds the view leaf
  with `Mod_PointInLeaf`, then calls the client's `V_SetContentsColor` and
  `V_CalcBlend` through `r_scene`. Under XR the origin used is last frame's head
  position.
- **Entity fields.** The renderer writes per-entity state:
  - C-parity lerp fields: `previouspose`, `currentpose`, `lerpstart`,
    `lerptime`, `movelerpstart`, `lerpflags`, `_lerphdr`;
  - efrag fields: `topnode`, `efrag`;
  - about 20 underscore fields that hold three.js objects: `_aliasMesh`,
    `_aliasGeo`, `_spriteMesh`, `_playerMaterial`, `_viewmodelMaterials`,
    `_brushGroup`, `_aliasShadow*`, `_entalphaApplied`, `_skinRetranslated` and
    others.
- **Outputs the game reads:**
  - `r_origin`, `vpn`, `vright`, `vup` (`render.js`), passed to `S_Update` by
    `cl_host.js` `updateAudio`;
  - `r_framecount` (`glquake.js`), read by `gl_screen.js` for `scr_showfps`;
  - `v_blend` (`glquake.js`), written by `view.js`, read by the renderer;
  - `camera` and `scene` (`gl_rmain.js`), imported by `main.js` for `XR_Init`
    and the window debug handle.

### 1.5 Game files that import renderer modules

All outside `src/core/`. Of the modules listed, `gl_model.js` (the model loading
facade), `vid_dynres.js` and `gl_refrag.js` don't reach three at all.
`render.js` reaches it through `r_part.js`, and `gl_draw.js` through
`glquake.js` (texture filter state for `gl_texturemode`). The rest import three
directly.

| importer       | renderer imports                                                                                                                                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.js`      | `gl_rmain` {camera, scene}; `gl_draw` {Draw_CachePicFromPNG, Draw_GetOverlayCanvas}                                                                                                                                                                             |
| `chase.js`     | `render` {r_refdef, R_SetViewHooks}                                                                                                                                                                                                                             |
| `cl_host.js`   | `gl_draw` (many, Draw_SetExternals); `gl_rmisc` {D_FlushCaches, R_Init}; `gl_rmain` {R_CheckQuality}; `gl_refrag` {R_Efrag_SetExternals}; `r_part` {R_SetParticleExternals}; `render` {r_origin, vpn, vright, vup}; `vid_dynres` {DynRes_Held, VID_DynResFrame} |
| `cl_main.js`   | `render` {LERP_*, R_EntityParticles, r_lerpmodels, r_lerpmove, R_RemoveEfrags, R_RocketTrail}; `gl_warmup` {R_WarmupCancel, R_WarmupWhenReady}                                                                                                                  |
| `cl_parse.js`  | `gl_model` {Mod_ForName}; `gl_rmisc` {R_TranslatePlayerSkin, R_NewMap}; `gl_warmup` {R_WarmupStart}; `render` {LERP_*, R_AddEfrags, R_ParseParticleEffect, R_RemoveEfrags}; `gl_fog` {Fog_ParseServerMessage}; `gl_sky` {Sky_LoadSkyBox}                        |
| `cl_tent.js`   | `render` {R_BlobExplosion, R_LavaSplash, R_ParticleExplosion, R_ParticleExplosion2, R_RunParticleEffect, R_TeleportSplash}; `gl_model` {Mod_ForName}                                                                                                            |
| `gl_screen.js` | `gl_draw` (many); `render` {r_refdef}; `glquake` {r_framecount}; `gl_screenwarp` {R_WarpScreen, R_WaterWarp_Init}; `gl_gamma` {R_GammaCorrect}                                                                                                                  |
| `menu.js`      | `glquake` {gl_filter_max, GL_LINEAR}; `gl_draw`                                                                                                                                                                                                                 |
| `sbar.js`      | `gl_draw`                                                                                                                                                                                                                                                       |
| `view.js`      | `render` {r_refdef, R_SetViewHooks}; `gl_rmain` {R_RenderView}; `gl_rlight` {R_PushDlights}; `glquake` {v_blend}                                                                                                                                                |

`render.js`'s `R_ParseParticleEffect` allocates two `Float32Array`s per call, a
Golden Rule #4 violation that predates this design.

### 1.6 The hook setters

Who sets each, who calls it, what crosses. "Tests" lists test or bench files
that call the setter directly or read what it set through `r_scene`; those are
the seams a replacement must keep.

| setter                    | defined              | set by                                                                              | crosses                                                                                                                                                                                                                                                 | tests                                                                                                                                |
| ------------------------- | -------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `R_SetScene`              | `engine_defs.ts:312` | `client.js:297–311`; `host.js:1071`                                                 | cl, cls, dlights, entities, lightstyle, static/temp entities, visedicts, get/setNumVisEdicts, isDedicated, isConnectedAndSignedOn; getRealtime                                                                                                          | none                                                                                                                                 |
| `R_SetViewHooks`          | `engine_defs.ts:339` | `view.js:1046–1051`; `chase.js:21`                                                  | v_gamma, v_contrast, V_CalcBlend, V_SetContentsColor; chase_active                                                                                                                                                                                      | `gl_rmain_test.js:6`, `:25` (`r_scene.chase_active` binding)                                                                         |
| `R_SetDebugServerHooks`   | `engine_defs.ts:352` | `sv_main.js:339–343`                                                                | getSv, getSvPlayer, SV_FatPVS (typed with two arguments; the real `SV_FatPVS(org)` takes one)                                                                                                                                                           | `lq_style_cvars_test.js:349` (`r_scene.getSvPlayer()`)                                                                               |
| `Host_SetClientHooks`     | `host.js:111`        | `cl_host.js:166`; `gl_screen.js:1288`; `cl_main.js:1595–1600`                       | 18 hooks: clearMemory, initPreLocal, loadWad, initMenus, initParticles, initClient, beforeFrame, sendCmd, accumulateCmd, readFromServer, isXRActive, renderFrame, updateAudio, endLoadingPlaque, disconnect, nextDemo, onServerShutdown, shutdownClient | none                                                                                                                                 |
| `Host_Cmd_SetClientHooks` | `host_cmd.js:174`    | `cl_host.js:146–164`; `gl_screen.js:1287`; `cl_main.js:1588–1594`; `cl_demo.js:483` | cl_color, cl_name, CL_Disconnect, CL_EstablishConnection, CL_NextDemo, CL_StopPlayback, SCR_BeginLoadingPlaque, SCR_ModalMessage, five Autosave_* functions                                                                                             | none                                                                                                                                 |
| `Cmd_SetClientCallbacks`  | `cmd.js:111`         | `cl_host.js:284`                                                                    | getClientState → {cls, ca_connected} (allocates per call; only `Cmd_ForwardToServer` uses it), clc_stringcmd                                                                                                                                            | none                                                                                                                                 |
| `Cmd_SetDefaultCfg`       | `cmd.js:104`         | `host.js:1072`                                                                      | the `default_cfg` text                                                                                                                                                                                                                                  | none                                                                                                                                 |
| `S_SetCallbacks`          | `snd_dma.js:193`     | `cl_host.js:262`; `cd_audio.js:990` through `audio_port.setSoundCallbacks`          | getHostFrametime; onUnlockAudio, onBlockSound, onUnblockSound                                                                                                                                                                                           | `sound_ironwail_fixes_test.js`, `in_web_input_test.js`                                                                               |
| `R_Misc_SetCallbacks`     | `gl_rmisc.js:71`     | no caller                                                                           | nothing: dead                                                                                                                                                                                                                                           | none                                                                                                                                 |
| `Mod_SetRendererHooks`    | `model.js:58`        | `gl_model_upload.js:506–524` (`GL_ModelUpload_Init`)                                | 14 hooks: initCvars, unregisterTexture, createFallbackTexture, loadTexture, loadExternalTexture, loadExternalSkin, subdivideSurface, makeAliasModelDisplayLists, loadMD5MeshModel, initSky, checkAnisotropy, getNoVis, getFullbright, getNoLerpList     | `tools/bench/net_bench.js:348` resets with `null`                                                                                    |
| `SV_SetCallbacks`         | `sv_phys.js:235`     | `sv_main.js:2434–2445` (`SV_SpawnServer`)                                           | SV_Move, SV_TestEntityPosition, SV_LinkEdict, SV_PointContents, SV_StartSound, PR_ExecuteProgram, EDICT_TO_PROG, PROG_TO_EDICT, NEXT_EDICT, GetEdictFieldValue                                                                                          | 6: sv_client_cmd, sv_freezenonclients, cl_pred_nq, sv_phys, sv_ironwail_fixes, sv_altnoclip                                          |
| `SV_Move_SetCallbacks`    | `sv_move.js:67`      | `pr_cmds.js:2368–2372` (`PR_InitBuiltins`)                                          | PF_changeyaw, G_FLOAT, G_FLOAT_SET                                                                                                                                                                                                                      | none                                                                                                                                 |
| `SV_User_SetCallbacks`    | `sv_user.js:109`     | `sv_main.js:328–336`                                                                | V_CalcRoll, SV_DropClient, NET_GetMessage, Cbuf_InsertText, Cmd_ExecuteString, set_host_client, get_key_dest, host_client                                                                                                                               | 5: angle_precision, sv_client_cmd, cl_pred_nq, sv_altnoclip, protocol_icaro                                                          |
| `SV_SetState`             | `sv_phys.js:208`     | `sv_main.js:2433` (`SV_SpawnServer`)                                                | sv, svs, pr_global_struct                                                                                                                                                                                                                               | 7: sv_freezenonclients, angle_precision, sv_client_cmd, cl_pred_nq, sv_ironwail_fixes, protocol_icaro, sv_altnoclip                  |
| `NET_SetServerState`      | `net.js:294`         | `server.js:270`                                                                     | sv, svs (the G6 reads in `net_main` and `net_loop`)                                                                                                                                                                                                     | none                                                                                                                                 |
| `PR_SetHostError`         | `progs.js:294`       | `sv_main.js:307`                                                                    | Host_Error                                                                                                                                                                                                                                              | 8: sv_qc_robustness, pr_edict_lookup, pr_address, qc_ironwail_fixes, ed_parseglobals, protocol_icaro, qc_extension_builtins, pr_exec |

Two of these cross more than their names suggest:

- **The three `SV_*` setters carry engine-internal functions, not game code.**
  `SV_Move`, `SV_LinkEdict`, `PR_ExecuteProgram`, `NET_GetMessage` and the rest
  are server and progs machinery that every game shares. They exist to break the
  7-file server cycle, not to inject game behaviour. `V_CalcRoll` is already in
  `v_roll.js`, which `sv_main.js:260` imports directly. The one host-level
  signal is `get_key_dest`: `SV_RunClients` (`sv_user.js:726`) runs only if
  `svs.maxclients > 1 || key_dest === key_game`, so a local game pauses while a
  menu is up. See section 3.3 and decision 2.
- **`Host_SetClientHooks` has three setters across three files** that merge into
  one object. It is the host's whole view of the client.
- **`SV_SetState`, `NET_SetServerState` and `PR_SetHostError`** hand server
  state or the host's error function to engine code. Like the `SV_*` setters
  they are cycle breakers, and they belong with 2E's server state objects, not
  with `GameModule`.

Also measured, because the plan's G4 seam covers them (set from game code,
defined in core or game):

| setter                   | defined            | set by                                                                   | tests |
| ------------------------ | ------------------ | ------------------------------------------------------------------------ | ----- |
| `Key_SetExternals`       | `keys.js:410`      | `cl_host.js`, `gl_screen.js:622`, `menu.js:3568` and `:4448`             | 3     |
| `Draw_SetExternals`      | `gl_draw.js:335`   | `cl_host.js`, `sbar.js`                                                  | 6     |
| `Con_SetExternals`       | `console.js:96`    | `cl_host.js`, `gl_screen.js:629`                                         | 5     |
| `M_SetExternals`         | `menu.js:711`      | `cl_host.js` (about 34 members: cls, sv, svs, cl, vid, Draw__, NET__, …) | 11    |
| `SCR_SetExternals`       | `gl_screen.js:253` | `cl_host.js`; `server/headless_host.ts:381` (`{ V_RenderView: noop }`)   | 8     |
| `Sbar_SetExternals`      | `sbar.js:175`      | `cl_host.js` (cl, vid, Draw_*, hipnotic, rogue)                          | 6     |
| `R_Efrag_SetExternals`   | `gl_refrag.js:17`  | `cl_host.js:330`                                                         | 1     |
| `R_SetParticleExternals` | `r_part.js:256`    | `cl_host.js:191`, `gl_rmain.js:1915`, `render_bench.js:55`               | 5     |

### 1.7 Renderer and sound console commands

`fog` (`gl_fog.js`), `timerefresh` and `pointfile` (`gl_rmisc.js`), `sky`
(`gl_sky.js`), `gl_texturemode`, `scr_conheight`, `uiscale+` and `uiscale-`
(`gl_draw.js`), and `play`, `playvol`, `stopsound`, `soundlist` and `soundinfo`
(`snd_dma.js`). They register themselves with `Cmd_AddCommand`; the design keeps
that, so the console reaches them without a port method.

### 1.8 What the hosts do today

- **Browser** (`main.js:328`): `CL_Host_Register(platform)`, then `Host_Init`.
- **Headless** (`server/headless_host.ts:357`): also calls `CL_Host_Register`,
  with a `VID_Init({ headless: true })` stub and
  `SCR_SetExternals({ V_RenderView: noop })`. It runs the client with a stub
  renderer, not without one: it still loads client assets (`.lit`, external
  textures, skins) and builds draw data.
- **Dedicated server** (`server/game_server.ts`): no client. `isDedicated()` is
  true, so `mod_alias.js`, `mod_brush.js` and `gl_model_upload.js` skip client
  assets and draw data. `R_InitTextures` still runs.
- **`isDedicated()` is read live**: it is `cls.state === ca_dedicated`
  (`client.js:308`). `cls.state` becomes `ca_dedicated` only once, in
  `server/game_server.ts:394`, before any model loads, so in practice it is a
  startup constant. Its 11 uses do two different things:
  - **skip client assets** (5): external skins (`mod_alias.js:274`), MD5
    replacements (`mod_alias.js:575`), external textures (`mod_brush.js:377`),
    `.lit` files (`mod_brush.js:498`, `:539`);
  - **skip draw data no server reads** (6): skin flood-fill and texel copies
    (`mod_alias.js:251`, `:291`, `:295`), alias display lists
    (`mod_alias.js:490`, combined with `Mod_HasRendererHooks()`), texture
    resampling and RGBA conversion (`gl_model_upload.js:77`), warp subdivision
    (`GL_SubdivideSurface`, `gl_model_upload.js:222`).

## 2. Interfaces

These are written as TypeScript in `src/core/` (proposed file
`src/core/render_port.ts`, plus `src/core/game_module.ts`). Every block below
type-checked with `deno check` against the current `mod_types.ts`,
`engine_defs.ts` and `progs.js` while this doc was written. The types are
structural: core `.ts` files can't import `client.js` or `render.js` without
creating new upward edges, and the client's objects already have these shapes.

### 2.1 `RenderFrame`

```ts
import type { dlight_t, entity_t } from "./engine_defs.ts";

/** Structural view of `refdef_t` (render.js); `r_refdef` satisfies it. */
export interface RefDef {
  readonly vrect: { x: number; y: number; width: number; height: number };
  vrectScale: number;
  readonly vieworg: Float32Array; // [3]
  readonly viewangles: Float32Array; // [3]
  fov_x: number;
  fov_y: number;
}

/** Structural view of the client's `lightstyle_t` (client.js). */
export interface LightStyle {
  length: number;
  map: string;
}

/** Resolved fog for this frame (Ironwail gl_fog.c Fog_GetColor/GetDensity). */
export interface RenderFog {
  density: number; // 0 = off; the node stays, only the value changes (#346)
  readonly color: Float32Array; // [4] r, g, b, 1: Fog_GetColor's own array
  skyfog: number; // r_skyfog, or the worldspawn "skyfog" key
}

/**
 * One rendered frame. The client owns the object, allocates it once and
 * keeps it for the session (Golden Rule #4). Fields marked "accessor" are
 * getters over the client's canonical state, so they can never go stale;
 * the rest are written by V_RenderView. Arrays are the client's own
 * preallocated arrays, passed by reference: the frame is a view, not a copy.
 */
export interface RenderFrame {
  // Clock (accessors).
  readonly time: number; // cl.time
  readonly oldtime: number; // cl.oldtime
  readonly realtime: number; // host.js realtime (water warp)
  readonly frametime: number; // host_frametime (sound mixing, dlight decay)

  // View.
  readonly refdef: RefDef; // r_refdef itself
  readonly viewentity: number; // accessor: cl.viewentity
  readonly maxclients: number; // accessor: cl.maxclients (cheat locks, skins)
  readonly forceunderwater: boolean; // accessor: cl.forceunderwater (warp)
  readonly viewent: entity_t; // accessor: cl.viewent (replaced by CL_ClearState)
  // Accessor: cls.state === ca_connected && cls.signon === SIGNONS. Read by
  // R_SoftEmuLookupTable in endFrame, which also runs when V_RenderView doesn't.
  readonly signon: boolean;
  readonly sv_gravity: number; // accessor: sv_gravity.value (particle fall)
  // Written by V_RenderView before renderView():
  drawviewmodel: boolean; // !chase_active && !IT_INVISIBILITY && health > 0
  readonly v_blend: Float32Array; // [4] RGBA from V_CalcBlend
  v_gamma: number; // gamma cvar (view.js)
  v_contrast: number; // contrast cvar (view.js)

  // Scene: references to client arrays.
  readonly visedicts: (entity_t | null)[]; // capacity MAX_VISEDICTS
  numvisedicts: number; // get/set accessor over client.js cl_numvisedicts
  readonly dlights: readonly dlight_t[]; // MAX_DLIGHTS
  readonly lightstyles: readonly LightStyle[]; // MAX_LIGHTSTYLES
  readonly fog: RenderFog;
}
```

How it is bound and filled:

- **One object, bound once.** The client allocates it at `CL_Init` and hands it
  to the renderer and sound code at registration. Particle spawners, sound
  starts and skin translation read it outside `renderView` too (the 22 spawner
  lines and the 4 event lines in 1.1), so the renderer keeps the reference
  rather than receiving the frame only as an argument. `renderView(frame)` still
  takes it, so a test can pass its own. Binding by reference means the frame
  can't cross to a worker; that is accepted for Phase 2 (decision 1).
- **Client state is read through accessors, not copied.** The client's frame is
  a plain object with getters over the canonical state:

  ```js
  // games/quake/cl_frame.js (sketch; allocated once, no per-frame work)
  export const cl_frame = {
    get time() {
      return cl.time;
    },
    get viewent() {
      return cl.viewent;
    },
    get numvisedicts() {
      return cl_numvisedicts;
    },
    set numvisedicts(n) {
      set_cl_numvisedicts(n);
    },
    // oldtime, viewentity and maxclients read cl the same way; realtime and
    // frametime return host.js's live bindings; signon reads cls and
    // sv_gravity the cvar.
    refdef: r_refdef,
    visedicts: cl_visedicts,
    dlights: cl_dlights,
    lightstyles: cl_lightstyle,
    fog: cl_fog, // 2.6
    drawviewmodel: false, // written by V_RenderView, as are the rest
    v_blend,
    v_gamma: 1,
    v_contrast: 1,
  };
  ```

  Getters run lazily, so import cycles can't hit a TDZ error at module load. The
  arrays, `refdef` and `fog` are plain fields now (the import cycle is gone). A
  getter that returns a double allocates a heap number on every read, so the
  clock getters (`time`, `oldtime`, `realtime`, `frametime`, `sv_gravity`) are
  read once per frame or per call, never per surface or per light (`gl_surf_anim.ts`
  `R_ReadFrameClock`).
- **Why accessors.** Copying would need a write next to every writer, and some
  writers replace the object, not its fields:
  - `CL_ClearState` assigns `cl.viewent = new entity_t()` (`cl_main.js:228`) on
    every connect and map change, so a frame bound once to the old entity would
    draw a stale gun. The getter always returns the current one.
  - `cl.time` has 8 writes: `CL_ClearState` (`cl_main.js:214–215`),
    `CL_LerpPoint` (`:696`, `:710`, `:716`), `CL_ReadFromServer` (`:1399–1400`)
    and demo rewind (`cl_demo.js:144`). Through the getter every reader sees the
    value it sees today at the same moment, with no copy step to miss.
    Particles, sounds and `svc_fog` read in the middle of parsing, so a copy
    taken once per frame would change their timing.
- **The view is written in `V_RenderView`** before `renderView`. `refdef` is
  `r_refdef` itself; `drawviewmodel` folds `chase_active`, `IT_INVISIBILITY` and
  `STAT_HEALTH` into one bit, which removes the renderer's need for `cl.items`,
  `cl.stats` and the `chase_active` hook. `v_gamma` and `v_contrast` are copied
  here too. The accessor `signon` replaces `isConnectedAndSignedOn`, and
  `realtime` replaces `getRealtime`.
- **The scene is references.** `visedicts`, `dlights` and `lightstyles` are the
  client's arrays (`cl_visedicts`, `cl_dlights`, `cl_lightstyle`). Nothing is
  copied per frame.
- **One visedict count.** `cl_numvisedicts` in `client.js` stays the only count;
  the frame has no storage of its own. The client keeps writing it through
  `set_cl_numvisedicts` (the writers are in 3.2), and the renderer's
  `R_StoreEfrags` appends static entities through the frame's setter, as C does.
  This replaces `getNumVisEdicts`/`setNumVisEdicts`. A reader that loops over
  the list caches the count in a local first, as `R_DrawEntitiesOnList` does
  with `getNumVisEdicts()` today.
- **`fog` is resolved.** The client-side half of the fog code (2.6) writes
  density, colour and sky fog into `frame.fog` each frame. The renderer reads
  only `frame.fog`.

What the frame deliberately leaves out:

- **The world model and precache list** are map-lifetime, so they go through
  `RenderSession.newMap` (2.2), not the frame.
- **Particles** are spawned by the client while it parses and relinks, before
  the frame is filled, so they go through `renderer.particles` (2.3). The
  spawners read the clock from the bound frame.
- **Entity state** stays on the entities. The renderer reads `entity_t` fields
  and keeps writing its lerp and efrag fields (1.4); those are C-parity and keep
  their names. Its three.js objects on underscore fields are private to the
  renderer and stay as they are in Phase 2; Phase 3 moves them to one opaque
  `rdata` slot (decision 5).

### 2.2 `RenderSession`

```ts
import type {
  aliashdr_t,
  model_t,
  msurface_t,
  texture_t,
} from "./model/mod_types.ts";

/** What a map hands the renderer at signon (R_NewMap, R_WarmupStart). */
export interface RenderWorld {
  readonly worldmodel: model_t | null; // accessor: cl.worldmodel
  readonly model_precache: readonly (model_t | null)[]; // accessor
  readonly entities: readonly entity_t[]; // cl_entities (grows in place)
  readonly static_entities: readonly entity_t[]; // cl_static_entities
  readonly temp_entities: readonly entity_t[]; // cl_temp_entities
}

/** Structural view of a local server edict, for r_showbboxes. */
export interface DebugEdict {
  readonly free: boolean;
  readonly num_leafs: number;
  readonly leafnums: Int32Array;
  readonly v: {
    readonly origin: Float32Array;
    readonly mins: Float32Array;
    readonly maxs: Float32Array;
    readonly view_ofs: Float32Array;
    readonly health: number;
    readonly modelindex: number;
  };
}

/**
 * The local server as the debug views see it (replaces getSv, getSvPlayer
 * and SV_FatPVS on r_scene). Null on a client with no local server.
 */
export interface DebugServerView {
  active(): boolean; // sv.active
  numEdicts(): number; // sv.num_edicts
  edict(n: number): DebugEdict; // sv.edicts[n]
  player(): DebugEdict | null; // sv_player
  model(index: number): model_t | null; // sv.models[index]
  /** sv_main.js SV_FatPVS(org): bytes valid until the next call. */
  fatPVS(org: Float32Array): Uint8Array;
}

/**
 * Brand for GPU objects core stores. Core looks inside only in Mod_ClearAll
 * (dispose, _fullbright). GpuTextureSlots and EntitySlots are empty slots the
 * renderer fills by `declare module` (src/render/glquake.ts), so it reads its
 * own fields on GpuTexture and entity_t without casts.
 */
declare const gpuTexture: unique symbol;
export type GpuTexture = {
  readonly [gpuTexture]: true;
  dispose(): void;
  _fullbright?: GpuTexture | null;
} & GpuTextureSlots;

/**
 * Model GPU upload (replaces Mod_SetRendererHooks's 14 hooks). Model loading
 * is core; with no uploader, models load CPU-only.
 */
export interface ModelUploader {
  initCvars(): void;
  loadTexture(
    name: string,
    width: number,
    height: number,
    data: Uint8Array,
    mipmap: boolean,
    alpha: boolean,
    splitFullbright: boolean,
    keepBase: boolean,
    fence: boolean,
  ): GpuTexture | null;
  unregisterTexture(texture: GpuTexture): void;
  createFallbackTexture(tx: texture_t): void;
  loadExternalTexture(
    texture: GpuTexture,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void;
  loadExternalSkin(texture: GpuTexture, name: string): void;
  subdivideSurface(s: msurface_t): void;
  makeAliasModelDisplayLists(mod: model_t, hdr: aliashdr_t): void;
  loadMD5MeshModel(
    mod: model_t,
    meshText: string,
    animText: string | null,
  ): aliashdr_t | null;
  initSky(tx: texture_t): void;
  checkAnisotropy(maxAnisotropy: number): void;
  // renderer cvars the loader reads
  novis(): number; // r_novis
  fullbright(): boolean; // vid.fullbright
  nolerpList(): string; // r_nolerp_list
}

/** Map-lifetime and on-demand calls. */
export interface RenderSession {
  /** CL_ParseServerInfo, after the models are precached (R_NewMap). */
  newMap(world: RenderWorld): void;
  /** Leaving a map or Host_ClearMemory (D_FlushCaches). */
  clearMemory(): void;
  /**
   * Compile the first frame's pipelines (R_WarmupStart). `frame` holds the
   * state the first real frame will have, fog included (#346).
   */
  warmup(frame: RenderFrame): void;
  whenWarm(callback: () => void): void; // R_WarmupWhenReady
  cancelWarmup(): void; // R_WarmupCancel
  /** svc_updatecolors and friends (R_TranslatePlayerSkin). */
  translatePlayerSkin(playernum: number, colors: number): void;
  loadSkyBox(name: string): void; // Sky_LoadSkyBox ("sky" command, worldspawn)
  /** The local server for r_showbboxes, or null. */
  setDebugServer(view: DebugServerView | null): void;
}
```

Notes:

- **`newMap(world)`** replaces `R_NewMap(cl)` and the renderer's reads of
  `cl.worldmodel` and `cl.model_precache`. The world object is the client's,
  allocated once and bound at registration with the frame, as `r_scene.cl` is
  bound today; `newMap(world)` takes the same object and marks the map change
  (cache resets, mesh builds). `entities` grows in place (`CL_EnsureEntities`),
  so the reference stays valid. Like the frame, its `worldmodel` and
  `model_precache` are getters over `cl`
  (`get worldmodel() { return cl.worldmodel; }`). Together, binding at
  registration and the getters keep code that assigns `cl.worldmodel` without
  calling `R_NewMap` working: the three benches in 3.2's test seams do exactly
  that, and their checksums must not change. If 2D binds the world only in
  `newMap`, or copies its fields, those benches must call `session.newMap` after
  assigning.
- **The model uploader stays a hook object**, typed. Model loading (`model.js`,
  `mod_alias.js`, `mod_brush.js`) is core and runs on the server too; it calls
  the uploader when one is registered and loads CPU-only otherwise, as
  `Mod_SetRendererHooks(null)` does today. Core never sees a three.js texture,
  only the branded `GpuTexture`. It hangs off the `Renderer` as `models` (2.3)
  and is registered once by `Renderer.init`, so `Mod_SetRendererHooks` goes away
  as a public setter but keeps its test seam (`net_bench.js:348`) as
  `Mod_RegisterUploader(null)`.
- **`isDedicated` splits in two.** Its 11 uses (1.8) ask two different
  questions, and with the headless host passing `null` (decision 4) both answers
  follow from whether the host draws:
  - the 6 draw-data uses (skin flood-fill and texel copies, alias display lists,
    texture resampling, warp subdivision) ask **`Mod_HasUploader()`**: true once
    `Renderer.init` has registered the uploader. It is today's
    `Mod_HasRendererHooks()` renamed with `Mod_RegisterUploader`;
    `mod_alias.js:490` already checks it. The registration at import
    (`gl_model_upload.js:527`) goes, so only a host with a renderer has one;
  - the 5 client-asset uses (external skins and textures, MD5 replacements,
    `.lit`) ask **`Mod_LoadClientAssets()`**, a flag in `model.js` set with
    `Mod_SetLoadClientAssets(boolean)`. It defaults to true, which is today's
    answer whenever `cls.state` isn't `ca_dedicated`, so tests that load `.lit`
    or MD5 files without a host keep working.

  | host      | `Mod_HasUploader()` | `Mod_LoadClientAssets()` | today                                 |
  | --------- | ------------------- | ------------------------ | ------------------------------------- |
  | browser   | true                | true (default)           | same                                  |
  | dedicated | false               | false                    | same                                  |
  | headless  | false               | false                    | true, true (against the stub)         |
  | tests     | only if registered  | true (default)           | same, but the uploader came at import |

  The client assets are separate from the uploader only for the tests: in every
  host the two agree. Headless sets both false because with no renderer nothing
  reads what they load: `.lit` colour, replacement skins and textures and MD5
  meshes feed only drawing (`R_LightPoint` is called only from `gl_rmain.js` and
  `gl_rlight.js`), and collision uses the BSP hulls. That is a behaviour change
  (4.5): faster map loads, nothing agents observe. `isDedicated()` itself is
  read live, but its value is fixed before any model loads (1.8), and both
  replacements are set before `Host_Init` loads one.
- **Warm-up takes the frame** (#346): see 4.3.
- **`translatePlayerSkin`** reads `cl.scores[n].colors` today. It takes the
  colours as an argument instead, so the renderer needs no scoreboard. The
  renderer keeps the last colours per player slot (a preallocated
  `Uint8Array(MAX_SCOREBOARD)`), which the frame-time retranslate at
  `gl_mesh.js:1049` uses when a model's header changes.
- **`setDebugServer`** is where `R_SetDebugServerHooks` ends up. The composition
  root registers a `DebugServerView` when a local server starts, and null when
  it stops. `fatPVS` fixes the two-argument type. The cut is staged so 2D never
  edits `sv_main.js` (3.2): 2D keeps `R_SetDebugServerHooks` in `engine_defs.ts`
  as the entry point and adapts what it stores into the `DebugServerView` the
  renderer reads.
- **Console commands** (`fog`, `pointfile`, `timerefresh`, `sky`) keep
  registering themselves; they need no session method. `pointfile` and
  `timerefresh` read the frame's clock and the session's world.

### 2.3 The `Renderer` port

```ts
/** Effects the client spawns while parsing and relinking (r_part.c). */
export interface ParticleSink {
  runParticleEffect(
    org: Float32Array,
    dir: Float32Array,
    color: number,
    count: number,
  ): void;
  rocketTrail(start: Float32Array, end: Float32Array, type: number): void;
  entityParticles(ent: entity_t): void;
  particleExplosion(org: Float32Array): void;
  particleExplosion2(
    org: Float32Array,
    colorStart: number,
    colorLength: number,
  ): void;
  blobExplosion(org: Float32Array): void;
  lavaSplash(org: Float32Array): void;
  teleportSplash(org: Float32Array): void;
  clear(): void; // R_ClearParticles
}

/** What the renderer computed this frame that the client reads back. */
export interface RenderFeedback {
  readonly r_origin: Float32Array; // [3] view origin used (XR: the head)
  readonly vpn: Float32Array; // [3]
  readonly vright: Float32Array; // [3]
  readonly vup: Float32Array; // [3]
  r_framecount: number; // 3D frames drawn (scr_showfps)
  gpu_status: number; // r_gputime: 0 off, 1 timing, 2 no GPU timer on the device
  gpu_samples: number; // frames with a GPU time (only grows)
  gpu_total_ms: number; // their sum, in ms (the overlay averages differences)
}

/** The port the host and client call. core/ defines it; render/ implements it. */
export interface Renderer {
  /** CL_Host_Register: binds the client's frame and world once (2.1, 2.2). */
  bind(frame: RenderFrame, world: RenderWorld): void;
  /** Host_Init, client only (R_Init, GL_ModelUpload_Init). */
  init(): Promise<void> | void;
  readonly models: ModelUploader;
  readonly session: RenderSession;
  readonly particles: ParticleSink;
  readonly feedback: RenderFeedback;
  /**
   * Once per frame, after V_CalcRefdef. Returns 0 if this frame won't draw
   * (r_norefresh, or no world yet: R_RenderView's early returns). Otherwise
   * sets r_origin (r_refdef.vieworg, or last frame's XR head) and the view
   * leaf, and returns the leaf's contents (CONTENTS_*, always negative).
   */
  beginView(vieworg: Float32Array): number;
  /** SCR_UpdateScreen: R_CheckQuality and VID_DynResFrame. */
  beginFrame(maxfps: number, timedemo: boolean, now: number): void;
  /** V_RenderView: R_PushDlights then R_RenderView. */
  renderView(frame: RenderFrame): void;
  /** SCR_UpdateScreen tail: R_WarpScreen then R_GammaCorrect. */
  endFrame(frame: RenderFrame): void;
  /** gl_texturemode changed the filter state (GL_UpdateTextureFiltering). */
  textureModeChanged(): void;
  shutdown(): void;
}
```

2D added `bind`, which the client calls at registration, and `timedemo` on
`beginFrame`, because `DynRes_Held` reads `cls.timedemo`.

The frame, in order (today's calls in brackets):

1. Host frame: `CL_ReadFromServer` advances `cl.time` (the frame's clock reads
   it through its getter), then parses. Parsing calls `renderer.particles.*`,
   sound starts and `renderer.session.translatePlayerSkin`.
2. `SCR_UpdateScreen` calls `renderer.beginFrame(maxfps, timedemo, now)`
   [`R_CheckQuality`, `VID_DynResFrame`].
3. `V_RenderView` runs `V_CalcRefdef`, then
   `const contents = renderer.beginView(r_refdef.vieworg)`. If `contents` is
   non-zero it calls `V_SetContentsColor(contents)` and `V_CalcBlend()` itself
   and fills `frame.v_blend`. Either way it fills the rest of the view and calls
   `renderer.renderView(frame)` [`R_PushDlights`, `R_RenderView`], which still
   runs `R_PushDlights` and then returns early on the frames `beginView`
   refused, as today. The renderer no longer calls back into `view.js`.
   - **The gating is kept.** `R_RenderView` returns before `R_SetupFrame` when
     `r_norefresh` is set or no world is loaded (`gl_rmain.js:1704–1712`), so
     the contents colour and the blend are not updated on those frames.
     `beginView` makes the same two checks and returns 0, and the client skips
     the blend. Past those checks a world is loaded, so `Mod_PointInLeaf` always
     finds a leaf and the contents are negative: today's
     `r_viewleaf ? r_viewleaf.contents : 0` fallback can't be reached there, and
     0 is free to mean "won't draw".
   - **The XR block stays in the renderer.** `R_SetupFrame`'s web-only deviation
     (`gl_rmain.js:497–518`: `_xr_lastvieworg`, the jump test,
     `XR_ResetHeadOrigin`, `XR_GetHeadOrigin`) moves into `beginView` unchanged,
     owned by 2D. It runs once per frame, as now; `R_SetupFrame` then reuses the
     `r_origin` and `r_viewleaf` `beginView` set, and still computes
     `vpn`/`vright`/`vup`.
   - **`timerefresh` bypasses `V_RenderView`.** It calls `R_RenderView` 128
     times with only the yaw changing (`gl_rmisc.js:150`). It is inside the
     renderer and reuses the last `beginView`'s origin and leaf, which an angle
     change doesn't move. It no longer calls `V_SetContentsColor` and
     `V_CalcBlend` each pass; their inputs don't change during the loop, so the
     blend is the same (4.5).
   - _Estimated_: the view-leaf lookup and the two blend calls now run before
     `R_AnimateLight` and the `r_framecount` increment rather than after. None
     of the four reads what the others write, so no output should change, but 2D
     must confirm it with the render bench.
4. `SCR_UpdateScreen` draws the 2D layers and calls `renderer.endFrame(frame)`
   [`R_WarpScreen`, `R_GammaCorrect`].
5. `updateAudio` reads `renderer.feedback` for the listener (2.4).

Rules:

- **Per-frame methods take no allocations.** `beginView` returns a number and
  writes only renderer state; `feedback` is preallocated; every other method
  returns `void`.
- **The `r_fullbright` multiplayer lock** (`R_SetupFrame`) reads
  `frame.maxclients`, as it reads `cl.maxclients` today.
- **No three.js type appears in the port.** `camera` and `scene` stay inside the
  implementation; `main.js` gets them for XR from the implementation's own
  module (`createThreeRenderer` returns them alongside the port), not from the
  port.

### 2.4 Sound

```ts
/** Filled by the client before S_Update (cl_host.js updateAudio). */
export interface SoundListener {
  readonly origin: Float32Array; // [3]
  readonly forward: Float32Array; // [3]
  readonly right: Float32Array; // [3]
  readonly up: Float32Array; // [3]
  readonly viewentity: number; // cl.viewentity: its sounds aren't spatialized
  readonly worldmodel: model_t | null; // ambient sounds from the view's leaf
  readonly frametime: number; // host_frametime (ambient fade)
  readonly forceunderwater: boolean; // cl.forceunderwater (//v_water)
}
```

What `snd_dma.js` reads today: `cl.viewentity` and `cl.worldmodel` through
`r_scene` (9 occurrences, 5 lines), the listener vectors as `S_Update`
arguments, and `host_frametime` through `S_SetCallbacks`. The listener replaces
all three:

- the client owns one `SoundListener`, binds it to sound once, and fills it
  before `S_Update`;
- with a renderer, the vectors are copied from `renderer.feedback`; with none
  (headless), they are left as allocated: zeros. That is what headless passes
  today: `r_origin`, `vpn`, `vright` and `vup` are written only in
  `R_SetupFrame` (`gl_rmain.js:518`, `:521`), which the headless stub never
  runs, so `updateAudio` (`cl_host.js:363`) hands `S_Update` zeros;
- `S_SetCallbacks` keeps its audio-unlock members (`onUnlockAudio`,
  `onBlockSound`, `onUnblockSound`), which belong to the platform audio port
  (`src/platform/audio_port.ts`), and loses `getHostFrametime`.

Sound starts from the parser (`S_StartSound`) use `viewentity` from the bound
listener, so the listener must hold the current `cl.viewentity` from signon, not
just at `S_Update`. The client's listener (`cl_listener`, `cl_frame.js`) does:
`viewentity`, `worldmodel` and `frametime` are getters over `cl.viewentity`,
`cl.worldmodel` and `host_frametime`, so nothing has to write them. `worldmodel`
is null unless connected, as C's `S_UpdateAmbientSounds` does nothing then.

### 2.5 Composition roots

`src/app/` holds composition helpers today: `host_guard.js` (the frame-loop
guard `main.js` runs `Host_Frame` through) and `net_browser.js`
(`NET_RegisterBrowserTransports`, which registers the browser network drivers
and which dedicated and headless hosts don't import). The renderer follows the
same pattern: a new `src/app/render_browser.js` builds the three.js renderer and
is imported only by `main.js`. Today's three hosts become:

```js
// src/app/render_browser.js (new): the only importer of the implementation
import { createThreeRenderer } from "../render/three_renderer.js";
export function R_CreateBrowserRenderer(vid) {
  return createThreeRenderer(vid); // { renderer, camera, scene }
}

// main.js (browser)
const { renderer, camera, scene } = R_CreateBrowserRenderer(vid);
CL_Host_Register(platform, { renderer }); // Renderer.init registers the uploader
await Host_Init(params);
XR_Init(camera, scene);

// server/game_server.ts (dedicated): where it sets cls.state = ca_dedicated
Mod_SetLoadClientAssets(false); // no CL_Host_Register, no renderer
Host_Init(params);

// server/headless_host.ts
Mod_SetLoadClientAssets(false);
CL_Host_Register(platform, { renderer: null });
```

- **Only `src/app/render_browser.js` imports the three.js implementation**, and
  only `main.js` imports it. `core/` defines the port and never imports three;
  the implementation lives in `src/render/` (moved there by 2F); `games/`
  reaches the renderer only through the port it is handed.
- **The headless host passes `null`**, which replaces its
  `VID_Init({ headless: true })` stub and
  `SCR_SetExternals({ V_RenderView: noop })` (`headless_host.ts:381`).
  - **With no renderer, `SCR_UpdateScreen` skips `V_RenderView` entirely**,
    exactly as the noop does today. This is required, not a detail: it is what
    keeps view computation off the headless host. `V_CalcRefdef` writes
    `r_refdef.vieworg`/`viewangles`, `cl.viewent` (origin, angles, model, frame,
    colormap), the player entity's angles, `_oldz` and `steptime`, and through
    `V_DriftPitch` (`view.js:335`) it writes `cl.driftmove`, `cl.pitchvel` and
    `cl.viewangles[PITCH]`, which feeds the agents' movement commands. Running
    it headless would change what agents send.
  - **Sound is unchanged**: the listener vectors stay zero, as above (2.4).
  - **What does change**: code that today runs against the stub (`R_Init`,
    `R_NewMap`, the warm-up, and the draw-data and client-asset model work in
    2.2) no longer runs. Agents observe game state, not pixels, except the
    browser-only `screen` tier, so nothing they see should change, but 2D must
    check `agent_mcp` and the headless tests. Decision 4 chose this over keeping
    a stub renderer.
- **`Mod_SetLoadClientAssets(false)`** is called by the dedicated and headless
  hosts; draw-data work keys on `Mod_HasUploader()` (2.2).

### 2.6 Fog state

`gl_fog.js` holds both the fog state machine and the three.js calls that apply
it. Only `Fog_SetupFrame(scene)` (`gl_fog.js:381–408`) uses three; it is called
from `gl_rmain.js:1677` and `gl_warmup.js:164`. The rest (`Fog_Update`,
`Fog_ParseServerMessage`, `Fog_FogCommand_f`, `Fog_ParseWorldspawn`,
`Sky_ParseSkyfog`, `Fog_GetColor`, `Fog_GetDensity`, `Fog_NewMap`, `Fog_Init`)
is client state that reads `cl.time` and the net message.

`Fog_SetupFrame` does four things, which split between the two sides:

| Step                                                                                                   | Side     | Fills / does                                                                   |
| ------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------ |
| 1. `r_skyfog` change detection (`_seenSkyFog`; sets `skyfog` as `R_SetSkyfog_f` does)                  | client   | `frame.fog.skyfog`, together with `Sky_ParseSkyfog` (the worldspawn key)       |
| 2. `Fog_GetDensity()` and `Fog_GetColor()`, both fading against `cl.time`                              | client   | `frame.fog.density`; `frame.fog.color` is `Fog_GetColor`'s own 4-element array |
| 3. `GL_SetSkyFog(c0, c1, c2, density > 0 ? clamp(skyfog, 0, 1) : 0)` (three, `gl_materials.ts`)        | renderer | reads `frame.fog`                                                              |
| 4. create or update the scene's `FogExp2` (`_threeFog`) with `density / 64 / scene.scale.x` and colour | renderer | reads `frame.fog`; changes values, never the node (#346)                       |

- `Fog_GetColor` returns the same `_fogColor` array every call, 4 elements with
  `c[3] = 1`, so `frame.fog.color` can be that array itself: no copy, stable
  identity. Hence `[4]` in `RenderFog`.
- Steps 1 and 2 run in `V_RenderView` before `renderView`, and before
  `session.warmup(frame)` on the signon path (`cl_parse.js:748–749`), so the
  warm-up sees the first frame's fog (4.3).

Decided (decision 3): steps 3 and 4 move into the renderer (`gl_rmain.js`, used
by the warm-up too), and the fog state stays in `gl_fog.js`, which becomes
three-free client-side fog state that fills `frame.fog`. No file is renamed in
Phase 2; moving the fog state into `view.js` is a Phase 3 job.

### 2.7 `GameModule`

Phase 4 built this section's design, and changed it:
`docs/archive/architecture-phases-2026-12.md` "Phase 4, decided 2026-12-01" says
why. A game hands the engine two objects, and the engine hands the host a third:

- the `GameModule`, the server and host half, which every entry point loads, the
  dedicated server included;
- the `ClientGame`, the client half (the `GameClient` factory and the temp
  entities), which only the browser and headless entry points load;
- the `ClientHost`, the engine client as the host sees it, made by
  `CL_Host_Register`. It is engine code, not game code, and no `ClientHost`
  means a dedicated server.

`src/core/game_module.ts` holds the game types (`GameModule`, `ProgsProfile`,
`RoomRules`, `ClientGame`, `ClientServices`, `GameClient`, `TempEntities`) and
`GameContent`, what the engine must know of the content before a pak is mounted.
`src/core/game_client.ts` declares no game type: it holds `game_client_state`,
where `CL_Host_Register` installs the game's client half.
`src/core/client_host.ts` holds the `ClientHost` port and `client_host_state`.
All three import only types, so any module can import them without joining a
cycle.

```ts
/** The game's part of the QuakeC VM profile (pr_profile, progs.js; G3). */
export interface ProgsProfile {
  readonly headerCrc: number; // progdefs.h PROGHEADER_CRC
  initBuiltins(): void; // pr_cmds.c: the builtin table (PR_Init)
  initProgsBuiltins(): void; // per-progs setup after PR_LoadProgs
  readonly checkextensionCvar: cvar_t | null; // pr_checkextension
}

/** Lobby room options (room_rules.js); only the ones given are applied. */
export interface RoomOptions {
  coop?: number;
  teamplay?: number;
  skill?: number;
  fraglimit?: number;
  timelimit?: number;
}

export interface RoomRules {
  applyGameOptions(options: RoomOptions): void; // Room_ApplyGameOptions
  exitRuleValues(options: RoomOptions): { noexit: number; samelevel: number };
  applyExitRules(options: RoomOptions): void; // Room_ApplyExitRules
}

/** Everything a game supplies to the engine's server and host. */
export interface GameModule {
  readonly name: string; // "quake"
  readonly protocolId: string; // the game profile id in PROTOCOL_ICARO's hello
  readonly progs: ProgsProfile;
  readonly assets: GameAssets; // the player model, landing and splash sounds
  readonly defaultCfg: string | null; // default.cfg when the pak has none
  readonly roomRules: RoomRules | null;
  initCommands(): void; // the game's commands (Quake's give)
}

/** A 2D picture the draw functions take (gl_draw.js qpic_t). */
export type ClientPic = object | null;

/** What the engine gives a game's client half. */
export interface ClientServices {
  readonly renderer: Renderer | null;
  // gl_draw.js
  readonly Draw_CachePic: (path: string) => ClientPic;
  readonly Draw_PicFromWad: (name: string) => ClientPic;
  readonly Draw_Pic: (x: number, y: number, pic: ClientPic) => void;
  readonly Draw_TransPic: (x: number, y: number, pic: ClientPic) => void;
  readonly Draw_TransPicTranslate: (
    x: number,
    y: number,
    pic: ClientPic,
    translation: Uint8Array,
  ) => void;
  readonly Draw_SubPic: (
    x: number,
    y: number,
    pic: ClientPic,
    srcY: number,
    srcH: number,
  ) => void;
  readonly Draw_Character: (x: number, y: number, num: number) => void;
  readonly Draw_String: (x: number, y: number, str: string) => void;
  readonly Draw_Fill: (
    x: number,
    y: number,
    w: number,
    h: number,
    c: number,
  ) => void;
  readonly Draw_FadeScreen: () => void;
  readonly Draw_ConsoleBackground: (lines: number) => void;
  readonly S_LocalSound: (name: string) => void;
  readonly IN_RequestPointerLock: () => void; // web-only (in_web.js)
  // Web-only: the lobby and browser-hosted rooms (net_main.js), null for a
  // host with no lobby
  readonly NET_MultiplayerAvailable: typeof NET_MultiplayerAvailable | null;
  readonly NET_LobbyServer: typeof NET_LobbyServer | null;
  readonly NET_QueryRooms: typeof NET_QueryRooms | null;
  readonly NET_CreateRoom: typeof NET_CreateRoom | null;
  readonly NET_LobbyJoinURL: typeof NET_LobbyJoinURL | null;
  readonly NET_RoomURL: typeof NET_RoomURL | null;
  readonly NET_CanHostInBrowser: typeof NET_CanHostInBrowser | null;
  readonly NET_DefaultHostInBrowser: typeof NET_DefaultHostInBrowser | null;
  readonly NET_HostRoom: typeof NET_HostRoom | null;
}

/** client.h cshift_t: the colour shift a GameClient fills. */
export interface ClientCshift {
  destcolor: number[] | Int32Array;
  percent: number;
}

/** Client-side game code: menus, HUD and intermission (G4). */
export interface GameClient {
  initMenus(): void; // M_Init (Host_Init)
  initScreen(): void; // the HUD's cvars (SCR_Init)
  initHud(): void; // Sbar_Init (the ClientHost's initClient)

  keydown(key: number): void; // M_Keydown
  keyRepeats(key: number): boolean; // web-only M_KeyRepeats
  toggleMenu(): void; // M_ToggleMenu_f
  menuMain(): void; // M_Menu_Main_f
  menuState(): ClientMenuState; // web-only: cursor, grab, name and rows
  loadPics(load: (path: string) => Promise<ClientPic>): Promise<void>; // web-only

  shouldReturnOnError(): boolean; // web-only M_ShouldReturnOnError
  connectionError(reason: string): void; // web-only M_ConnectionError

  hudLines(size: number, vrectScale: number): number; // sb_lines
  hudLayoutChanged(): boolean; // a HUD setting that sizes the view changed
  hudChanged(): void; // Sbar_Changed
  drawHud(): void; // Sbar_Draw
  drawIntermission(): void; // Sbar_IntermissionOverlay
  drawFinale(): void; // Sbar_FinaleOverlay
  drawMenu(): void; // M_Draw

  powerupCshift(items: number, cshift: ClientCshift): void; // view.c
  hidesViewModel(items: number): boolean; // R_DrawViewModel's item check

  // The screen, until the engine half of gl_screen.js moves into core
  updateScreen(): void; // SCR_UpdateScreen
  beginLoadingPlaque(): void; // SCR_BeginLoadingPlaque
  endLoadingPlaque(): void; // SCR_EndLoadingPlaque
  modalMessage(text: string, callback: (yes: boolean) => void): void;
}

/** Temp entities: the game's TE numbers (protocol-design.md). */
export interface TempEntities {
  init(): void; // CL_InitTEnts: precache the beam models
  parse(): void; // CL_ParseTEnt: reads svc_temp_entity's payload
  update(): void; // CL_UpdateTEnts: beams into the visedicts
}

/** The game's client half, which CL_Host_Register takes. */
export interface ClientGame {
  createClient: ((services: ClientServices) => GameClient) | null;
  readonly assets: ClientAssets; // the models and picture drawn specially
  readonly agent: AgentGame; // weapons, items, keys, the game part of the RL view
  readonly protocol: {
    readonly id: string; // the GameModule.protocolId the client accepts
    readonly tempEntities: TempEntities;
  };
}
```

What changed from the first sketch:

- **`ProgsProfile` has four members and no type parameters.** The QuakeC field
  layout (`entvars_t`, `globalvars_t`) is the engine's ABI, which every Quake
  mod shares, so it isn't the game's: `src/core/server/progdefs.js` fills
  `pr_profile.createEntvars` and `createGlobalvars` when it loads. `format5_1f`,
  `ss_active` and the `qex*Light` flags are engine defaults in `pr_profile`
  (`progs.js`), and `unlinkEdict` and `reserveSignonSpace` became the
  `SV_UnlinkEdict` and `SV_ReserveSignonSpace` members of `server_context.ts`.
- **`GameConstants` is gone.** The stats layout (`MAX_CL_STATS`, `STAT_*`) is
  core protocol (`engine_defs.ts`). The item bits stay in the game, behind
  `GameClient.hidesViewModel` and `powerupCshift`, and behind `give`, which the
  game registers in `initCommands` (`Host_InitCommands` calls it).
- **The protocol profile split in two.** `GameModule.protocolId` is what the
  server sends in the hello (`SV_SendServerinfo`); `ClientGame.protocol.id` is
  what the client accepts, and `protocol.tempEntities` is the temp-entity table.
  The protocol versions are core's (`protocol_defs.ts`), not the game's.
- **`createClient` moved off `GameModule` onto `ClientGame`**, so the dedicated
  server, which imports the `GameModule`, loads no client module.
- **`GameClient` grew** from 8 members to 22: the menu, HUD, intermission,
  connection-error and powerup hooks the engine client called directly before
  4B. `ClientServices` grew from the renderer alone to the draw functions, the
  menu sound, pointer lock and the lobby.

Both halves come from a table of games: `src/app/games.ts` has the server halves
and `src/app/client_games.ts` the client halves, so the dedicated server loads
no client module. The entry points read the tables and name no game: once the
paks are mounted, `chooseGame` (`games.ts`) reads the module's name from
`icaro-module.txt`, and content without one gets `quake`. `headless_init` takes a
`GameChoice` as its first argument: the content, and a function it calls for both
halves after mounting.

`games.ts` also has the `GameContent`: the mission packs and the registered
version's picture. It isn't in a row of the table, because it belongs to the data
and not to the module that runs on it. Each entry point installs it with
`COM_SetContent` before `COM_InitArgv`. `COM_InitArgv` hands it the game
directories, from which Quake sets `rogue`, `hipnotic` and `standard_quake`.

Where each half goes at run time:

- **`GameModule`**: the entry point passes it to
  `Host_Init(parms, game, clhost)`, which sets `server_context.game`, calls
  `Cmd_Init(game.defaultCfg)` and `PR_Init(game.progs)`, and passes it to
  `Host_InitCommands`, which calls `game.initCommands()`.
  `server/game_server.ts` never calls `Host_Init`: its `Host_Init_Server` makes
  the same calls with the game from `games.ts`.
- **`ClientGame`**: the entry point passes it to `CL_Host_Register` as
  `platform.game`. `CL_Host_Register` calls `createClient(services)` once and
  writes the result, `protocol.tempEntities`, `protocol.id`, `assets` and
  `agent` to `game_client_state` (`game_client.ts`). A host with no game gets
  `NO_AGENT_GAME`. The client, `keys.js`, `console.js`,
  `host.js` and `host_cmd.js` reach the game's client half only there, and find
  `client` null on a dedicated server.

How the seams map. The middle column is the snapshot this doc measured
(`791098b`):

| seam                                             | measured                                                                                                                      | now                                                                                                                             |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| G1 render scene                                  | `r_scene` (`R_SetScene`)                                                                                                      | not `GameModule`: `RenderFrame` and `RenderSession` (2.1, 2.2)                                                                  |
| G2 header constants                              | mostly done: `engine_defs.ts`, re-exported by `quakedef.js` and `protocol.js`                                                 | the stats layout is core's (`engine_defs.ts`); item bits stay in the game, behind `GameClient` hooks and `initCommands`         |
| G3 QuakeC profile, progdefs                      | `PR_RegisterProfile` from 5 files (`progdefs.js:1090`, `pr_cmds.js:2375`, `server.js:263`, `sv_main.js:345`, `world.js:1336`) | `progs`, given to `PR_Init`: CRC, builtins, extension cvar. The field layout is core's (`progdefs.js`)                          |
| G4 keys, draw, menus                             | `Key_`, `M_`, `Sbar_`, `SCR_`, `Con_SetExternals`; `Host_Cmd_SetClientHooks`' SCR members                                     | `ClientGame.createClient(services)` returns the `GameClient`, held in `game_client_state`                                       |
| G5 renderer calling the view                     | `R_SetViewHooks` (`V_CalcBlend`, `V_SetContentsColor`, `chase_active`, gamma, contrast)                                       | not `GameModule`: the client fills `v_blend`, `drawviewmodel`, `v_gamma`, `v_contrast` in the frame (2.3)                       |
| G6 engine services calling the game: default.cfg | `Cmd_SetDefaultCfg` (`host.js:1072`)                                                                                          | `defaultCfg`, given to `Cmd_Init`                                                                                               |
| G6: `clc_stringcmd` for `Cmd_ForwardToServer`    | `Cmd_SetClientCallbacks`                                                                                                      | not `GameModule`: `Cmd_ForwardToServer` reads `cls` from the `ClientHost` and `clc_stringcmd` from `protocol_defs.ts`           |
| G6: `net_main`, `net_loop` read `sv`, `svs`      | `NET_SetServerState`                                                                                                          | not `GameModule`: `server_context.ts` (2E)                                                                                      |
| protocol (`protocol-design.md` "Game profiles")  | game-layer svc 0 to 95, TE table (`cl_tent.js`, imported by `cl_parse.js`), PE/PF bits, stats                                 | `protocolId` and `ClientGame.protocol` (`id`, `tempEntities`); the svc table joins at protocol migration step 4                 |
| room rules                                       | `room_rules.js`, imported by `menu.js` and `server/game_server.ts`                                                            | `roomRules`, which `server/game_server.ts` reads; `menu.js`, a game module itself, still imports `Room_ExitRuleValues` directly |

The Quake implementation, abridged (`src/games/quake/game.js` and
`src/games/quake/cl_game.js`):

```js
// src/games/quake/game.js: loaded by every entry point
export const quakeGame = {
  name: "quake",
  protocolId: ICARO_GAME_QUAKE,
  progs: {
    headerCrc: PROGHEADER_CRC,
    initBuiltins: PR_InitBuiltins,
    initProgsBuiltins: PR_InitProgsBuiltins,
    checkextensionCvar: pr_checkextension,
  },
  assets: quakeAssets, // src/games/quake/assets.ts
  defaultCfg: default_cfg,
  roomRules: {
    applyGameOptions: Room_ApplyGameOptions,
    exitRuleValues: Room_ExitRuleValues,
    applyExitRules: Room_ApplyExitRules,
  },
  initCommands() {
    Cmd_AddCommand("give", Host_Give_f, CLIENT_OK);
  },
};

// src/games/quake/cl_game.ts: loaded through src/app/client_games.ts only
export const quakeClientGame = {
  createClient: createQuakeClient, // the menus, HUD and screen
  assets: quakeClientAssets,
  protocol: { id: ICARO_GAME_QUAKE, tempEntities: quakeTempEntities },
};
```

**The `ClientHost` port** (`src/core/client_host.ts`) is what the host,
`host_cmd.js` and `cmd.js` call or read of the engine client. It replaced three
setters, all deleted: `Host_SetClientHooks` (`host.js`),
`Host_Cmd_SetClientHooks` (`host_cmd.js`) and `Cmd_SetClientCallbacks`
(`cmd.js`). Their screen and menu members went to `GameClient` (4B); the rest is
engine client machinery, which is this port:

```ts
export interface ClientHost {
  readonly cls: ClientStatic; // the cls fields the host reads and writes
  readonly cl: ClientState; // the cl fields the host reads and writes
  readonly cl_name: { readonly string: string }; // _cl_name
  readonly cl_color: { readonly value: number }; // _cl_color
  readonly autosave: ClientAutosave | null; // the page's autosave, if any

  // host.c
  clearMemory(): void; // D_FlushCaches
  initPreLocal(): void; // V_Init, Chase_Init
  loadWad(): void; // W_LoadWadFile("gfx.wad")
  initClient(parms: ClientInitParms): Promise<void>; // VID_Init to IN_Init
  beforeFrame(): void; // IN_Commands
  sendCmd(): void; // CL_SendCmd
  accumulateCmd(): boolean; // CL_AccumulateCmd
  readFromServer(): void; // CL_ReadFromServer
  isXRActive(): boolean; // web-only
  renderFrame(maxfps: number, now: number): void; // SCR_UpdateScreen
  updateAudio(): void; // S_Update, CL_DecayLights, CDAudio_Update
  endLoadingPlaque(): void; // SCR_EndLoadingPlaque (Host_Error)
  onServerShutdown(): void; // web-only: a browser-hosted room shut down
  shutdownClient(): void; // CDAudio, S, IN and VID_Shutdown

  // cl_main.c and cl_demo.c, for host.c and host_cmd.c
  CL_Disconnect(): void;
  CL_EstablishConnection(host: string): Promise<boolean>;
  CL_NextDemo(): void;
  CL_StopPlayback(): void;
}
```

- **`CL_Host_Register`** (`src/core/client/cl_host.js`) makes it, after binding
  the client to the renderer, the sound listener and the game's client half.
- **`main.js` and `server/headless_host.ts` pass it** as `Host_Init`'s third
  argument, which `Host_Init` stores in `client_host_state.host`. The host reads
  it from there and checks it for `null`.
- **No `ClientHost` means a dedicated server.** `server/game_server.ts` calls
  neither `Host_Init` nor `CL_Host_Register`, so `client_host_state.host` stays
  `null` and the dedicated server's import graph has no client module. In C a
  dedicated server has a `cls` whose state is `ca_dedicated`; here there is no
  `cls` at all, and `Host_FindMaxClients` sets `ca_disconnected` only when a
  client is installed. The `cactive_t` values, `SIGNONS` and `MAX_DEMOS` live in
  `client_host.ts`, so the host imports no client module for them.

**Sound stays injected, with types** (the plan's "Still injected, with a type"
row):

- **`SoundListener`** (`src/core/render_port.ts`, 2.4), bound with
  `S_SetListener` (`snd_dma.js`). `CL_Host_Register` binds the client's
  `cl_listener` (`cl_frame.js`); a host with no client leaves it `null`.
- **`SoundCallbacks`** (`src/platform/audio_port.ts`): `S_SetCallbacks` takes
  `{ onUnlockAudio, onBlockSound, onUnblockSound }`, all optional; a missing
  member leaves that callback as it was. The browser CD/BGM driver
  (`cd_audio.js`) installs them through `audio_port.setSoundCallbacks`.
  `getHostFrametime` is gone: the listener's `frametime` replaced it (2.8).

**The stub game** (`tests/stub_game_test.js`) is Phase 4's acceptance test. It
boots a dedicated server the way `server/game_server.ts`'s `Host_Init_Server`
does, minus the network and with no `ClientHost`, from a stub `GameModule` and
no `src/games/` code. It loads the `start` map of Icaro's base
(`docs/base-content.md`) with a `progs.dat` it builds in memory (core's field
layout, empty entry points, a `StartFrame` that counts frames) and runs frames.
A second test walks its import graph and fails if it reaches `src/games/`. Its
module:

```js
const stubGame = {
  name: "stub",
  protocolId: "stub",
  progs: {
    headerCrc: STUB_CRC, // not PROGHEADER_CRC: Quake's progs.dat is refused
    initBuiltins: PR_InitBuiltins, // core's builtin table (pr_cmds.js)
    initProgsBuiltins: PR_InitProgsBuiltins,
    checkextensionCvar: null,
  },
  assets: { playerModel: null, landSound: null, splashSound: null },
  defaultCfg: null,
  roomRules: null,
  initCommands() {
    Cmd_AddCommand("stub_game", () => {});
  },
};
```

`PR_LoadProgs` rejects a `progs.dat` whose header CRC isn't `progs.headerCrc`,
so the CRC is the game's to choose even though the field layout is core's.

The content files that id's C names in the engine come from the game: the server
reads `GameModule.assets`, and the client and renderer `ClientGame.assets`. If a
game names a `playerModel`, its `worldspawn` must precache it:
`SV_CreateBaseline` (`sv_main.ts`, as id's `sv_main.c`) looks it up for every
client slot and calls `Sys_Error` if it is missing. The stub names none.

`tests/stub_client_game_test.js` does the same for the client half: it boots the
headless client with a stub `GameModule` and `ClientGame`, runs a map of Icaro's
base, and checks that its import graph reaches nothing in `src/games/`.

### 2.8 Coverage

Where every measured read goes. Nothing in section 1 is left without a home.

| today                                              | replacement                                                                        |
| -------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `cl.time`, `cl.oldtime`                            | `frame.time`, `frame.oldtime` (accessors)                                          |
| `cl.worldmodel`                                    | `RenderWorld.worldmodel` (renderer); `SoundListener.worldmodel` (sound)            |
| `cl.model_precache`                                | `RenderWorld.model_precache`                                                       |
| `cl.viewent`                                       | `frame.viewent` (accessor: `CL_ClearState` replaces the entity)                    |
| `cl.viewentity`                                    | `frame.viewentity` (renderer); `SoundListener.viewentity` (sound)                  |
| `cl.maxclients`                                    | `frame.maxclients`                                                                 |
| `cl.scores[n].colors`                              | `session.translatePlayerSkin(n, colors)`, plus the renderer's per-slot cache (2.2) |
| `cl.stats[STAT_HEALTH]`, `cl.items`                | `frame.drawviewmodel`                                                              |
| `r_scene.cls`                                      | never read: dropped                                                                |
| `entities`, `static_entities`, `temp_entities`     | `RenderWorld`                                                                      |
| `visedicts`, `getNumVisEdicts`, `setNumVisEdicts`  | `frame.visedicts`, `frame.numvisedicts` (get/set over `cl_numvisedicts`)           |
| `dlights`, `lightstyle`                            | `frame.dlights`, `frame.lightstyles`                                               |
| `isDedicated`                                      | `Mod_LoadClientAssets()` (5 uses); `Mod_HasUploader()` (6 uses) (2.2, 2.5)         |
| `isConnectedAndSignedOn`, `getRealtime`            | `frame.signon`, `frame.realtime`                                                   |
| `chase_active`                                     | `frame.drawviewmodel`                                                              |
| `v_gamma`, `v_contrast`                            | `frame.v_gamma`, `frame.v_contrast`                                                |
| `V_CalcBlend`, `V_SetContentsColor`                | called by the client in `V_RenderView` when `renderer.beginView` is non-zero (2.3) |
| `getSv`, `getSvPlayer`, `SV_FatPVS`                | `session.setDebugServer(DebugServerView)`                                          |
| `cl` arguments (`R_NewMap`, `R_WarmupStart`, …)    | `session.newMap(world)`, `session.warmup(frame)`, `renderView(frame)`              |
| `R_SetParticleExternals` (`sv_gravity`, `scene`)   | `frame.sv_gravity`; `scene` stays inside the implementation                        |
| `R_Efrag_SetExternals({ cl })`                     | stays, typed: see below                                                            |
| `r_origin`, `vpn`, `vright`, `vup`, `r_framecount` | `renderer.feedback`                                                                |
| `v_blend` (`glquake.js`)                           | `frame.v_blend`                                                                    |
| `camera`, `scene` imported by `main.js`            | returned by `R_CreateBrowserRenderer` (2.5)                                        |
| `Mod_SetRendererHooks`                             | `renderer.models` (`ModelUploader`)                                                |
| `S_SetCallbacks` `getHostFrametime`                | `SoundListener.frametime`                                                          |

**Efrags stay outside the port.** `gl_refrag.js` links entities into BSP leaves
for the client (C's `r_efrag.c`); it doesn't reach three and runs with or
without a renderer. It keeps `R_Efrag_SetExternals`, typed with a structural
view of what it reads:
`{ free_efrags: efrag_t | null; worldmodel: model_t | null }`. The client passes
`cl`, which satisfies it. `free_efrags` is a list head the efrag code rewrites,
so it must be the client's own object, not a copy.

## 3. Migration

### 3.1 What each Phase 2 step does

Neither 2D nor 2E renames or moves a file; that is 2F.

**2D: renderer behind the port.**

- Add `src/core/render_port.ts` with 2.1 to 2.4, and `createThreeRenderer` in an
  existing renderer module (proposed: a new `src/core/three_renderer.js` that 2F
  moves).
- The client fills the frame and the sound listener; the renderer and sound read
  only the port types.
- Removes every `r_scene` read, `R_SetScene`, `R_SetViewHooks`,
  `R_Misc_SetCallbacks` (dead; deleted, decision 8), `R_SetParticleExternals`,
  and the `cl` arguments (efrags excepted, 2.8) in 1.3. `R_SetDebugServerHooks`
  stays as the entry point into a `DebugServerView` until the final cut after 2E
  (3.2); the renderer calls `fatPVS` through that view, not `SV_FatPVS` through
  `r_scene`.
- Replaces the game-side renderer imports in 1.5 with calls through the port.
  `vid_dynres.js` doesn't reach three, but its call moves into
  `renderer.beginFrame`. What stays as a plain import, because it doesn't reach
  three after 2D:
  - `gl_refrag.js` (efrags are client-side world linking) and `gl_model.js`
    (model loading);
  - `render.js` (`r_refdef`, `LERP_*`, `r_lerpmodels`, `r_lerpmove`,
    `R_AddEfrags`, `R_RemoveEfrags`), once 2D cuts its one three edge: it
    re-exports the `r_part.js` spawners, which callers reach through
    `renderer.particles` instead. `r_origin`, `vpn`, `vright` and `vup` are read
    from `renderer.feedback`;
  - `gl_fog.js` (`Fog_ParseServerMessage`), once `Fog_SetupFrame` leaves it
    (2.6);
    - `gl_draw.js`: the `Draw2D` port comes in Phase 3 with the client (decision
      6).
- Moves the texture filter state (`gl_filter_min`, `gl_filter_max`, the `GL_*`
  filter constants) out of `glquake.js` into a new three-free module, and
  `GL_UpdateTextureFiltering` behind `Renderer.textureModeChanged()`. That cuts
  the three edge from `gl_draw.js` and `menu.js`.
- Makes `Mod_SetRendererHooks` the typed `ModelUploader`, registered by
  `Renderer.init`.
- Replaces `isDedicated` with `Mod_HasUploader()` and `Mod_LoadClientAssets()`
  (2.2), removes the uploader's registration at import, and makes the dedicated
  and headless hosts call `Mod_SetLoadClientAssets(false)`.

**2E: untangle the server.**

- Breaks the 7-file cycle and moves `sv`, `svs` and host timing into owned
  objects.
- Replaces the `SV_*` setters (3.3).
- Moves `Cmd_SetDefaultCfg` to a host-side registration that Phase 4 later fills
  from `GameModule.defaultCfg`. _Proposed_: it can stay as is in Phase 2.

**2F: the moves (done).**

- Moves the 20 three-importing renderer modules, `three_renderer.js` and
  `anorm_dots.ts` from `src/core/` to `src/render/`. `tools/layer_graph.js`
  gives `src/render/` its own layer: it may import `core/` and target-neutral
  `platform/`; `core/`, `platform/` and `games/` may not import it, it may not
  import `games/`, and no `server/` file may import it. Only
  `src/app/render_browser.js` does.
- Renames `server.js`, `sv_move.js` and `sv_send.js` in `src/games/quake/` to
  `.ts`. The other server files 2E touched stay `.js` until Phase 3 types them.

### 3.2 Block ownership

The plan gives 2D "the renderer files", `engine_defs.ts`, `mod_brush.js`,
`mod_alias.js`, `snd_dma.js`, `model.js`, and the hook blocks in `client.js`,
`view.js`, `chase.js`, `sv_main.js` and `host.js`; and 2E the 7 cycle files plus
`sv_phys.js` and `sv_user.js`. The callers that must change for 2D are not in
either list. Proposed ownership, by line at `791098b`:

| file                                                                                           | lines                                 | owner | why                                                                                  |
| ---------------------------------------------------------------------------------------------- | ------------------------------------- | ----- | ------------------------------------------------------------------------------------ |
| `client.js`                                                                                    | 297–311 (`R_SetScene`)                | 2D    | becomes frame allocation and binding                                                 |
| `view.js`                                                                                      | 1046–1051, `V_RenderView` (967–)      | 2D    | fills the frame, calls `beginView`, `V_CalcBlend`                                    |
| `chase.js`                                                                                     | 21                                    | 2D    | `chase_active` folds into `drawviewmodel`                                            |
| `host.js`                                                                                      | 1071 (`R_SetScene` getRealtime)       | 2D    | frame clock                                                                          |
| `host.js`                                                                                      | 1072 (`Cmd_SetDefaultCfg`), rest      | 2E    | adjacent to 1071: whichever merges second rebases one line                           |
| `sv_main.js`                                                                                   | whole file, including 28 and 339–343  | 2E    | the setters, `PR_RegisterProfile`; the `R_SetDebugServerHooks` call stays as it is   |
| `engine_defs.ts`                                                                               | `R_SetDebugServerHooks` (352)         | 2D    | stays the entry point, typed with one argument, feeding the `DebugServerView`        |
| `cl_host.js`                                                                                   | whole file                            | 2D    | renderer creation, `renderFrame`, `updateAudio`, the externals at 191, 262, 284, 330 |
| `cl_main.js`                                                                                   | renderer imports and their call sites | 2D    | particles, warm-up, efrags                                                           |
| `cl_parse.js`                                                                                  | renderer imports and their call sites | 2D    | `newMap`, warm-up, skin translation, fog, sky                                        |
| `cl_tent.js`                                                                                   | renderer imports and their call sites | 2D    | particles                                                                            |
| `gl_screen.js`                                                                                 | `SCR_UpdateScreen`, renderer imports  | 2D    | `beginFrame`, `endFrame`, `r_framecount`                                             |
| `main.js`                                                                                      | renderer imports, `CL_Host_Register`  | 2D    | browser composition root                                                             |
| `server/headless_host.ts`                                                                      | 357–381                               | 2D    | null renderer (decision 4), `Mod_SetLoadClientAssets(false)`                         |
| `server/game_server.ts`                                                                        | next to 394 (`ca_dedicated`)          | 2D    | one added line, `Mod_SetLoadClientAssets(false)`                                     |
| `sv_phys.js`, `sv_user.js`, `sv_move.js`, `pr_cmds.js`, `world.js`, `server.js`, `host_cmd.js` | all                                   | 2E    |                                                                                      |

**`sv_main.js` has one owner, 2E.** 2D needs nothing in it: the call at 339–343
and its import at 28 stay as they are, and 2D changes what
`R_SetDebugServerHooks` does inside `engine_defs.ts`. The final cut
(`sv_main.js` exports a `SV_DebugView`, the composition root calls
`renderer.session.setDebugServer(SV_DebugView)`, and `R_SetDebugServerHooks` is
deleted) needs both steps: 2E does it if 2D has merged first, otherwise it is a
one-file follow-up after both.

**The visedict count's writers don't change.** They keep writing the canonical
count through `set_cl_numvisedicts`, which the frame's accessor reads:
`CL_LinkPacketEntities` (`cl_main.js:830`, `:1002–1003`), `CL_LinkPlayers`
(`:1177–1182`), `CL_RelinkEntities` (the reset at `:1197`, and `:1385–1387`),
`CL_UpdateTEnts` (`cl_tent.js:270`, `:290–291`), and the renderer's
`R_StoreEfrags` through the frame's setter (today `gl_rsurf.js:1882–1886`
through `setNumVisEdicts`). Likewise none of the 8 `cl.time` writes (2.1)
changes.

Rules that keep the two steps parallel:

- **2E must not edit `cl_host.js`.** `Host_SetClientHooks` (`host.js:111`) is
  2E's, but its members are set from `cl_host.js`, so 2E keeps the hook names
  and signatures unchanged in Phase 2.
- **2E keeps its export names.** Client files that 2D edits import server and
  host state by name: `view.js` (`host_frametime`, `sv` from `host.js`),
  `menu.js` (`coop`, `skill`, `svs`, `teamplay` from `server.js`), `cl_host.js`
  (`sv`, `svs`), `cl_input.js` (`host_frametime`, `host_netframetime`,
  `realtime`), `cl_pred.js` (`host_netaccum`, `host_netinterval`, `realtime`,
  `sv`) and `cl_parse.js` (`realtime`, `sv`). The debug-server hookup in
  `sv_main.js:339–343` reads `sv` and `sv_player` (`server.js`) and `SV_FatPVS`
  (`sv_main.js:985`), and 2D's adapter relies on their shapes. When 2E moves
  that state into owned objects, it keeps those exports working (the object
  itself, or a live binding) and leaves renaming the importers to Phase 3.

**Overlap with 1B** (one trust model), which owns `cmd.js`, `cvar.js`,
`sv_user.js`, `url_config.js` and the registration lines of `fog` and `r_skyfog`
in `gl_fog.js`:

- 2D edits `gl_fog.js` (2.6) but not its registration lines.
- 2E edits `sv_user.js`'s setter block (109–) and `cmd.js` only if it moves
  `Cmd_SetDefaultCfg`; it should leave `cmd.js` alone in Phase 2.
- Phase 2 does not wait for 1B; whichever lands second rebases.

**Test seams to keep** (the tests in 1.6): `S_SetCallbacks` (2 tests),
`SV_SetCallbacks` (6), `SV_User_SetCallbacks` (5), `SV_SetState` (7),
`PR_SetHostError` (8), `R_SetParticleExternals` (5 tests and `render_bench.js`),
`R_Efrag_SetExternals` (1) and `Mod_SetRendererHooks(null)` in `net_bench.js`.
Also these, which reach state the port replaces:

- `tests/gl_rmain_test.js:6` and `:25` import `r_scene` and check that
  `r_scene.chase_active` is the registered `chase_active` cvar. When
  `drawviewmodel` replaces the hook, 2D rewrites the test to check the frame bit
  under chase cam.
- `tests/lq_style_cvars_test.js:349` calls `r_scene.getSvPlayer()` after
  `SV_SetPlayer`. When the debug hooks become a `DebugServerView`, the test
  reads the view's player instead.
- `tools/bench/build_bench.js:161`, `world_bench.js:81` and `net_bench.js:362`
  assign `cl.worldmodel` directly. With `RenderWorld`'s accessors (2.2) they
  keep working unchanged; if 2D copies instead, they need `session.newMap`, and
  their checksums must not change either way.

- `tests/external_textures_test.js:11` and `gl_model_test.js` import
  `gl_model_upload.js`, whose import today registers the uploader
  (`gl_model_upload.js:527`). When 2D removes that (2.2), a test that needs draw
  data registers the uploader itself with `Mod_RegisterUploader`.

A replacement must give each test a way to inject the same thing, or the PR
updates the test in the same commit.

### 3.3 The `SV_*` setters

The plan says to replace the three `SV_*_SetCallbacks` with `GameModule` pieces.
What they carry (1.6) is engine-internal, so they don't fit a game interface.
Per member:

| member                                                                                                      | where it should come from                               |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `SV_Move`, `SV_TestEntityPosition`, `SV_LinkEdict`, `SV_PointContents` (`SV_SetCallbacks`)                  | direct import of `world.js` once the cycle is broken    |
| `SV_StartSound`                                                                                             | direct import of the server send module                 |
| `PR_ExecuteProgram`, `EDICT_TO_PROG`, `PROG_TO_EDICT`, `NEXT_EDICT`, `GetEdictFieldValue`                   | the progs module (core)                                 |
| `PF_changeyaw`, `G_FLOAT`, `G_FLOAT_SET` (`SV_Move_SetCallbacks`)                                           | the progs profile's builtins: game (`GameModule.progs`) |
| `V_CalcRoll` (`SV_User_SetCallbacks`)                                                                       | direct import of `v_roll.js`, as `sv_main.js:260` does  |
| `SV_DropClient`, `NET_GetMessage`, `Cbuf_InsertText`, `Cmd_ExecuteString`, `host_client`, `set_host_client` | direct imports, or the `ServerContext` 2E owns          |
| `get_key_dest`                                                                                              | a host-level "local game paused" flag the client sets   |

Decided (decision 2): 2E turns these into direct imports plus a `ServerContext`
it owns, and only `SV_Move_SetCallbacks`' QuakeC members move toward
`GameModule.progs`. `SV_SetState`, `NET_SetServerState` and `PR_SetHostError`
(1.6) go the same way.

## 4. Risks

### 4.1 Hot-path allocation

- **The frame and listener are allocated once.** No method in 2.1 to 2.4 returns
  an object; `beginView` returns a number, and preallocated feedback carries the
  rest.
- **`DebugServerView.edict(n)`** must return the existing edict, not a wrapper.
  It runs per edict per frame when `r_showbboxes` is set.
- **`Cmd_SetClientCallbacks`' `getClientState`** allocates per call today. It is
  a command path, not a hot path; leave it.
- **`R_ParseParticleEffect`** allocates two `Float32Array`s per call today. When
  2D routes it through `ParticleSink.runParticleEffect`, it should use module
  scratch, which is a fix, not a behaviour change.

### 4.2 C-parity names

- C names stay inside state objects: `frame.time` not `frame.clientTime`,
  `numvisedicts`, `v_blend`, `r_origin`, `vpn`, `vright`, `vup`, `r_framecount`.
  A reader can map each field to the C global it replaces.
- C-parity entity fields (`previouspose`, `lerpflags`, `topnode`, `efrag`) stay
  on `entity_t` with their names.
- Functions keep their C names inside the implementation (`R_RenderView`,
  `R_StoreEfrags`, `V_CalcBlend`). The port methods are thin and cite the
  function they call in a comment, as the blocks above do.

### 4.3 Warm-up and fog (#346)

#346 found that three rebuilds render pipelines when a scene-level node's
identity changes, so toggling fog rebuilt every material. The fix keeps one
`FogExp2` and one fog node, with density 0 when fog is off, and the warm-up
calls `Fog_SetupFrame(scene)` before `compileAsync` so the compiled pipelines
match the first frame. The interfaces must keep both:

- **Fields that feed scene-level nodes change values, never identity.**
  `frame.fog.color` is one `Float32Array` for the client's lifetime and
  `density` is a number; the renderer copies them into its existing fog uniform.
  The same holds for `v_blend`, `v_gamma` and `v_contrast`, which feed
  post-processing uniforms.
- **The warm-up receives the first frame's state.** `session.warmup(frame)` runs
  after `newMap`, after the worldspawn fog keys are parsed, so `frame.fog`
  already holds the map's fog. The client must fill `frame.fog` (and the view
  fields the warm-up camera uses) before calling it, which is the order
  `cl_parse.js:748–749` has today.
- **Risk:** if 2D fills `frame.fog` only in `V_RenderView`, the warm-up sees
  last map's fog and #346's rebuild returns on the first frame. 2D's browser
  check should load a map with fog after one without, and compare warm-up and
  first-frame pipeline counts.

### 4.4 What 2D can and can't achieve without moves

- **Can:** no game, app or server file reaches a three-importing module except
  through the port, and `main.js` through `createThreeRenderer`. Reviewable with
  `rg -n "core/(gl_|render\.|r_part|glquake)" src/games server main.js`:
  expected, only imports of `gl_draw.js`, `gl_refrag.js`, `gl_model.js`,
  `gl_fog.js` and `render.js` remain (3.1 says why each no longer reaches
  three), plus `src/app/render_browser.js`. No new CI check.
- **Can't:** three still lives in `src/core/` until 2F creates `src/render/`.
  The layer checker sees no change from 2D. (2F has since moved it.)

### 4.5 Behaviour changes

- The headless host without a renderer (2.5, decision 4): no `R_Init`,
  `R_NewMap`, warm-up, draw-data model work or client assets (2.2). View
  computation (`V_CalcRefdef`) and the sound listener stay exactly as today,
  because `V_RenderView` is still skipped and the listener vectors stay zero.
- `V_SetContentsColor` and `V_CalcBlend` moving from inside `R_SetupFrame` to
  `V_RenderView` (2.3, step 3). The `r_norefresh` and no-world gating is kept,
  and `R_PushDlights` still runs on refused frames; their order against
  `R_AnimateLight` and the frame counter changes, and `timerefresh` no longer
  calls them.
- `drawviewmodel` computed by the client (decision 7).

Each must be noted in the 2D PR body and checked: render bench checksums,
headless tests, and a browser check of the viewmodel under invisibility and
death, underwater tint, and chase cam.

## 5. What was measured and what wasn't

- **Measured:** every count in section 1, with its unit and command, at
  `791098b`. The setter tables come from reading each call site.
- **Not reproduced:** the plan's "86 `r_scene.cl` reads across 11 files". This
  doc finds 95 occurrences on 79 lines in 9 files.
- **Type-checked:** the six TS blocks in section 2, extracted from this file
  into one scratch module in `src/core/` and checked with `deno check` against
  the current types (the scratch module is not committed). The JS sketches (2.5,
  the Quake module) were not run.
- **Measured since review:** the 8 `cl.time` writes (2.1), the visedict count's
  writers (3.2), the three extra setters (1.6) and the 11 `isDedicated` uses
  (1.8).
- **Estimated:** that moving the blend calls ahead of `R_AnimateLight` changes
  no output (2.3), and what the stub game needs to load a map (2.7).
- **Not done:** no engine code was written or run against these interfaces.

## 6. Decisions (2026-12-01)

The user answered the open questions of the first draft on 2026-12-01, agreeing
with each recommendation below. The sections above are written to match.

1. **Worker boundary: not in Phase 2.** The frame stays bound by reference
   (2.1). A flat, transferable layout is revisited in Phase 5, and only if
   profiling shows the main thread is the bottleneck on low-end devices.
2. **`SV_*` setters: direct imports plus a 2E-owned `ServerContext`** (3.3).
   Only the QuakeC members go to the progs profile (`GameModule.progs`).
3. **Fog state stays in a three-free `gl_fog.js`** (2.6). Moving it into
   `view.js` is a Phase 3 job.
4. **The headless host passes `null`** (2.5). `V_RenderView` stays skipped, the
   sound listener stays zero, and with no renderer the host loads neither draw
   data nor client assets (2.2), which settles the `isDedicated` split.
5. **Renderer-private entity fields stay in Phase 2.** Phase 3 moves them to one
   opaque `rdata` slot on `entity_t`. No `WeakMap`.
6. **The `Draw2D` port comes in Phase 3**, with the client. `gl_draw.js` stays a
   plain import in Phase 2 (3.1).
7. **`drawviewmodel` is computed client-side.** 2D's browser check covers the
   viewmodel under invisibility and death, the underwater tint and chase cam
   (4.5).
8. **2D deletes `R_Misc_SetCallbacks`**, which has no caller (1.6).
