# Full CSQC design (December 2026)

Design only, nothing built; status and open work:
[quakec](../wiki/quakec.md). It extends the built HUD set,
[csqc-design](csqc-design-2026-12.md), whose rules stay: the second VM is
switched in for each call, the server never names or sends a progs, and a remote
server's influence on the program's outputs is gated.

Reference, read at these commits:

| Short name | Repository                | Commit    | Files                                                                                                           |
| ---------- | ------------------------- | --------- | --------------------------------------------------------------------------------------------------------------- |
| QSS        | `Shpoike/Quakespasm`      | `4c0c55f` | `Quake/pr_ext.c`, `pr_cmds.c`, `pr_edict.c`, `host.c`, `host_cmd.c`, `cl_main.c`, `cl_parse.c`, `gl_screen.c`, `view.c`, `sbar.c`, `keys.c`, `in_sdl.c`, `sv_main.c`, `cmd.c`, `progs.h` |
| FTE        | `fte-team/fteqw`          | `f09ac7c` | `engine/client/pr_csqc.c`, `engine/client/cl_parse.c`                                                           |
| Ironwail   | `andrei-drexler/ironwail` | `3fa96fe` | the HUD set, as in csqc-design                                                                                  |

Quakespasm-Spiked is the reference for everything here; FTE only where QSS has
nothing (noted). Builtin numbers are QSS's `extensionbuiltins[]` "documented"
numbers and `pr_csqcbuiltins[]` for #1 to #99.

## Summary

- Arcane Dimensions, the mod this project is for, needs little beyond the HUD
  set. Its `CSQC_UpdateView` draws the engine's own scene and then its HUD. It
  has no client entities, and its server progs sends none. Five builtins
  (`clearscene`, `addentities`, `setproperty`, `renderscene`, `serverkey`),
  `print`, and five entry points finish it.
