# Single-player fidelity baseline, December 2026

Where Icaro stands on single-player Quake and mod compatibility, measured on
`dev` `0f2f05b` on 2026-12-03. The steps proposed from it are "Phase 7" in
`architecture-phases-2026-12.md`. A snapshot: check a claim against the code
before acting on it.

References: id's `WinQuake/`, QuakeSpasm `13f16f2` and Ironwail `3fa96fe`. No
reference engine was run; every difference is from reading source.

## How it was measured

- **Headless sweep** (`server/headless_host.js`, scratch driver, not committed):
  every map of every game in the data folder. Each map was loaded, idled for 5
  seconds, toured by teleporting into its triggers (god, notarget), given all
  weapons (`impulse 9`) and fired, saved and loaded, and sent through its first
  changelevel. Console output was captured. 31 demos were played to the end.
- **Browser** (built-in pane, WebGPU; Arcane Dimensions also on WebGL2): id1
  `start` and `e1m1`, the main and options menus, `timedemo demo3`, rogue
  `r1m1`, hipnotic `hip1m1`, quoth `start`, rerelease mg1 `start`,
  `ad_sepulcher`, Copper `e1m1`, `lq_e1m1`.
- **Source**: the open items of `audit/`, `../rerelease-gaps.md` and
  `../port-review.md` against the code, and a diff of command and cvar names
  against Ironwail's.

## Coverage

359 of 360 maps load. "Took exit" counts maps whose first changelevel worked;
most of the rest are intermission stops and end maps, not failures. No run timed
out.

| Game                            | Maps loaded | Took exit | Demos played        |
| ------------------------------- | ----------- | --------- | ------------------- |
| LibreQuake                      | 54 of 54    | 40        | demo1-3             |
| id1                             | 38 of 38    | 38        | demo1-3             |
| hipnotic                        | 18 of 18    | 17        | hipdemo1-4          |
| rogue                           | 17 of 17    | 16        | demo1-3             |
| quoth                           | 11 of 12    | 8         | coop, coop2, vongug |
| Arcane Dimensions               | 38 of 38    | 9         | ships none          |
| Copper (over the 38 id1 maps)   | 38 of 38    | 38        | demo_c1-3           |
| rerelease id1                   | 42 of 42    | 42        | demo1-3             |
| rerelease hipnotic              | 18 of 18    | 17        | hipdemo1-4          |
| rerelease rogue                 | 17 of 17    | 16        | demo1-2             |
| rerelease mg1                   | 25 of 25    | 23        | ships none          |
| rerelease mg3                   | 20 of 20    | 18        | ships none          |
| rerelease dopa                  | 13 of 13    | 11        | demo1-3             |
| rerelease ctf (deathmatch maps) | 10 of 10    | 2         | ships none          |

The one failure is quoth `kellbase1_fan`, which has no `info_player_start`. No
runtime error came from a builtin Icaro lacks; every progs error traced to
content. Every map seen in the browser renders; the only console errors were
404s from probing for paks and music.

## Findings

Severity is for a single-player user: **High** breaks play with ordinary
settings; **Medium** is a visible difference or a missing feature many players
or mods use; **Low** is narrow or cosmetic.

### F1. The 3D view rectangle is mirrored vertically (High)

- Evidence: `R_VrectToViewport` (`src/render/gl_rmain.ts`) computes GL's
  bottom-left `y` and passes it to three.js `setViewport`, whose origin is
  top-left. When the view doesn't fill the canvas (`scr_sbaralpha 1` or
  `viewsize` below 100, both on the Options screen), a black band the height of
  the status bar appears at the top and the bar covers the bottom of the view.
  Seen on both backends. Defaults (`0.75`, `100`) hide it. `tests/vid_test.js`
  covers the function's scaling, not its origin.