- The order is: the event and console hooks; how a client knows it may run a
  full program (the server's csprogs identity); `CSQC_UpdateView` with the
  engine's scene (AD done); then the client's own entity space, effects,
  networked entities, input and prediction, and last the polygons, which wait
  for the `Draw2D` port.
- AD's custom HUDs stay refused until its `cmd csqcping` reaches the server
  after `spawn`. QSS has the same order, so full CSQC alone does not fix it. PR
  2 proposes holding a program's `cmd` lines until signon ends.
- Where Icaro must differ from QSS: the 2D layer is a Canvas 2D overlay, so a
  scene cannot be drawn over 2D; CSQC entity updates carry their length on
  `PROTOCOL_ICARO`; the identity travels in the hello, not a serverinfo string;
  client edicts get stable `Entity` objects rather than per-frame temporaries.

## What real mods need

### Method

A short script (not committed) read each `csprogs.dat`: header, function and
def tables, and every function reachable from each `CSQC_*` entry point. It
follows every operand that names a function constant, so a function assigned
to a variable or field counts as reached, but a call through a field whose
function the program sets elsewhere is only found if that function is also
named in reachable code. The mods' data was read from the data folder and is
not committed.

Only two CSQC mods are in the data folder: Arcane Dimensions 1.80 with patch 1
(`ad/pak2.pak`, whose `csprogs.dat` matches `pak0.pak`'s) and Copper 1.30
(loose `copper/csprogs.dat`). Quoth, the mission packs, LibreQuake and the
rerelease (`id1`, `mg1`, `mg3`, `dopa`, `ctf`) ship no `csprogs.dat`. No other
mod was surveyed. Both files are progs version 6 with the NetQuake header CRC
(5927).

### Arcane Dimensions

AD declares 237 builtins (FTE's generic extension header) but reaches 34.

| Entry point                                 | Builtins reached, beyond the HUD set                                                  | What it does                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `CSQC_Init`, `CSQC_DrawHud`, `CSQC_DrawScores` | `error` #10 (array bounds only)                                                        | the HUD; built, csqc-design                                                                         |
| `CSQC_UpdateView`                           | `clearscene` #300, `addentities` #301, `setproperty` #303, `renderscene` #304, `serverkey` #354 | the engine's scene, then the HUD (below)                                                     |
| `CSQC_ConsoleCommand`                       | `tokenize_console` #514, `argv` #442 (both built)                                      | `+showscores` and `-showscores` toggle its `sb_showscores`; returns true for them                   |
| `CSQC_Parse_Print`                          | `print` #339                                                                          | prints the message unchanged                                                                        |
| `CSQC_Parse_Damage`                         | none                                                                                  | sets `painfinishtime = time + 0.2`, returns false                                                   |
| `CSQC_InputEvent`                           | none                                                                                  | returns false                                                                                       |
| `CSQC_Parse_Event`                          | none                                                                                  | empty                                                                                               |

`CSQC_UpdateView(width, height, notmenu)`, decoded by the constants' values
(QSS's `VF_*` and `MASK_*` enums in `pr_ext.c`):

```
nocsqc = cvar("cl_nocsqc");
clearscene();
addentities(MASK_ENGINE | MASK_VIEWMODEL);   // 3
setproperty(VF_MIN, '0 0 0');                // 1
setproperty(VF_SIZE, ssize);                 // 4: (width, height)
setproperty(VF_DRAWENGINESBAR, nocsqc);      // 20
setproperty(VF_DRAWCROSSHAIR, TRUE);         // 21
renderscene();
if (nocsqc > 0) return;
// detectDP: ssize from vid_conwidth/vid_conheight
deathmatch = stof(serverkey("deathmatch")); coop = ...;
CSQC_DrawHud(ssize, sb_showscores);
CSQC_DrawScores(ssize, sb_showscores);
```

So AD needs no client edicts. Its `csprogs.dat` has none of the CSQC fields
(`entnum`, `drawmask`, `predraw`, `renderflags`), and its server progs
declares no `.SendEntity` or `.SendFlags`. It declares, but never reaches,
`addentity`, the polygon builtins, `getinputstate`, `runstandardplayerphysics`,
the `Read*` builtins, `setcursormode` and the file builtins.

Of the globals the engine sets, AD declares `cltime`, `intermission`,
`intermission_time`, `maxclients` and `player_localentnum`, all set by the HUD
set today, and `autocvar_skill`, which Icaro's autocvars already fill. It
declares none of `view_angles`, `input_*`, `clframetime`,
`clientcommandframe` or `servercommandframe`.

AD's server progs answers `cmd csqcping` in `SV_ParseClientCommand` by setting
`self.ext_csqc`, and refuses its custom-HUD impulse without it. The open issue
on the wiki stands: `CSQC_Init`'s `localcmd("cmd csqcping\n")` runs on the frame
after `prespawn` is sent, and `Host_Spawn_f` then clears the player's fields.
QSS loads the program at the same point (`host.c`, just before writing
`prespawn`) and clears the fields the same way (`host_cmd.c Host_Spawn_f`), so
from its source AD's custom HUDs are refused there too (not run). PR 2 below
proposes the fix.

### Copper

Copper reaches only the HUD set (built), and `CSQC_Init`, `CSQC_DrawHud`,
`CSQC_DrawScores` and an empty `GameCommand`. Of the engine's globals it
declares `cltime`, `intermission` and `intermission_time`. Nothing in this
design changes it.

### Other mods

Not surveyed: none is in the data folder. Two bounds instead:

- QSS's table lists 318 extension builtins (beyond id's #1 to #99) a client
  program may call; this design ports
  the ones a stage needs and leaves the rest `PF_Fixme`, as today.
- QSS loads only progs with the NetQuake header CRC (`PROGHEADER_CRC`, in
  `host.c CL_LoadCSProgs`). FTE also takes its own `PROGHEADER_CRC_CSQC` and
  DarkPlaces' (`pr_csqc.c CSQC_CheckHeaderCrc`), whose system globals are laid
  out differently. Icaro follows QSS: a `csprogs.dat` built against FTE's or
  DarkPlaces' CSQC headers is refused with a message, as now. Supporting them
  needs a second globals layout; it is listed under Later.

## Scope and order

| Stage | Entry points                                                                                      | Builtins                                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HUD   | `Init`, `Shutdown`, `DrawHud`, `DrawScores`                                                        | built (csqc-design)                                                                                                                                                                 |
| 1     | `ConsoleCommand`, `Parse_Print`, `Parse_CenterPrint`, `Parse_Damage`, `InputEvent` (keys)          | `error` #10, `print` #339, `cprint` #338, `serverkey` #354, `isdemo` #349, `isserver` #350, `keynumtostring` #340, `stringtokeynum` #341, `getkeybind` #342                          |
| 2     | `Parse_StuffCmd` (full programs only)                                                             | the csprogs identity and `CSQC_Init`'s first argument                                                                                                                               |
| 3     | `UpdateView`, `UpdateViewLoading`                                                                  | `clearscene` #300, `addentities` #301 (engine and viewmodel masks), `setproperty` #303, `getproperty` #309, `renderscene` #304, `project` #311, `unproject` #310                    |
| 4     | none                                                                                              | id's #1 to #99 as `pr_csqcbuiltins[]`: `spawn`, `remove`, `setorigin`, `setmodel`, `setsize`, `traceline`, `find`, `findradius`, `precache_model`, ...; `addentity` #302, `addentities` with `drawmask`/`predraw`, `setmodelindex` #333, `modelnameforindex` #334, `wasfreed` #353, `getentitytoken` #355 |
| 5     | `Event_Sound`, `Parse_TempEntity`                                                                  | `sound` #8, `pointsound`, `localsound`, `particleeffectnum` #335, `trailparticles` #336, `pointparticles` #337, `dynamiclight_add` #305, `SetListener` #351, the client `te_*`         |
| 6     | `Ent_Update`, `Ent_Remove`, `Parse_Event`                                                          | `readbyte` #360 to `readentitynum` #368, `sendevent` #359; server fields `SendEntity`, `SendFlags`, `pvsflags`                                                                       |
| 7     | `Input_Frame`, `InputEvent` (mouse)                                                                | `getinputstate` #345, `runstandardplayerphysics` #347, `setsensitivityscaler` #346, `setcursormode` #343; the `input_*` globals (QSS has no client `getmousepos` #344)                                 |
| 8     | none                                                                                              | `R_BeginPolygon` #306, `R_PolygonVertex` #307, `R_EndPolygon` #308 (2D), after the `Draw2D` port                                                                                     |

Stages 1 to 3 finish AD. Stage 4 is the first a mod with client entities
needs. Each stage's numbers stay `PF_Fixme` until it lands, so a program that
calls one stops with QuakeC's "unimplemented builtin" error, which `cl_nocsqc 1`
gets round, as today.

## The client VM

### Where it runs

The server's VM runs in the Worker by default
([server-worker](server-worker.md)); the client's always runs on the page,
because it draws. The two never share memory: what the client program knows of
the game arrives over the wire, as stats, stuffed text, `svc_print`,
`svc_damage`, CSQC entity updates and events. That is Quake's split, and it
holds whether the server is in the Worker, in a room on another machine, or on
the page (tests and the headless host).

The existing switch stays: `clQcvm` is made active for each call and
`svQcvm` again in a `finally` (`progs_state.ts prSwitchQCVM`), and no call is
made while either VM is running (`csqcCanCall`). New call sites follow the
same rule:

| Call site                                       | Reference (QSS)                    | Icaro                                                    |
| ----------------------------------------------- | ---------------------------------- | -------------------------------------------------------- |
| `CSQC_UpdateView`                               | `gl_screen.c SCR_UpdateScreen`     | `scrUpdateScreen` (`src/core/draw/gl_screen.ts`)         |
| `CSQC_ConsoleCommand`                           | `cmd.c Cmd_ExecuteString`, `sbar.c Sbar_CSQCCommand` | `src/core/console/cmd_system.ts`, `+showscores` in `sbar.ts` |
| `CSQC_Parse_Print`, `_CenterPrint`, `_StuffCmd` | `cl_parse.c`                       | `cl_parse.ts` (`svc_print`, `svc_centerprint`, `clParseStuffText`) |
| `CSQC_Parse_Damage`                             | `view.c V_ParseDamage`             | `view.ts vParseDamage`                                   |
| `CSQC_InputEvent`                               | `keys.c CSQC_HandleKeyEvent`, `in_sdl.c` | `keys.ts keyEvent`, `in_web.ts`                    |
| `CSQC_Input_Frame`                              | `cl_main.c CL_SendCmd`             | `cl_main.ts clSendCmd`                                   |
| `CSQC_Ent_Update`, `_Remove`                    | `cl_parse.c CLFTE_ParseCSQCEntitiesUpdate` | `cl_parse.ts`, svc 58                            |

A refused call does what the engine does without a program: a refused
`CSQC_UpdateView` (the console redraws the screen from a print inside the
program) draws the engine's own view and HUD for that frame; a refused
`Parse_Print` prints. Each call is one `prExecuteProgram`, so the runaway-loop
limit (QSS's) bounds every call.

### Memory, strings and edicts

- **Strings.** Each VM has its own string table, temp ring and zone
  (`progs_state.ts Qcvm`). Strings the engine hands the program on every call
  (`Parse_Print`'s text, `ConsoleCommand`'s line) go through the temp ring
  (`prSetTempString`), never `prAppendString`, which grows the table for good;
  the HUD set's load-time strings are the only appended ones. A zone cap per VM
  (as many bytes as the progs' own string table, at least 1 MB) turns a leak
  into a run error rather than an out-of-memory tab.
- **Edicts.** The HUD set allocates the world edict only. Stage 4 gives the
  client VM an `EdictTable` that grows in chunks of 64 up to `max_edicts`
  (`MAX_EDICTS` 32000), where QSS allocates `max_edicts` at load. Growth is at
  `spawn`, never per frame. Freed edicts are reused after QSS's delay (the
  `ED_Alloc` rule on `qcvm->time`), and `wasfreed` reads the flag.
- **Fields.** The client program uses the server's `entvars` layout (CRC 5927).
  The extension fields QSS finds by name (`progs.h QCEXTFIELDS_ALL`, `_GAME`,
  `_CL`, `_CS`: `alpha`, `scale`, `colormod`, `frame2`, `lerpfrac`,
  `frame1time`, `frame2time`, `renderflags`, `entnum`, `drawmask`, `predraw`,
  `customphysics`, `gravity`, `pmove_flags`, `tag_entity`, `tag_index`) are
  looked up once at load into the VM's own offsets. `pr_extfields` becomes per
  VM, as Ironwail's `qcvm->extfields` is; a missing field reads as 0, as with
  `GetEdictFieldValue`.
- **The world.** QSS links client edicts into their own areanode tree
  (`SV_ClearWorld` on the client VM, with `qcvm->worldmodel = cl.worldmodel`).
  Icaro's `src/core/server/world.ts` reads `sv` and `serverContext` for its
  areanodes and world model. Stage 4 first moves that state into an object per
  VM (the server's in `Server`, the client's beside `clQcvm`) and passes it to
  `svLinkEdict`, `svMove` and the area queries. On the page with a local
  server, both trees exist at once, which is why it can't stay module state.
  The server's link and iteration order must not change (bench checksums).
- **Models.** `precache_model` in the client program adds to a client-only list
  and returns a negative index (`pr_cmds.c PR_CSQC_GetModel`); `setmodel`
  takes a name and finds it in the server's list first, then the client's,
  adding it there if new (`pr_cmds.c CL_Precache_Model`). A client precache after load is synchronous only for models
  already in memory; others load from the mounted paks, as the server's
  precache during play does (N4 in the wiki).

### What the client program is told

`CSQC_Init(fullcsqc, "Icaro", version)`: the first argument becomes 1 when the
identity check passes (stage 2), as in QSS. Before each `UpdateView` the
globals QSS sets in `gl_screen.c` are set from client state: `cltime`,
`clframetime`, `player_localentnum`, `intermission`, `intermission_time`,
`view_angles`, `clientcommandframe`, `servercommandframe`, `time` and
`frametime`, each found by name at load (`QCEXTGLOBALS_CSQC`).

`serverkey` answers `constate` as QSS does, and a fixed set of keys from client
state: `deathmatch`, `coop`, `maxclients`, `*csprogs` and `*csprogssize`. Icaro has no serverinfo string (the
`//fullserverinfo` stuffed text isn't ported; `pr_cmds.ts infoKey` says which
keys the server answers), so an unknown key is `""`. A QSS demo's
`//fullserverinfo` line, if ported later, would fill the same table.

## Full or HUD-only: the csprogs identity

QSS runs the parts that can reveal or steer the game (`UpdateView`,
`Ent_Update`, `Ent_Remove`, `Input_Frame`, `Parse_StuffCmd`, the view-origin
`setproperty`s) only when the client's `csprogs.dat` is the server's: same
`*csprogs` hash and `*csprogssize` from serverinfo, or demo playback
(`host.c CL_LoadCSProgs`, `nogameaccess`). Otherwise it keeps "simple CSQC",
the HUD set. This is also a correctness check: CSQC entity updates are read by
the program itself, and a different program misreads the stream.

Icaro keeps the rule and its HUD-only fallback, which is today's behaviour:

- The server reads `csprogs.dat` from its own search path when the map spawns
  (QSS `sv_main.c SV_SpawnServer`) and sends its hash and size, or zeroes, in
  the hello: `ICARO_REVISION` 9 adds two longs after the capability sets
  (`protocol_defs.ts`, [protocol-design](protocol-design.md) "The hello").
  Demos record the hello, so a demo knows which program it was made with.
- The client hashes the file it loads. Live, full CSQC when the hash and size
  match; HUD-only when they don't, with a console line naming both. Icaro
  servers send only `PROTOCOL_ICARO`, so 15, 666 and 999 streams are demos.
- In demo playback: a `PROTOCOL_ICARO` demo checks the identity its hello
  recorded, like a live game, and on a mismatch runs HUD-only and skips the
  sized CSQC entity updates. A 15, 666 or 999 demo has no identity Icaro can
  read, so the program is full, as in QSS (`|| cls.demoplayback`); a
  different program misreading its unsized updates is the risk QSS takes too.
  Loading still accepts only a program with `CSQC_DrawHud`, except that a
  matching one with `CSQC_UpdateView` and no `DrawHud` is accepted too, as in
  QSS.
- The hash is QSS's `Com_BlockChecksum` (MD4, folded to 32 bits; FTE's
  `CSQC_ValidateMainCSProgs` uses the same), ported as a small synchronous
  function in `src/core/common/`. Synchronous because the load is (at signon,
  before `prespawn`), which rules out SubtleCrypto; QSS's because `serverkey
  "*csprogs"` then gives a mod the value it expects. It is an identity check,
  not security: MD4 is broken, and the program is the player's own anyway.
- No download. The server never sends a progs and the client never fetches one
  it names; FTE's `cl_download_csprogs` and the `csprogsvers/<hash>.dat` cache
  (`pr_csqc.c CSQC_CheckDownload`, QSS `host.c`) are not ported. A player
  joining a room needs the room's game directory, from the site or their own
  files, as today. Revisit only with the lazy-map-fetch rules (a checked path,
  a size cap, the game directory's own origin).

## Drawing

### The frame with `CSQC_UpdateView`

QSS `SCR_UpdateScreen` calls `CSQC_UpdateView(width, height, true)` instead of
`V_RenderView`, `Sbar_Draw` and the crosshair; everything after them is still
the engine's (dialog, loading plaque, intermission overlay, net, pause,
centre print, FPS, console, menu). Icaro's `scrUpdateScreen` gets the same
branch:

- With a full program that has `CSQC_UpdateView`: set the globals, call it
  with the CSQC canvas (as the HUD set's), then `endFrame` once, whether or not
  the program called `renderscene`; skip `scrDrawCrosshair` and
  `client.drawHud()`, unless the program asked for them (below). The rest of
  the 2D list stays, including `client.drawIntermission()`, which already
  calls `CSQC_DrawScores`.
- `CSQC_UpdateViewLoading`, if present, replaces it until signon completes
  (QSS `gl_screen.c`).
- Without one, or refused, today's path.

`renderscene` (QSS `PF_cl_renderscene`) is the engine's view for the
program's properties:

1. `PF_cl_computerefdef`: `viewprops` into `rRefdef` (vrect from `VF_MIN` and
   `VF_SIZE` times the canvas scale; origin and angles; FOV from `VF_FOV` or
   `VF_AFOV`, else `fov`, with QSS's 4:3 rule).
2. `clState.clRenderer.beginView(...)` and `renderView(clFrame)`, as
   `vRenderView` does today, with `clFrame.visedicts` filled by the program
   (`addentities`, `addentity`) instead of `clRelinkEntities`'s list. `VF_DRAWWORLD`
   needs a `RenderFrame` field (`drawworld`, true by default); the renderer
   skips the world model when it is false.
3. The view blend (`V_PolyBlend`) when the world was drawn.
4. If `VF_DRAWENGINESBAR`, the game client's `drawHud()`; if
   `VF_DRAWCROSSHAIR`, `scrDrawCrosshair()`; neither during intermission. The
   call goes through `gameClientState.client` (`src/core/game/game_client.ts`),
   so `cl_csqc.ts` imports no game code.

`clearscene` (QSS `PF_cl_clearscene`) empties `visedicts`, clears the
program's dynamic lights, resets `viewprops` to the full canvas and runs
`vCalcRefdef` for the default origin and angles. `addentities(MASK_ENGINE)`
adds `cl.entities` with a model, except the player's own unless chase cam is
on; `MASK_VIEWMODEL` adds `cl.viewent`. That is `clRelinkEntities`'s output, so
stage 3 runs the client's relink and temp-entity update as today and lets
`addentities` choose from them.

Deviations, each because of how Icaro draws:

- **One scene a frame.** The three.js renderer renders one view into the main
  canvas per frame (`beginView`, `renderView`, `endFrame`). A second
  `renderscene` in one frame (split views, a picture-in-picture) prints once
  and is ignored. Multiple views need the renderer to render into viewports
  without clearing, which is a renderer project of its own.
- **2D is above the scene.** `gl_draw.ts` draws to a Canvas 2D overlay above the
  3D canvas. In QSS, 2D drawn before `renderscene` is covered by the scene; in
  Icaro it stays on top. AD draws its HUD after `renderscene`, so it is not
  affected. A program that draws a backdrop and then a scene in a small
  viewport shows the backdrop over the scene. Fixing that needs the `Draw2D`
  port ([engine-interfaces](engine-interfaces.md), decision 6), which would
  let 2D and 3D share one canvas.

### Entities in the scene

- `addentity(e)` (QSS `PR_addentity_internal`) finds the model by
  `modelindex` and copies `origin`, `angles`, `skin`, `colormod`, `alpha`,
  `scale`, `frame`, `frame2`, `lerpfrac`, `frame1time`, `frame2time` and
  `renderflags` (QSS reads `RF_VIEWMODEL`, `RF_EXTERNALMODEL` and
  `RF_WEIRDFRAMETIMES`) into an `Entity` and appends it to `visedicts`.
- QSS takes a temp entity each time (`CL_NewTempEntity`). Icaro's renderer
  keeps state on the `Entity` object (`_lerphdr`, `_entalphaApplied`, efrags),
  so each client edict gets its own `Entity`, made at its first `addentity` and
  kept until the edict is freed; a reused edict resets the lerp
  (`LERP_RESETANIM | LERP_RESETMOVE`). An edict added twice in one frame takes
  a slot from a fixed pool of `MAX_TEMP_ENTITIES`.
- QSS sets explicit lerping (`LERP_EXPLICIT`, `lerp.snap.frame2`, `lerpfrac`).
  Icaro's `Entity` lerps from its own pose history (`previouspose`,
  `currentpose`). Stage 4 adds explicit `frame2` and `lerpfrac` fields used
  when a flag says so; the alias mesh path reads them instead of its history.
- `addentities(mask)` with `drawmask` walks the VM's edicts, calls `predraw`
  (skip on a true return or if freed), then `addentity`. No arrays: the walk is
  over the edict table and the output is `visedicts`.
- `visedicts` keeps its capacity (`MAX_VISEDICTS`); an `addentity` past it is
  dropped, where QSS grows the array.

### 2D builtins

The HUD set's drawing (`drawpic`, `drawsubpic`, `drawfill`, `drawstring`,
`drawcharacter`, clipping, `stringwidth`) is built and unchanged. Stage 8's polygons are
QSS's 2D-only form (`PF_R_PolygonBegin` refuses scene polygons): textured,
per-vertex-coloured triangle fans. Canvas 2D can draw an affinely textured
triangle (clip, `setTransform`, `drawImage`) but not per-vertex colour, so they
wait for the `Draw2D` port; until then they are a run error, as in QSS for
scene polygons. FTE's 3D scene polygons (`pr_csqc.c PF_R_PolygonBegin`) are
Later: they need a preallocated dynamic buffer in the renderer, filled per
frame.

### Golden Rule #4

- Per-frame state is preallocated: `viewprops` is one module object, `visedicts`
  and the temp pool are fixed, client edicts' `Entity` objects live as long as
  the edicts, the polygon vertex buffer is a fixed `Float32Array` (QSS keeps
  256 vertices).
- `addentity` resolves the model by `modelindex` (an array index), not by
  `model`'s string, which would make a JS string per entity per frame.
- Builtins that take strings make one JS string per call (`prGetString`), as the
  HUD set does now. That is per call, not per entity; a program that draws
  thousands of strings a frame will show it in a profile, and a cache keyed on
  the string offset is the fix if it does.

## Networking

### CSQC entities

The server side follows QSS `sv_main.c SVFTE_BuildSnapshotForClient`,
`SVFTE_WriteCSQCEntitiesToClient`, `SVFTE_Ack` and `SVFTE_DroppedFrame`:

- An edict with a `SendEntity` function and a `SendFlags` field is a CSQC
  entity for clients that sent `enablecsqc` (`host_cmd.c Host_EnableCSQC_f`;
  `disablecsqc` clears it). Those clients get it as an update instead of a
  packet entity, while it is in their PVS; `pvsflags` (`PVSF_*`) changes the
  test and whether leaving the PVS removes it.
- `SendFlags` written by the program are OR-ed into a per-client pending mask
  each frame. For each pending entity, `SendEntity(client, flags)` runs with
  `self` set and writes with `WriteByte(MSG_ENTITY, ...)` into a scratch buffer;
  a true return sends the entity number and the bytes.
- Loss: QSS logs which flags went out in which datagram's frame and ORs them
  back when that frame is dropped (`SVFTE_DroppedFrame`). Icaro's server already keeps a frame per outgoing
  sequence for its delta packet entities (`client.frames`, `deltaSequence` in
  `sv_main.ts`); the flags sent go into that frame, and a frame the client
  never acknowledges returns its flags to the pending mask.
- The scratch buffer and per-client masks are allocated per map, not per frame.
  The calls into the program per frame are bounded by the pending entities.

On the wire it is svc 58 (`svcdp_csqcentities`); 58 and 83 below are
illegible in `PROTOCOL_ICARO`'s table today (`cl_parse.ts clReaderIcaro`), so
revision 9 takes them without moving anything. In QSS's form the entity
number is a short, with `0x8000` for remove and `0x4000` for a third byte, and
the program's bytes follow with no length (`CLFTE_ParseCSQCEntitiesUpdate`
reads them by running `CSQC_Ent_Update`). A client that cannot run the
program (no program, `cl_nocsqc`, a different one, the headless host, an
agent) cannot skip them. So:

| Stream                                | Carries CSQC entities          | Form                                                                                                         |
| ------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| 15, 666, 999 (demos only)             | no                             | QSS sends them only with FTE's `PEXT2_REPLACEMENTDELTAS` or DP7                                              |
| 999 with FTE extensions (QSS demos)   | yes, if the demo's server had any | QSS's, unsized; read only with a loaded program, else `Host_Error` as now                                 |
| `PROTOCOL_ICARO`, revision 9          | yes, to clients that sent `enablecsqc` | each update has a short length after the entity number (deviation); the client checks that the program read exactly that many bytes, and skips them when it has no program |

The length is FTE's "sized" form in spirit (`pr_csqc.c CSQC_ParseEntities`
takes `sized`), and lets a demo recorded with CSQC entities play back without
the program. The `Read*` builtins read only inside the current update; reading
past its end is a run error (`msg_badread` in QSS).

`enablecsqc` is sent after `CSQC_Init` when the program is full (QSS
`host.c`). The capability is per client, which [protocol-design](protocol-design.md)
allows because CSQC entities go in each client's own datagram, never in the
shared signon buffers.

### Events and stats

- `CSQC_Parse_Event` runs on `svcfte_cgamepacket` (83; QSS `cl_parse.c`,
  which needs FTE's `PEXT1_CSQC` and ends the connection when the program has
  no `CSQC_Parse_Event`). The server's progs writes the number and its payload
  itself with `WriteByte`, so the message is unsized and can't be wrapped.
  Under revision 9 the client reads it as QSS does; a mod that sends it to a
  client without a program breaks that client, as in QSS. AD's handler is
  empty, so this is late in stage 6. `sendevent` (client to server, QSS
  `PF_cl_sendevent`) needs reading before it is ported.
- Stats are as in the HUD set (`//st`, `//sts`, `svc_updatestat`); nothing
  changes.

## Input

- `CSQC_InputEvent(type, a, b, devid)`: keys as QSS's `CSQC_HandleKeyEvent`
  (only in `key_game`, or a key release); a true return swallows the key. Never
  offered: Escape, the console key and the menu's keys, so a program cannot trap
  the player. Mouse and touch events (`CSIE_MOUSEDELTA`, `CSIE_MOUSEABS`) come
  in stage 7 with `setcursormode`.
- `CSQC_Input_Frame` and `getinputstate` (`cl_main.c CL_SendCmd`,
  `PF_cs_getinputstate`): the move is copied into the `input_*` globals, the
  program may change it, and it is copied back before `clSendMove`. Full
  programs only. `getinputstate(seq)` reads Icaro's own move history (the moves
  `clc_move` repeats, revision 5).
- `runstandardplayerphysics(e)` (`PF_cs_pmove`): Icaro's client predicts with
  QuakeWorld's `pmove` (`pmove.ts`), not QSS's. The builtin runs `pmove` on the
  edict's origin, velocity and `pmove_flags` with the current move, so a
  program's prediction matches the engine's own. A deliberate deviation: QSS
  runs its NetQuake-shaped `PF_both_pmove`.
- `setcursormode(1)` releases pointer lock and shows the cursor; it cannot
  take pointer lock back without a user gesture (the browser's rule), so
  `setcursormode(0)` asks on the next click. `setsensitivityscaler` scales
  mouse and gamepad look until the program changes it or the map ends
  (`pr_ext.c PF_cl_setsensitivity` sets `cl.csqc_sensitivity`, which
  `cl_main.c CL_ClearState` resets to 1).

## Security

The program is code the player chose: it comes only from game directories the
client mounted (the site's, or the player's own files), never from a server.
The VM has no `eval` and no DOM: builtins are its only reach. What a server
steers is the data the program reads. The HUD set's table (csqc-design) stays,
and these are added:

| Surface                                   | Rule                                                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Full program on a remote server           | only with a matching identity; that is the server's consent, as in QSS                                                                     |
| `Input_Frame`, `getinputstate`, view `setproperty`s | full programs only (QSS `nogameaccess`)                                                                                          |
| `CSQC_Parse_StuffCmd`                     | full programs only; `//st` and `//sts` are parsed first and never reach it; what the program runs goes through `localcmd`'s gate             |
| `CSQC_InputEvent`                         | never Escape, the console or menu keys                                                                                                     |
| `setcursormode`                           | can release pointer lock, never take it                                                                                                    |
| `setkeybind` and other binding writes     | not ported; reading binds (`getkeybind`, `findkeysforcommand`) is                                                                           |
| File builtins (`fopen`, `buf_loadfile`, `search_begin`) | not in the client table until a stage needs them; then as `pr_files.ts`: reads from the search path, writes under `data/` in the settings store |
| `uri_get`, `sendpacket`                   | not ported                                                                                                                                 |
| Edicts, zone strings                      | capped (above); past the cap is a run error                                                                                                |
| Time                                      | each call is bounded by the runaway-loop limit                                                                                             |

A run error in the client program is `Host_Error`, as now, and `cl_nocsqc 1`
is the way out. URL parameters stay out of it: `cl_nocsqc` is not `URL_SAFE`
([multiplayer-security](../audit/multiplayer-security.md)).

## Testing

Headless (`deno task test`, programs built by `tests/support/synthetic_progs.js`
as `tests/core/client/csqc_test.js` does; CI has no QuakeC compiler and no
`.dat` is committed):

- Each builtin's arguments and results, and each entry point's arguments,
  return value and the engine's fallback when the program is absent or refused.
- `renderscene` with a stub `Renderer` (new in `tests/support/`; `csqc_test.js`
  sets `clState.clRenderer` to an empty object today): the
  `rRefdef` it computes for given properties, the entities `addentities` puts in
  `visedicts` for each mask, `predraw`'s skip, one `endFrame` per frame, and the
  engine's HUD and crosshair skipped unless asked for.
- The identity: hash values against QSS's for the same bytes (a fixture
  computed once by QSS's algorithm), match, mismatch and demo.
- Client edicts: spawn, link, trace and free in the client VM while a server
  runs on the page, and the server's bench checksums unchanged.
- CSQC entities: a server with a synthetic progs whose `SendEntity` writes
  bytes, a loopback client, the bytes arriving, flags resent after a dropped
  datagram, a client without a program skipping sized updates, and a read past
  the end failing.
- Allocation: a frame loop over `UpdateView` and `addentities` that checks the
  pools' counts do not grow.
- `deno task netplay` scripts for CSQC entities under loss, once stage 6 lands.

Browser (`icaro-browser-check` skill):

- AD with stages 1 to 3: its HUD over the engine's scene, on WebGPU and WebGL2,
  `+showscores`, the intermission, the loading plaque, `cl_nocsqc 1` falling
  back, and AD's custom HUD styles once its `csqcping` reaches the server.
- Copper unchanged.
- Pointer lock and `setcursormode`, touch controls with a full program, and the
  frame time on a low-end profile.

Real data (AD, Copper) can't be in CI; their checks are manual, listed in each
PR's **Not verified**.

## Plan of PRs

Each lands on its own and leaves the engine working: a stage's builtins stay
`PF_Fixme` until its PR.

| #   | PR                                                                                                                                                                         | Size | Risk   | Needs |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------ | ----- |
| 0   | This design                                                                                                                                                                | S    | none   |       |
| 1   | Stage 1: the console and event hooks and their builtins; `+showscores`/`-showscores` offered to the program first (QSS `qcinterceptable`); `CSQC_InputEvent` for keys          | M    | low    |       |
| 2   | Hold the program's `cmd` lines until signon ends (deviation, below), which turns AD's custom HUDs on                                                                        | S    | low    |       |
| 3   | MD4 `Com_BlockChecksum`; `ICARO_REVISION` 9 with the identity in the hello; full or HUD-only at load; `CSQC_Init`'s first argument; `serverkey`'s `*csprogs` keys; `Parse_StuffCmd` | M    | medium (protocol revision) |  |
| 4   | Stage 3: `CSQC_UpdateView` with the engine's scene; `clearscene`, `addentities` (engine masks), `setproperty`, `getproperty`, `renderscene`, `project`, `unproject`; `drawworld` in `RenderFrame`. AD done | M | medium (render path; browser check) | 3 |
| 5   | `world.ts` state per VM (areanodes, world model), passed explicitly; no behaviour change; bench checksums unchanged                                                           | L    | high (server hot path) |  |
| 6   | Stage 4: client edicts, id's builtins for the client, client model precache, `addentity`, `drawmask`/`predraw`, stable `Entity` per edict, explicit `frame2`/`lerpfrac` in the alias path | L | high | 4, 5 |
| 7   | Stage 5: sound, particles, dynamic lights, temp-entity builtins and their entry points                                                                                       | M    | medium | 6     |
| 8   | Stage 6, server: `SendEntity`/`SendFlags`/`pvsflags`, per-client masks on the delta frames, `enablecsqc`; revision 9's sized svc 58                                          | L    | high   | 3     |
| 9   | Stage 6, client: `CSQC_Ent_Update`/`_Remove`, `Read*` builtins, sized and QSS-demo forms; `Parse_Event` and `sendevent`                                                      | M    | high   | 6, 8  |
| 10  | Stage 7: `Input_Frame`, `getinputstate`, `runstandardplayerphysics` on `pmove`, mouse events, `setcursormode`                                                                | M    | high (prediction) | 6 |
| 11  | Stage 8: 2D polygons, after the `Draw2D` port                                                                                                                              | M    | medium | Draw2D |

PR 5 is the one to start early: it is independent, mechanical and has the
widest reach. PRs 8 and 9 can wait for a mod that needs them; none in the data
folder does.

### Later, not planned here

- More than one `renderscene` a frame (viewports without clearing).
- FTE's 3D scene polygons, skeletal builtins (`skel_*`), `deltalisten`,
  `getentity` for engine entities.
- `csprogs.dat` built against FTE's or DarkPlaces' CSQC headers (another
  globals layout).
- Downloading a server's `csprogs.dat`.
- MenuQC (a third VM; QSS `cls.menu_qcvm`).

## Deviations from Quakespasm-Spiked

| Where                         | QSS                                          | Icaro                                                     | Why                                                        |
| ----------------------------- | -------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------- |
| Identity                      | `*csprogs` in the serverinfo string          | hash and size in the revision 9 hello                      | Icaro has no serverinfo string                             |
| svc 58 on Icaro's protocol    | unsized                                      | sized                                                     | clients without the program, and demos, can skip it        |
| `renderscene`                 | any number a frame                           | one                                                       | the renderer renders one view a frame                      |
| 2D order                      | GL order, 3D may cover 2D                    | 2D always above                                           | Canvas 2D overlay, until the `Draw2D` port                 |
| `addentity`                   | a temp entity per call                       | a stable `Entity` per edict                                | the renderer keeps state on the object                     |
| `visedicts`                   | grows                                        | fixed capacity                                            | Golden Rule #4                                             |
| Client edicts                 | `max_edicts` allocated at load               | grown in chunks                                           | memory on low-end devices                                  |
| `runstandardplayerphysics`    | its NetQuake-shaped pmove                    | QuakeWorld `pmove`                                         | the client's prediction is QW's                            |
| `InputEvent`                  | any key in game                              | never Escape, console or menu keys                        | a program must not trap the player                         |
| `cmd` from the program        | sent as it is queued                         | held until signon ends (PR 2, proposed)                    | AD's `csqcping` must survive `spawn`                       |
| Download                      | `csprogsvers/` cache, FTE downloads           | none                                                      | the server never sends code                                |

## Open for the maintainer

1. **PR 2.** Hold `cmd` lines a client program queues before signon ends and
   send them after `begin`, so AD's `csqcping` survives `Host_Spawn_f`. The
   alternative is to keep QSS's order and leave AD's custom HUDs refused (the
   player can type `cmd csqcping` after spawning, as now). Recommended: hold.
2. **Revision 9** for the identity and sized CSQC entities, rather than a
   required capability bit. Recommended: a revision, as revisions 2 to 8 were.
3. **MD4** as the hash, for QSS's values. The alternative is the CRC-16 Icaro
   already has (`src/core/common/crc.ts`, id's `crc.c`), simpler but weaker
   and a different `*csprogs` from QSS's.
   Recommended: MD4.

## Not verified

- AD's custom HUDs refused under QSS: read from QSS's source, not run.
- The survey's reachability is static; a function reached only through a field
  the program sets in unreached code is missed.
- No other CSQC mod was surveyed; the claims about FTE- and DarkPlaces-header
  programs come from FTE's source.
- The renderer's cost of `drawworld` false and of explicit lerping was not
  measured.