- Reference: id `gl_rmain.c` `R_SetupGL`.
- **Fixed (#464).**

### F2. No CSQC HUD (Medium)

- Evidence: Arcane Dimensions (`csprogs.dat` in `pak0.pak` and `pak2.pak`) and
  Copper (loose `csprogs.dat`) define `CSQC_DrawHud` and `CSQC_DrawScores`.
  Icaro never loads them and draws the classic HUD (seen with both).
- Copper's calls 33 builtins, among them the 2D ones (#317, #320, #322-328),
  `getstat` (#330-331), `getplayerkeyvalue` (#348), `sprintf` and plain math.
  Arcane Dimensions' calls 35.
- Ironwail's CSQC is HUD-only: it runs `CSQC_Init`, `CSQC_Shutdown`,
  `CSQC_DrawHud` and `CSQC_DrawScores`. Arcane Dimensions also defines
  `CSQC_UpdateView` and `CSQC_InputEvent` and calls `clearscene`, `addentities`,
  `setproperty`, `renderscene` (#300-304), `print` (#339) and `serverkey`
  (#354); Ironwail has none of these as CSQC builtins, so they have no reference
  here.
- Reference: Ironwail `host.c` `CL_LoadCSProgs`, `pr_cmds.c`, `sbar.c`.
  QuakeSpasm has no CSQC, so Icaro matches it today.
- **Partly addressed (#502, #510):** custom stats are sent to clients (#502),
  and the HUD set is built (7.10 e, #510). **Done (#521):** Arcane Dimensions'
  extras are built (7.10 g). **Done (#524):** Copper loads its own `progs.dat`
  and `csprogs.dat` (7.10 f). The tour's Copper rows ran id's QuakeC.

### F3. The server never sends `U_LERPFINISH` (Medium)

- Evidence: nothing in `src/core/server/` sends a think interval, and
  `src/render/gl_mesh.ts` notes its absence. Animations and monster steps with a
  think interval other than 0.1 s are interpolated over the wrong time. The
  server sends QW-style delta entities (`PE_*` bits) under `PROTOCOL_ICARO`, so
  Fitz's `U_LERPFINISH` bit (which the client parses, for other protocols) has
  no place there: it needs an Icaro extension, client and server together.
- Reference: QuakeSpasm and Ironwail `sv_phys.c` `SV_Physics`
  (`ent->sendinterval`), `sv_main.c` `SV_WriteEntitiesToClient`.
- **Addressed for `PROTOCOL_ICARO` (#469).** The view weapon takes the player's
  `lerpfinish` too (#507; QuakeSpasm `view.c` `V_CalcRefdef`).

### F4. Lightstyles are not interpolated (Medium)

- Evidence: `R_AnimateLight` (`src/render/gl_rlight.ts`) steps at 10 Hz;
  `r_lerplightstyles` and `r_flatlightstyles` don't exist.
- Reference: Ironwail `gl_rlight.c` `R_AnimateLight` (`r_lerplightstyles`
  defaults to 1). QuakeSpasm has `r_flatlightstyles` but doesn't interpolate.
- **Done (#471).** Icaro rebuilds styled lightmaps on the CPU, so this costs
  script time with pulsing lights in view; step 7.17 moves it to the GPU.

### F5. No underwater sound filter (Medium)

- Evidence: no `snd_waterfx` and no filter in `src/core/snd_dma.ts`.
- Reference: Ironwail `snd_dma.c` `S_UnderwaterIntensityForContents`,
  `snd_mix.c` `S_SetUnderwaterIntensity`. QuakeSpasm has neither.
- **Done (#466).** `snd_waterfx` is Ironwail's. **Done (#518):**
  `cl.forceunderwater` and the client's `//v_water` are Ironwail's, and Options
  → Advanced → Sound has a "Water muffling" toggle. **Done (#520):** the
  server's half (`sv_phys.c` `SV_Physics_Client`, `sv_main.c`
  `SV_WriteUnderwaterOverride`) and the screen warp's use of
  `cl.forceunderwater` (`gl_rmain.c`). Not ported: the `r_waterwarp` 2 FOV warp,
  `M_ForcedUnderwater` (the menu preview) and the demo rewind's copy of the
  state (`cl_demo.c`).

### F6. No zoom, no `freelook` (Medium)

- Evidence: `+zoom`, `-zoom`, `togglezoom`, `zoom_fov`, `zoom_speed` and
  `freelook` are missing.
- Reference: Ironwail `gl_screen.c` `SCR_UpdateZoom`, `cl_main.c` (`freelook`),
  `cl_input.c`. QuakeSpasm has neither.
- **Done (#476).**

### F7. No autosave during play, no autoload (Medium)

- Evidence: `src/platform/browser/autosave.ts` saves only when the tab is
  hidden. `sv_autosave`, `sv_autosave_interval` and `sv_autoload` are missing.
- Reference: Ironwail `host.c` `Host_CheckAutosave`, `host_cmd.c`
  (`sv_autoload`). QuakeSpasm has neither.
- **Fixed (#467).** There is an autosave during play and an autoload on death
  and on a `changelevel` to the same map. LibreQuake's config sets
  `sv_autoload 0`, so autoload is off on the default content, as on Ironwail.
  Ironwail's "resume autosave" item in the skill menu is not ported.

### F8. Mods and maps can only be chosen in the URL (Medium)

- Evidence: `game`, `games`, `mods`, `maps`, `mapname`, `randmap`, `menu_mods`
  and `menu_maps` are missing.
- Reference: QuakeSpasm and Ironwail `host_cmd.c` (`Host_Maps_f`, `Host_Mods_f`)
  and `common.c` (`COM_Game_f`); Ironwail `menu.c` `M_Menu_Maps_f`,
  `M_Menu_Mods_f`.
- **Addressed (#474, #479).** #474 added the console commands; #479 added the
  Mods row of the main menu, the Maps row of Single Player, and `menu_mods` and
  `menu_maps`. Left: Ironwail's Skill menu (a map starts at the current skill),
  level titles read from the maps themselves, and mod downloads.

### F9. External `.ent` and `.vis` files are not loaded (Low)

- Evidence: `Mod_LoadEntities` (`src/core/mod_brush.ts`) reads only the BSP
  lump, and `src/core/pak.ts` defers `.ent` and never fetches it. The data
  folder has `.ent` files in rerelease ctf (36, all named for id1's maps) and
  QuakeSpasm's pak (6).
- Reference: QuakeSpasm `gl_model.c` `Mod_LoadEntities`,
  `Mod_LoadVisibilityExternal` (`external_ents`, `external_vis`).
- **Fixed (#477).** A loose file counts only beside a loose map, as for `.lit`,
  and a browser reads loose ones from its storage only, never from the web host.
  Under rerelease ctf, `e1m1` now spawns the pak's `maps/e1m1.ent`.

### F10. Entity scale is not applied to brush models (Low)

- Evidence: `src/render/gl_mesh.ts` and `gl_rmain.ts` scale alias models and
  sprites; `R_DrawBrushModel` (`src/render/gl_rsurf.ts`) never reads `e.scale`.
  Maps that depend on it were not searched for.
- Reference: QuakeSpasm `r_brush.c` `R_DrawBrushModel`
  (`R_RotateForEntity (..., e->scale)`); Ironwail `r_world.c`
  `R_InitBModelInstance`.
- **Addressed (#473).** `R_DrawBrushModel` poses and culls with `e.scale`.

### F11. Web defaults override a mod's binds and speeds on first run (Low)

- Evidence: `src/core/host.ts` appends WASD, space and mouse binds and
  `cl_forwardspeed`/`cl_backspeed 400` after `quake.rc`, so a mod's
  `default.cfg` or `autoexec.cfg` loses them until a config is saved.
- Reference: id `host.c` `Host_Init` (only `quake.rc`). The web defaults are
  deliberate; running them after the mod's files is the gap.
- **Done (#480).** Still open: a game directory's loose `quake.rc` (Arcane
  Dimensions, Copper) is never loaded, so its binds and cvars don't apply.

### F12. Music inside a pak is not played (Low)

- Evidence: `src/platform/browser/cd_audio.ts` plays only by URL. Arcane
  Dimensions' `pak0.pak` holds `music/track180.mp3`, `track180.ogg` and
  `track35.wav`.
- Reference: QuakeSpasm `bgmusic.c` `BGM_PlayCDtrack` (searches paks).
- **Fixed (#485).** `CDAudio_Play` also refused any track from 100 up, so Arcane
  Dimensions' track 180 could not play from a loose file either.

### F13. Console and developer commands are missing (Low)

- Evidence: `setpos`, `viewpos`, `tracepos`, `path`, `condump`, `bindlist`,
  `imagelist`, `imagedump`, `sv_protocol` (QuakeSpasm and Ironwail);
  `writeconfig`, `skies`, `r_showbboxes_filter` (Ironwail only).
- Reference: QuakeSpasm `host_cmd.c`, `common.c` (`path`), `cl_main.c`
  (`viewpos`), `keys.c`, `console.c`.
- `path` is **done (#474)**, and `setpos`, `viewpos`, `condump`, `bindlist` and
  `writeconfig` are **done (#483).** Still missing: `tracepos`, `imagelist`,
  `imagedump`, `sv_protocol`, `skies`, `r_showbboxes_filter`.

### F14. Local packet overflow on large maps, transient only (Low)

- Evidence: 16 Arcane Dimensions maps print `packet overflow` around a teleport,
  save or exit, never while idle; on four of them the overflows all fall in the
  first 30 frames. Icaro's local datagram is 4096 bytes
  (`src/core/engine_defs.ts`, a deliberate deviation).
- Reference: QuakeSpasm and Ironwail `quakedef.h` (`MAX_DATAGRAM` 64000).
- **Fixed (#475).** A headless tour that fires the triggers of `ad_magna`,
  `ad_swampy` and `ad_tears` printed `packet overflow` 26, 12 and 21 times
  before and none after; the largest datagram was 8361 bytes. Save, load and a
  changelevel on two of them printed none either.

### F15. Missing cvars (Low, except where listed above)

- In QuakeSpasm and Ironwail: `_snd_mixahead`, `cfg_unbindall`, `cl_startdemos`,
  `devstats`, `external_ents`, `external_vis`, `fov_adapt` (the view is already
  Hor+; only the toggle is missing), `gl_fullbrights`, `r_clearcolor`,
  `r_drawworld`, `r_fastsky`, `r_flatlightstyles`, `r_noshadow_list`,
  `r_oldskyleaf`, `r_pos`, `r_skyalpha`, `r_vfog`, `scr_conwidth`.
- Ironwail only: `cl_confirmquit`, `cl_gun_x/y/z`, `cl_mwheelpitch`,
  `cl_nocsqc`, `cl_screenshotname`, `cl_startmenu`, `cl_titlestats`,
  `con_maxcols`, `con_notifycenter`, `con_notifyfade`, `con_notifyfadetime`,
  `freelook`, `map_checks`, `r_alphasort`, `r_dither`,
  `r_enhancedmodels_priority`, `r_lerplightstyles`, `r_oit`, `r_skywind`,
  `scr_centerprintbg`, `scr_conbrightness`, `scr_demobar_timeout`,
  `scr_infoscale`, `scr_menubgalpha`, `scr_menubgstyle`, `scr_pixelaspect`,
  `scr_showspeed`, `sv_gameplayfix_elevators`, `sv_gameplayfix_random`,
  `zoom_fov`, `zoom_speed`.
- Done since: `snd_waterfx` (#466), `sv_autoload`, `sv_autosave` and
  `sv_autosave_interval` (#467), `r_flatlightstyles` and `r_lerplightstyles`
  (#471), `freelook`, `zoom_fov` and `zoom_speed` (#476), `external_ents` and
  `external_vis` (#477), `cl_nocsqc` (#510).
- Not meaningful on the web: `gl_compress_textures`, `gl_lodbias`, `gl_zfix`,
  `r_simd`, mixer rate cvars, `vid_*`, `joy_*`.

### F16. Smaller items

- `hudstyle 3` (Ironwail's QuakeWorld HUD) draws the classic bar
  (`src/games/quake/sbar.ts`). Reference: Ironwail `sbar.c`.
- Seen once on a Copper load, not located:
  `THREE.TSL: Vertex attribute
  "normal" not found on geometry`.
- From the audit docs, not re-checked: `r_softemu 2` draws like 3; gamma and
  contrast cover the 3D view only; external sky textures aren't replaced and
  `gl_load24bit` isn't ported; Q64 BSP and MD3 aren't loaded; QSS's extension
  builtins are absent.

### Known, not investigated

The skybox showing parts of an earlier scene in the LibreQuake demo has its own
session. `r_fastsky`, `r_skyalpha`, `r_skywind` and `skies` wait for it.

## Checked and not a gap

- `pr_checkextension` answering yes only for `FTE_QC_CHECKCOMMAND`, and Arcane
  Dimensions' unimplemented QC builtins: both match Ironwail.
- `if`, `serverinfo` and `unbindlist` unknown: not Ironwail commands either.
  LibreQuake's configs use the first two.
- `../port-review.md`'s findings are fixed; its residuals (unpredicted QuakeC
  `punchangle` and `teleport_time`, browser-reserved shortcuts, CD close, eject,
  volume and hidden tab, XR-3) remain as listed there.
- `../rerelease-gaps.md` is done apart from what doesn't apply (bots, `.nav`,
  KEX saves, `mapdb.json`, KEX fonts).
- The old claim that `timedemo demo3` fails did not reproduce.

## Content and harness noise

Not engine findings: missing sounds in LibreQuake (`player/slimbrn2.wav`,
`dev/lq_end` `boss2/*`), mg1 horde maps (`horde/nyom.wav`), mg3 `map3` and
`ad_tears` (path typos); quoth exits to maps that don't exist (`e1m2quoth`,
`ne_basetest`); `lq_e3m3` and `lq_e3m4` report `movetarget_f` object errors;
ctf4 exits to a missing `idctf1`; `ctfscores` is unknown (in Ironwail too); dopa
needs mg1's rune models. The headless host has no sound or renderer, so its "not
precached" and unknown-renderer-cvar lines are artefacts.

## Not checked

- Playing any map through: the sweep teleports between triggers, so scripted
  sequences, monster behaviour, secrets and boss fights are untested.
- Whether each changelevel target exists, beyond the exit taken.
- Rendering against a reference engine (no side-by-side), and client-only assets
  in the headless sweep (`.lit`, MD5 models, external textures).
- Sound and music by ear.
- Browser views of mg3, dopa, ctf and the rerelease id1 maps.
- Phones, headsets, controllers, Safari, Firefox.
- Demos for Arcane Dimensions, mg1, mg3 and ctf (none ship).
- Mods outside the data folder.
