# Full CSQC design (December 2026)

PRs 1 to 10 and 11 (Draw2D: #1024, #1027, #1029, #1038) have merged and the
rest are planned; status and open work: [quakec](../wiki/quakec.md). The
target is all of client-side QuakeC: every CSQC entry point, global, field and
builtin of Quakespasm-Spiked, with FTEQW's and DarkPlaces' where QSS lacks them,
each ported or given a stated reason (the [Coverage](#coverage) appendix). It
extends the built HUD set, [csqc-design](csqc-design-2026-12.md), whose rules
stay: the second VM is
switched in for each call, and a remote server's influence on the program's
outputs is gated. One rule changes: from PR 21 a server may send the client its
`csprogs.dat`, under the rules in [Downloading](#downloading-csprogsdat).

Reference, read at these commits:

| Short name | Repository                | Commit    | Files                                                                                                           |
| ---------- | ------------------------- | --------- | --------------------------------------------------------------------------------------------------------------- |
| QSS        | `Shpoike/Quakespasm`      | `4c0c55f` | `Quake/pr_ext.c`, `pr_cmds.c`, `pr_edict.c`, `host.c`, `host_cmd.c`, `cl_main.c`, `cl_parse.c`, `gl_screen.c`, `view.c`, `sbar.c`, `keys.c`, `in_sdl.c`, `sv_main.c`, `cmd.c`, `progs.h` |
| FTE        | `fte-team/fteqw`          | `f09ac7c` | `engine/client/pr_csqc.c`, `engine/client/cl_parse.c`                                                           |
| Ironwail   | `andrei-drexler/ironwail` | `3fa96fe` | the HUD set, as in csqc-design                                                                                  |
| DP         | `DarkPlacesEngine/darkplaces` | `6d754e4` | `dpdefs/csprogsdefs.qc`, `prvm_offsets.h`, `clvm_cmds.c`                                                     |

Quakespasm-Spiked is the reference for everything here; FTE where QSS has
nothing or only a stub (noted), and DarkPlaces for its own header's names and
numbers. Builtin numbers are QSS's `extensionbuiltins[]` "documented"
numbers and `pr_csqcbuiltins[]` for #1 to #99.

## Summary

- The scope is the whole client-side QuakeC surface of three engines: 34
  entry points, 151 globals, 100 fields and 614 builtins (QSS's, FTE's
  `pr_csqc.c` and DarkPlaces' `csprogsdefs.qc`, merged by number). The
  [Coverage](#coverage) appendix gives each one a PR, or `built`, or a reason:
  no client meaning (the reference engines' own client tables refuse it), a
  missing Web API, or a feature the maintainer decided against ([Decisions](#decisions) 4 and 5).
- 29 PRs. The first four are the client hooks, AD's `csqcping`, the csprogs
  identity, and `CSQC_UpdateView` with the engine's scene; Arcane Dimensions
  runs fully after PR 4. Then the core every CSQC mod leans on: the client's
  own world and entities, effects, CSQC entity networking, input and the common
  builtins. Then the rest of QSS's set and what QSS lacks: renderer work that lifts the Canvas 2D overlay's limits (2D on the
  GPU, several scenes a frame, 3D over 2D, render targets), polygons in 2D and
  3D, fonts, skeletons, `deltalisten`, downloading the server's program, binding
  writes, files, `uri_get`, `sendpacket`, programs built against FTE's or
  DarkPlaces' headers, and FTE's VM extensions.
- Arcane Dimensions and Copper are the test cases. AD's custom HUDs stay refused
  until its `cmd csqcping` reaches the server after `spawn`; QSS has the same
  order, so PR 2 holds a program's `cmd` lines until signon ends.
- A downloaded program is code from the server. It runs in the same VM, which
  has no `eval` and no DOM, and every builtin that leaves the VM takes its
  origin into account ([Security](#security)).
- Not in this plan: MenuQC, a third VM, is a follow-on project
  ([MenuQC](#menuqc-a-follow-on-project)). FTE's map editor, rigid-body physics,
  navmesh, shader scripts, QC debugger and Half-Life models are subsystems
  Icaro lacks; they are not planned until a mod needs one, and `js_run_script` is
  refused ([Decisions](#decisions) 4 and 5).
- Where Icaro differs from QSS: CSQC entity updates carry their length on
  `PROTOCOL_ICARO`; the identity travels in the hello, not a serverinfo string;
  client edicts get stable `Entity` objects rather than per-frame temporaries;
  `runstandardplayerphysics` runs QuakeWorld's `pmove`; and until PRs 11 and 13
  land, one scene a frame with 2D above it.

## Test cases: what real mods use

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
after `prespawn` is sent, and `hostSpawnF` then clears the player's fields.
QSS loads the program at the same point (`host.c`, just before writing
`prespawn`) and clears the fields the same way (`host_cmd.c Host_Spawn_f`), so
from its source AD's custom HUDs are refused there too (not run). PR 2 below
is the fix (Decision 1).

### Copper

Copper reaches only the HUD set (built), and `CSQC_Init`, `CSQC_DrawHud`,
`CSQC_DrawScores` and an empty `GameCommand`. Of the engine's globals it
declares `cltime`, `intermission` and `intermission_time`. Nothing in this
design changes it.

### Other mods

None other is in the data folder, so the scope comes from the engines instead
(next section). Both test programs are progs version 6 with the NetQuake header
CRC; programs built against FTE's or DarkPlaces' CSQC headers, or compiled to
version 7, are refused today with a message and load after PRs 27 and 28.

## Scope

### What is covered

The [Coverage](#coverage) appendix lists every CSQC symbol of the three
engines, merged into one row per builtin number (every engine's name for that
number on the row) and one row per name for entry points, globals, fields and
builtins reached by name (`= #0`). Each row says where it comes from and its
status. Counted by symbol:

| Status | Symbols | Meaning |
| --- | --- | --- |
| built | 89 | in the HUD set's table or globals today |
| base | 43 | id's own globals and fields (`globalvars_t`, `entvars_t`), which every program has |
| PR n | 656 | ported in that PR of the [plan](#plan-of-prs) |
| no client meaning | 50 | refused in QSS's and FTE's own client tables (`PF_Fixme`, `PF_NoCSQC`), or a feature Icaro lacks outright (FTE's package manager) |
| browser | 18 | needs a Web API that does not exist: Steam, rendering another origin's page into a texture (`gecko_*`), UDP or DNS (`netaddress_resolve`, `getextresponse`), gamepad LEDs and adaptive triggers |
| decided | 43 | FTE subsystems Icaro has none of, not planned until a mod needs one, and `js_run_script`, refused: [Decisions](#decisions) 4 and 5 |

Two rules of the merge:

- The VM dispatches on the number, so a row is a number. Where DarkPlaces names
  a number differently, the row carries both names. Most differences are only
  names (`cs_project` is `project`, #311). The ones whose arguments differ are
  PR 28's work: #8 `sound` (DP's seven-argument form), #305 (DP's
  `adddynamiclight` and `adddynamiclight2` against `dynamiclight_add`), #309
  (`getpropertyvec`), #326 (DP's `drawcolorcodedstring` against QSS's
  `drawstring`), #504 (`getentityvec`), #513 (DP's `crypto_uri_postbuf` against
  `uri_get`), and the `_tofield` variants of `findchain`. Of these only #326
  needed a dispatch by header, which is done. The others take the same
  leading arguments in every engine: #8 and #305 read the arguments they share
  (the rest are not used), #309 and #504 return a vector in the same global
  as a float, and #513's DarkPlaces form posts a string buffer, which Icaro
  has none of, so it is refused as it was. `findchain*` already take the
  optional chain field, and `findbox_tofield` is the same #566 as `findbox`,
  which now exists.
- QSS lists some builtins it does not implement: 24 rows commented out as
  `PF_FullCSQCOnly`, and `uri_get`, whose implementation is a stub ("stub." in
  `pr_ext.c`). Those are ported from FTE (`pr_bgcmd.c PF_uri_get`,
  `pr_csqc.c`), and the appendix marks QSS's stubs.

### Constants

The builtins take QSS's constants; FTE's extras come with the PR that gives
them meaning.

| Set | QSS (`pr_ext.c`, `progs.h`) | FTE extras (`pr_common.h`) | PR |
| --- | --- | --- | --- |
| `VF_*` view properties | 1 to 24 (`MIN`, `SIZE`, `VIEWPORT`, `FOV`, `ORIGIN`, `ANGLES`, `DRAWWORLD` 19, `DRAWENGINESBAR` 20, `DRAWCROSSHAIR` 21, `MINDIST`, `MAXDIST`), 33 to 36 (`CL_VIEWANGLES`), 200 to 209 (`PERSPECTIVE`, `DP_CLEARSCREEN`, `ACTIVESEAT`, `AFOV`, `SCREENVSIZE`, `SCREENPSIZE`, `VIEWENTITY`, `STATSENTITY`, `SCREENVOFFSET`, `RT_SOURCECOLOUR`) | 22 `CARTESIAN_ANGLES`; 210 to 219 render targets (`RT_DEPTH`, `RT_RIPPLE`, `RT_DESTCOLOUR0` to `7`); 220 to 225 (`ENVMAP`, `USERDATA`, `SKYROOM_CAMERA`, `PIXELPSCALE`, `PROJECTIONOFFSET`, `VRBASEORIENTATION`) | 4; render targets and `ENVMAP` 14; `SKYROOM_CAMERA` and `VRBASEORIENTATION` 13 |
| DarkPlaces `VF_*` | | 201 `DP_CLEARSCREEN`, 202 to 211 fog (`DP_FOG_*`), 400 `DP_MAINVIEW`, 401 `DP_MINFPS_QUALITY` | 28: 202 to 209 mean different things in FTE's and DP's headers, so the header CRC decides |
| `RF_*` render flags | `VIEWMODEL` 1, `EXTERNALMODEL` 2, `DEPTHHACK` 4, `ADDITIVE` 8, `USEAXIS` 16, `NOSHADOW` 32, `WEIRDFRAMETIMES` 64 | `NOAUTOADD` 128, `FIRSTPERSON` 1024 | 6 |
| `MASK_*` for `addentities` | `ENGINE` 1, `VIEWMODEL` 2 | | 4; program masks 6 |
| `CSIE_*` input events | `KEYDOWN` 0, `KEYUP` 1, `MOUSEDELTA` 2, `MOUSEABS` 3, `ACCELEROMETER` 4, `FOCUS` 5, `JOYAXIS` 6, `GYROSCOPE` 7 | `PASTE` 8 | keys 1; the rest 10; `PASTE` 26 |
| `RSES_*` (`deltalisten` flags) | | `NOLERP` 1, `NOROTATE` 2, `NOTRAILS` 4, `NOLIGHTS` 8 | 20 |

### Milestones

- **The HUD set** (built): `Init`, `Shutdown`, `DrawHud`, `DrawScores`, stats
  and the 2D builtins. Copper runs.
- **Arcane Dimensions** (PRs 1 to 4): hooks, `csqcping`, the identity, and
  `UpdateView` with the engine's scene.
- **The core** (PRs 5 to 10 and 15): client entities, effects, CSQC entity
  networking, input and prediction, and the builtins every program assumes.
  Most of QSS's set.
- **The rest** (PRs 11 to 14 and 16 to 29): the renderer work, the rest of
  QSS's set (2D polygons, binding writes, files, the server list, custom
  skins) and what FTE and DarkPlaces add.

Each PR's numbers stay `pfFixme` until it lands, so a program that calls one
stops with QuakeC's "unimplemented builtin" error, which `cl_nocsqc 1` gets
round, as today.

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
| `CSQC_Input_Frame`                              | `cl_input.c CL_SendMove`           | `cl_input.ts clSendMove`                                 |
| `CSQC_Ent_Update`, `_Remove`, `_Spawn`          | `cl_parse.c CLFTE_ParseCSQCEntitiesUpdate` | `cl_csqc_net.ts`, from `cl_parse.ts`, svc 58     |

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
- **Edicts.** The HUD set allocates the world edict only. PR 6 gives the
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
  areanodes and world model. PR 5 first moves that state into an object per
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
identity check passes (PR 3), as in QSS. Before each `UpdateView` the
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
  the hello: `ICARO_REVISION` 10 adds two longs after the capability sets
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
- A client without the server's program can fetch it from the server (PR 21,
  [Downloading](#downloading-csprogsdat)); until then it runs HUD-only, as
  today.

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
3. The view blend (`rPolyBlend`) when the world was drawn.
4. If `VF_DRAWENGINESBAR`, the game client's `drawHud()`; if
   `VF_DRAWCROSSHAIR`, `scrDrawCrosshair()`; neither during intermission. The
   call goes through `gameClientState.client` (`src/core/game/game_client.ts`),
   so `cl_csqc.ts` imports no game code.

`clearscene` (QSS `PF_cl_clearscene`) empties `visedicts`, clears the
program's dynamic lights, resets `viewprops` to the full canvas and runs
`vCalcRefdef` for the default origin and angles. `addentities(MASK_ENGINE)`
adds `cl.entities` with a model, except the player's own unless chase cam is
on; `MASK_VIEWMODEL` adds `cl.viewent`. That is `clRelinkEntities`'s output, so
PR 4 runs the client's relink and temp-entity update as today and lets
`addentities` choose from them.

Deviations until the renderer work lands, each because of how Icaro draws
today:

- **One scene a frame, until PR 13**, which draws each `renderscene` as it is
  called (below).
- **2D above the scene, until PR 13**, which flushes the 2D list at each
  `renderscene`: 2D drawn before it goes under it, as in QSS.

PR 4 as built (`cl_csqc_view.ts`; `view.ts`'s `vRenderScene`; `gl_rmain.ts`):

- The engine's list is `clRelinkEntities`'s output; `addentities(MASK_ENGINE)`
  keeps it, `clearscene` empties it, and the frame restores it afterwards.
  There is no `addentity` until PR 6, so a program's own entities are not
  drawn yet.
- `getproperty` returns `VF_ORIGIN` and `VF_ANGLES` in the return value (QSS
  also writes `PARM1`), and refuses them, with `VF_CL_VIEWANGLES`, to a
  program that is not full.
- With `VF_DRAWWORLD` 0 the world, its water and the sky room are skipped
  and the colour buffer is not cleared (as QSS's `R_Clear`). Particles are
  still drawn: Icaro's particle system has no per-view switch.
- The rectangle is in canvas pixels (`vrectScale` 1), so it does not move
  with a render-scale change.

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
  `currentpose`). PR 6 adds explicit `frame2` and `lerpfrac` fields used
  when a flag says so; the alias mesh path reads them instead of its history.
- `addentities(mask)` with `drawmask` walks the VM's edicts, calls `predraw`
  (skip on a true return or if freed), then `addentity`. No arrays: the walk is
  over the edict table and the output is `visedicts`.
- `visedicts` keeps its capacity (`MAX_VISEDICTS`); an `addentity` past it is
  dropped, where QSS grows the array.

### 2D builtins and polygons

The HUD set's drawing (`drawpic`, `drawsubpic`, `drawfill`, `drawstring`,
`drawcharacter`, clipping, `stringwidth`) is built and unchanged.

Polygons are FTE's (`pr_csqc.c PF_R_PolygonBegin(shader, flags, is2d)`):
- 2D when the third argument is true, or when `flags` has `DRAWFLAG_2D`
  (`1 << 2`); a DarkPlaces program's choice is guessed from its last call.
- `flags & 3` picks additive or modulated blending; `DRAWFLAG_TWOSIDED`
  (`0x400`) turns off culling.
- A 2D polygon is drawn at once.
- A 3D polygon joins the scene's triangle list, which `clearscene` empties, so
  it is drawn by the next `renderscene`.
- `R_EndPolygonRibbon` turns a line of vertices into a quad strip.

QSS has only the 2D form: `PF_R_PolygonBegin` makes a 3D polygon a run error
("scene polygons are not supported"). Icaro ports FTE's in PR 12, after PR 11:

- 2D polygons are textured triangle fans with per-vertex colour. Canvas 2D
  can't draw per-vertex colour, which is why they wait for 2D on the GPU.
- 3D polygons go into one preallocated dynamic `BufferGeometry` per blend mode,
  filled between `clearscene` and `renderscene` and drawn with the scene. Its
  capacity is fixed (QSS keeps 256 vertices for 2D; the 3D buffer holds 16384),
  and vertices past it are dropped with one warning.
- `addtrisoup_simple` takes a pointer to vertex structs, so it waits for PR 27.

PR 12 as built (`cl_csqc_poly.ts`, `draw2d.ts`, `scene_poly.ts`,
`gl_scenepoly.ts`):

- A 2D polygon is a triangle fan appended to the 2D list: a triangle is a quad
  whose fourth vertex repeats its third, so the list, its indices and the
  pass are unchanged. Each batch has a blend mode (`D2D_BLEND_*`, alpha,
  additive or modulate); the pass has a material a page and mode.
- A 3D polygon is triangles in `scenePolyList`, in runs of one picture, blend
  and culling (64 runs, 16384 vertices). `rDrawScenePolys` gives each run a
  mesh over the list's buffers, depth-tested and not written, after the
  entities and particles; the list is emptied by `clearscene` and the end of
  the frame. The pictures are the 2D pass's pages. A polygon is seen from its
  clockwise side, as Quake's faces are, unless `DRAWFLAG_TWOSIDED`.
- `R_EndPolygonRibbon` is 3D only (a ribbon begun as 2D draws nothing). Its
  width is the half width, in world units, as FTEQW's. It is drawn from both
  sides, since which face looks at the view depends on the line's direction.
- The 2D-or-3D guess of a DarkPlaces program waits for PR 28, which knows a
  program's header. Until then the third argument, else `DRAWFLAG_2D`.
- Texture coordinates are held to 0..1 (a picture is a rectangle of an atlas
  page); FTE repeats them. Two vertices are not a line, as FTE draws them.
- `drawline` takes its width in the program's pixels and draws that width
  across the line (FTEQW ignores it; DarkPlaces thickens along an axis).
  `drawrotpic_dp` follows DarkPlaces (`-angle`, the corner at `-org`), where
  FTEQW's #329 adds `org` and turns the other way.
- The optional `drawflag` of `drawpic`, `drawsubpic`, `drawfill`,
  `drawstring`, `drawrawstring` and `drawcharacter` is read only when the
  call has the argument, and, as FTEQW's `PF_SelectDPDrawFlag`, only additive
  is drawn.

PR 13 as built (`cl_csqc_view.ts`, `three_renderer.ts`, `gl_rmain.ts`,
`gl_draw2d.ts`):

- Each `renderscene` draws at once, as before; there is no pool of slots to
  hold a scene, because nothing of a scene outlives its call. `CSQC_MAX_SCENES`
  (4) caps the cost of a frame, and a fifth is dropped with one warning.
- `RenderFrame.viewsdrawn` tells the renderer how many views the frame has
  drawn. A view after the first finishes the one before it (the water warp and
  gamma pass, in that view's rectangle, as `endFrame` does for the last), keeps
  the canvas's colour and clears depth only, and lays the particles out for its
  camera without moving them.
- The 2D list is drawn and emptied at each `renderscene` (`rDraw2DFlush`), so
  2D drawn before a scene is under it and 2D drawn after is over it. In WebXR
  the HUD is one layer over the view, so nothing is flushed and only the
  first view is drawn.
- `VF_SKYROOM_CAMERA` (a vector, and optionally a spin axis and degrees) takes
  the place of the map's skyroom for the views until the next `clearscene`:
  the skyroom view is drawn from that place with the view's angles, turned by
  the spin (no parallax, as FTEQW's). It shows only where the main view sees
  sky, as the map's skyroom does, and the server's PVS does not know the
  place, so rooms outside it may be empty. It reads back as `'0 0 0'` when off.
- `VF_VRBASEORIENTATION` (angles, then origin) is where the headset's room is
  in the world: in WebXR the rig takes that origin and all three angles in
  place of the view's origin and yaw. It is kept until the program unloads (not
  reset by `clearscene`, as FTEQW's). FTEQW also takes the aim from the
  program (`in_vraim` 0); Icaro does not.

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

## Renderer work

Five PRs change the renderer for what CSQC asks of it. None changes how Quake
content looks without a program, and each gets a browser check on WebGPU and
WebGL2 and a low-end profile.

### 2D on the GPU (PR 11)

[engine-interfaces](engine-interfaces.md) decision 6 already plans the
`Draw2D` port "in Phase 3, with the client". PR 11 is that port, brought forward
because it removes the overlay's limits. The 2D builtins and the engine's own
HUD, menu and console append to one ordered command list, and the renderer
draws it into the same canvas:

- an orthographic pass;
- pics and the character set in a texture atlas, batched per texture and blend
  mode into preallocated vertex buffers;
- clip rectangles as scissor.

The Canvas 2D overlay goes. This is the riskiest PR outside the server: every
screen the player sees changes path. It needs a frame-time comparison on a
low-end device, because a Canvas 2D `drawImage` and a batched quad cost
differently.

### Several scenes a frame and 3D over 2D (PR 13)

With 2D in an ordered list, `renderscene` becomes a command in it too:

- Each call renders the scene for the current `viewprops` into its `VF_MIN` and
  `VF_SIZE` rectangle (three.js `setViewport` and `setScissor`, clearing depth
  only).
- 2D drawn after the call lands on top of it, and 2D drawn before it lands
  underneath, as in QSS.
- Each scene takes a slot from a fixed pool of four per frame, holding its
  refdef and `visedicts`. A fifth call in one frame is dropped with one warning.
- `VF_SKYROOM_CAMERA` renders the skyroom's view as one more scene, through the
  existing skyroom path (`gl_skychain.ts`).
- `VF_VRBASEORIENTATION` is applied to the WebXR view (`webxr.ts`) when a
  session is active, and is ignored otherwise.

### Render targets and images (PR 14)

FTE's render targets need a scene drawn into a texture that a later 2D or 3D
draw samples by name:

- `VF_RT_DESTCOLOUR0` to `7` and `VF_RT_DEPTH` name the targets a scene draws
  into.
- `VF_RT_SOURCECOLOUR` and `VF_RT_RIPPLE` name the textures a later draw reads.
- `VF_ENVMAP` and `precache_cubemap` are a cubemap target.

Each target is a three.js `RenderTarget` created at its first use, sized by
the 4-argument form of `setviewprop(VF_RT_DESTCOLOUR0, name, format, size)`
(FTEQW's; not by `VF_SIZE`), and kept until the program unloads. The pool is
capped at 8 targets of up to 2048 a side, and 4 views into targets a frame.

PR 14 as built:

- A target is a picture on a page with no texels (`D2DTexture.target`), found
  by name by `drawCachePicQC`, so `drawpic`, `drawsubpic` and scene polygons
  draw it. The renderer makes the GPU target when a view first draws into it
  or a draw first samples it, and drops it with the page.
- A view into a target draws the whole target with the view's fov and angles.
  It is no screen view (`viewsdrawn`, the 2D list, the gamma pass, the screen's
  tint and particle movement are left alone), clears colour on its first view
  of a target in a frame and depth on each, and draws no status bar. A
  polygon sampling the bound target is skipped.
- Deviations: 2D is not redirected into a target; the binding lasts one frame
  (FTEQW's stays); only `VF_RT_DESTCOLOUR0` is drawn into, and the other
  `VF_RT_*` and `VF_ENVMAP` are accepted and ignored (nothing samples a
  depth, ripple or cube map); a name never made binds nothing and its views
  are not drawn; WebXR draws no target views; the 2D pass re-encodes the
  target's colour to the bytes the canvas would have.

The other builtins in this PR:

- `r_uploadimage` uploads a program's pixels as a texture.
- `r_readimage` reads a texture's pixels back from the paks. It never reads a
  rendered target, which would cost a GPU readback.
- The custom-skin builtins (`setcustomskin`, `loadcustomskin`,
  `applycustomskin`, `releasecustomskin`) build per-entity skins, and
  `addentity_lighting` lights an entity with a light the program gives. They
  are a PR of their own, split from PR 14 (`cl_csqc_skin.ts`,
  `gl_csqcskin.ts`):
  - A skin is a text file or the program's text. `replace "" "image"` (the
    empty surface is the fallback, and a model here has one surface, so the
    first `replace` is used when there is none) draws an image of the paks in
    place of the model's skin, from the model's own skin until it has loaded;
    `q1upper` and `q1lower` colour the model's skin as a player's is, as
    `0xRRGGBB` (the nearest of Quake's colour rows) or a colour 0 to 13.
    `compose`, `geomset`, `meshgroup`, `qwskin`, `h2class` and the legacy
    `surface,shader` lines are read and ignored with one warning each.
  - The ids follow FTEQW's source: `loadcustomskin` returns a 1-based id the
    program owns; `applycustomskin` stores the id without a reference;
    `setcustomskin` with a file name keeps the skin loaded for good, and with
    only text the entity owns it until it is given another skin or freed.
    Ids are not reused while the program runs; at most 256 skins are held.
  - `addentity_lighting(e, dir, avg, range)` lights the entity with
    `avg + range / 2` a channel (1 is full light, as the shade of an
    overbright model is a half) in place of the light at its origin and the
    dynamic lights. The direction is not used.

### Fonts (PR 17)

`findfont` and `loadfont` (DarkPlaces' font system, also FTE's) load a TrueType
or OpenType file from the paks:

- The bytes are passed to the browser's `FontFace` API, never to a parser of
  Icaro's own.
- Each size is rasterised into an atlas page on a canvas.
- The `drawfont` global selects the font for `drawstring` and `stringwidth`.

A font that fails to load falls back to the character set, as in DarkPlaces.

PR 17 as built (`cl_csqc_font.ts`, `platform/browser/font_canvas.ts`):

- `loadfont(name, face, sizes, slot)` reads `face`, `face.ttf` or `face.otf`
  from the paks (a loose font is not served: the web servers' allowlist has no
  font extension, so a font ships in a pak) and gives it to `FontFace`.
  Calling it again with the same name, face and sizes keeps the loaded font.
  There are 32 slots of up to 16 sizes; `findfont` returns the slot, never
  FTE's slot plus one.
- Each glyph is drawn once, at the loaded size nearest the line's height, on a
  canvas and kept as a picture in the 2D atlas; `drawstring`'s size scales it.
  Until the file has loaded, and for a face that fails to, the character set
  is drawn. The face and its glyphs outlive the program (atlas space is never
  given back), so a program loaded again reuses them.
- `drawfont` is read as a float global when the program loads. Slot 0 is the
  character set.
- Deviations: the `scale=`, `outline=`, `blur=` and `voffset=` options and
  DarkPlaces' fontmap and system-font names are ignored; a character above 255
  draws as `?`; the `\1`/`\2` prefix is skipped, not drawn gold.

### Skeletal models (PRs 18 and 19)

FTE's `skel_*` builtins work on models with bones. In FTE that is IQM, MD5,
ZYM, DPM, PSK and Half-Life models (`com_mesh.c Mod_GetNumBones`). Icaro has
only MD5, and only as the rerelease's replacement for an `.mdl`
(`gl_md5.ts`). It skins each pose on the CPU once and caches it, which works
only because the poses are fixed.

PR 18 adds the two things a program-built pose needs:

- **GPU skinning**, as Ironwail's `r_alias.c` does: each model's poses sit in
  one static float texture (three texels a bone) and the vertex stage blends
  the two poses of a frame pair. It reverses `gl_md5.ts`'s CPU deviation for
  every MD5 model, so the rerelease models are its first test. (PR 19's
  program-built skeletons upload one pose per entity instead.) Shadows and the
  culling sphere keep the CPU path.
- **An IQM loader** (FTE `com_mesh.c Mod_LoadInterQuakeModel`), as that is the
  format CSQC mods ship. It is a binary format, so the reader checks every
  offset against the file size.

PR 19 adds the builtins:

- A skeleton object (`pr_skelobj.c skelobject_t`) is a model index, a type
  (relative or absolute) and a bone count. It holds 12 floats per bone, in one
  preallocated pool of `MAX_SKEL_OBJECTS` (1024) whose bone storage grows only
  when an object is created.
- An entity's `skeletonindex` makes the renderer take that skeleton's bones
  instead of the animation's (`cs_getframestate`), and `basebone` with the
  `baseframe` fields plays a second animation on the bones before it. The pose
  is copied when the program calls `addentity`, as skin matrices, so a
  skeleton deleted later does not change what was added.
- `getmodeleventidx`, `getnextmodelevent` and `processmodelevents` read an
  IQM's `FTE_EVENT` list. An IQM's frames are its animations, as in FTE.
- FTE's ragdoll builtins (`skel_ragupdate`, `skel_set_bone_world`) need its
  rigid-body physics, so they belong with Decision 5. `skel_mmap` and the
  `_ptr` builtins take pointers, so they wait for PR 27.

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
illegible in `PROTOCOL_ICARO`'s table before revision 11 (`cl_parse.ts
clReaderIcaro`), so revision 11 (PR 8) takes them without moving anything. In QSS's form the entity
number is a short, with `0x8000` for remove and `0x4000` for a third byte, and
the program's bytes follow with no length (`CLFTE_ParseCSQCEntitiesUpdate`
reads them by running `CSQC_Ent_Update`). A client that cannot run the
program (no program, `cl_nocsqc`, a different one, the headless host, an
agent) cannot skip them. So:

| Stream                                | Carries CSQC entities          | Form                                                                                                         |
| ------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| 15, 666, 999 (demos only)             | no                             | QSS sends them only with FTE's `PEXT2_REPLACEMENTDELTAS` or DP7                                              |
| 999 with FTE extensions (QSS demos)   | yes, if the demo's server had any | QSS's, unsized; read only with a loaded program, else `hostError` as now                                 |
| `PROTOCOL_ICARO`, revision 11            | yes, to clients that sent `enablecsqc` | each update has a short length after the entity number (deviation); the client goes on from the end of the update whatever the program read, and skips it when it has no program |

The length is FTE's "sized" form in spirit (`pr_csqc.c CSQC_ParseEntities`
takes `sized`), and lets a demo recorded with CSQC entities play back without
the program. The `Read*` builtins work only inside `CSQC_Ent_Update` and
`CSQC_Parse_Event` (a run error elsewhere). An update the program read short or
long is noted with `developer 1`, and the next entry starts at the end of the
update, as FTEQW's sized form does; a read past the end of the message is a bad
message (`msg_badread` in QSS).

`enablecsqc` is sent after `CSQC_Init` when the program is full (QSS
`host.c`). The capability is per client, which [protocol-design](protocol-design.md)
allows because CSQC entities go in each client's own datagram, never in the
shared signon buffers.

### Events and stats

- `CSQC_Parse_Event` runs on `svcfte_cgamepacket` (83; QSS `cl_parse.c`,
  which needs FTE's `PEXT1_CSQC` and ends the connection when the program has
  no `CSQC_Parse_Event`). The server's progs writes the number and its payload
  itself with `WriteByte`, so the message is unsized and can't be wrapped.
  From revision 11 the client reads it as QSS does; a mod that sends it to a
  client without a program breaks that client, as in QSS. `sendevent` (client
  to server, QSS `PF_cl_sendevent`) is `clcfte_qcrequest` (81): see
  [protocol-design](protocol-design.md).
- Stats are as in the HUD set (`//st`, `//sts`, `svc_updatestat`); nothing
  changes.

### Engine entities in the program (PR 20)

FTE's `deltalisten(model, func, flags)` (`pr_csqc.c PF_DeltaListen`) lets a
program take over drawing the engine's own network entities.

The program registers a function for a model name, or `"*"` for every model.
For each received packet-entities frame, `cl_ents.c CL_LinkPacketEntities`
calls the engine's `CSQC_DeltaStart`, then `CSQC_DeltaUpdate` for each entity
in entity-number order, then `CSQC_DeltaEnd` (all in `pr_csqc.c`; these are
engine functions, not QuakeC entry points):

1. For each entity whose model has a listener, a client edict mirrors it
   (`drawmask` `MASK_DELTA`), and the listener runs with `self` set to that
   edict and `isnew` as its argument.
2. A true return means the program draws the entity and the engine does not.
3. Entities that left the frame lose their mirror (`CSQC_Ent_Remove` if the
   program has it, else a free).

The `RSES_*` flags turn off interpolation, rotation and trails for the mirrored
entity.

Icaro's packet entities (`clParseSvcPacketentities`) come in frames already,
so the hook goes where `clRelinkEntities` takes each entity. The mirror edicts
come from the client edict table (PR 6). Only full programs may use it, as in
FTE (`csqc_nogameaccess`).

`getentity(entnum, field)` (`PF_getentity`) reads one engine entity's lerped
state (origin, angles, model, frame, effects and the like, by `GE_*` number)
and returns zero for a HUD-only program. DarkPlaces' `getentityvec` is the same
number.

## Input

- `CSQC_InputEvent(type, a, b, devid)`: keys as QSS's `CSQC_HandleKeyEvent`
  (only in `key_game`, or a key release); a true return swallows the key. Never
  offered: Escape, the console key and the menu's keys, so a program cannot trap
  the player. Mouse and touch events (`CSIE_MOUSEDELTA`, `CSIE_MOUSEABS`) come
  in PR 10 with `setcursormode`.
- `CSQC_Input_Frame` and `getinputstate` (`cl_input.c CL_SendMove`,
  `PF_cs_getinputstate`): the move is copied into the `input_*` globals, the
  program may change it, and it is copied back before `clSendMove`. Full
  programs only. `getinputstate(seq)` reads Icaro's own move history (the moves
  `clc_move` repeats, revision 5).
- `runstandardplayerphysics(e)` (`PF_cs_pmove`): the builtin runs the client's
  own prediction (`clPredictUsercmd`: NetQuake's player physics unless
  `cl_nqpmove` is 0, then QuakeWorld's `pmove`) on the edict's origin,
  velocity and `pmove_flags` with the current move, so a program's
  prediction matches the engine's own. Deviations from QSS's `PF_both_pmove`:
  the hull is the standard player's (the BSP hulls are fixed), and the
  program's own entities are not in the way.
- `setcursormode(1)` releases pointer lock and shows the cursor; it cannot
  take pointer lock back without a user gesture (the browser's rule), so
  `setcursormode(0)` asks on the next click. `setsensitivityscaler` scales
  mouse and gamepad look until the program changes it or the map ends
  (`pr_ext.c PF_cl_setsensitivity` sets `cl.csqc_sensitivity`, which
  `cl_main.c CL_ClearState` resets to 1).

## Downloading `csprogs.dat`

QSS never downloads a program (`host.c` loads a local `csprogsvers/<hash>.dat`,
then `csprogs.dat`). FTE does when `cl_download_csprogs` is set (default 1):
`cl_parse.c` enqueues `csprogsvers/<hash>.dat` from the server, and
`pr_csqc.c CSQC_ValidateMainCSProgs` checks its size and hash against
serverinfo.

Icaro ports FTE's behaviour over its own connection (PR 21, needs PR 3):

- **Protocol.** Revision 12 adds a client request (`ICARO_EXT_CSDOWNLOAD`) and a
  reliable chunked reply (`ICARO_EXT_CSPROGS`), both escapes (`svc_icaro_ext`, `clc_icaro_ext`). The reply
  carries the file the server hashed for the hello and nothing else: no path
  argument, no other file. The server already has it from its own search path,
  so a room serves only what it runs, and `server/Dockerfile` does not change.
- **Checks.** The size is at most 8 MB. The client hashes the received bytes
  and drops them unless the size and MD4 match the hello. The program loads
  only after signon completes, like a local one.
- **Cache.** The file goes into IndexedDB, keyed by its hash, in place of FTE's
  `csprogsvers/` folder. It never goes into a game directory or the search
  path. The cache keeps the 8 most recently used programs.
- **Cvar.** `cl_download_csprogs`, FTE's name, is a user setting that is never
  `URL_SAFE` and never settable by `stuffcmd`. Its default is 1 (Decision 6).
- **Origin.** A downloaded program is the server's code. The VM is the sandbox
  (no `eval`, no DOM, builtins only), and the builtins that reach outside the
  VM check the program's origin (next section).

## Programs built for other engines (PRs 27 and 28)

Icaro's VM ran only progs version 6 and id's opcodes 0 to 65 (`pr_comp.ts`)
until PR 27, which adds version 7 and FTE's opcodes (`pr_file.ts` refuses any
other version). Version 6 covers the test programs, but not what FTE's
compiler emits for its own targets:

- **PR 27: version 7 and FTE's opcodes, in both VMs.**
  - Version 7 (`PROG_EXTENDEDVERSION`, with 16- or 32-bit statements) is what
    fteqcc writes for FTE and QSS targets (`qclib/qccmain.c`), and
    `qclib/pr_edict.c` loads it.
  - The opcodes are integer arithmetic, conversions, pointer loads and stores
    (`OP_LOAD_P`, `OP_STOREP_*`, `OP_GLOBALADDRESS`), switch, bounds checks and
    the rest of `qclib/pr_comp.h`.
  - Server progs gain them too, so the server's bench checksums must not move
    for version 6 programs.
  - Pointer builtins come with it: `memalloc` and the rest of the `mem*` set,
    `addtrisoup_simple`, `skel_build_ptr`, `digest_ptr`.
  - So do FTE's VM features, which live in `qclib`: `fork`, `sleep` and `abort`
    (QC threads) and `addprogs` and `extern*` (several progs in one VM).
  - Every pointer is an offset into the VM's own memory, bounds-checked as
    `OP_STOREP_*` is now.
- **PR 28: FTE's and DarkPlaces' CSQC headers.**
  - FTE accepts header CRC 22390 (its own full CSQC header) and 52195
    (DarkPlaces'), as well as the simple-CSQC ones (`pr_csqc.c
    CSQC_CheckHeaderCrc`). QSS accepts only 5927.
  - The headers differ in where the system globals and fields sit, so the
    client VM finds every global and field it uses by name, as FTE does
    (`PR_FindGlobal`), and refuses a program only when one it needs is
    missing.
  - The numbers whose arguments differ between DarkPlaces and QSS/FTE (listed
    in [What is covered](#what-is-covered)) are dispatched by the header the
    program was built against.
  - So are DarkPlaces' `VF_*` 202 to 211, and its four-frame blending fields
    (`frame3`, `frame4`, `lerpfrac3`, `lerpfrac4`), which the alias path reads
    when present.
  - As built: only the client loader accepts these headers (the server still
    refuses them). Fields of the program that share a stock name and type move
    to the engine's `entvars` offsets and the rest shift up, as FTE's
    `QC_RegisterFieldVar` does; `self` and `time` are required, every other
    global the engine reads is optional and reads as a spare slot when
    missing. The header decides `VF_*` 201 to 211 (DarkPlaces' fog and
    `VF_CLEARSCREEN`), `VF_MAINVIEW` and `VF_MINFPS_QUALITY`, and #326
    (`drawcolorcodedstring`, with `^0` to `^9` and `^xRGB` codes). The
    renderer blends two poses, so four-frame blends draw the two heaviest
    frames. Not built: DarkPlaces' fog range, alpha and height (kept for
    `getproperty`, not drawn). The argument dispatch of #8, #305, #309, #504,
    #513 and the `findchain*_tofield` variants needed no code beyond
    `findbox` and the box fields of `getentity` (see Deviations).

### `addprogs` and `extern*`: a design note

Not built; this is what it would take, for whoever does it. `FTE_MULTIPROGS`
is #201 `externcall`, #202 `addprogs`, #203 `externvalue`, #204 `externset`
and #205 `externrefcall`, and it is the one VM feature of FTE that PR 27 left
out. FTEQW lists those five (and `instr`) for the name, and has cvars that
load extra programs by themselves.

**What FTE does** (`qclib`, `common/pr_bgcmd.c`):

- Each program keeps its own state (`pr_progstate[n]`: functions, statements,
  globals, strings), and `PR_SwitchProgs` makes one current. A call into
  another program switches to it and back on return. The programs share the
  entity fields by name (`QC_RegisterFieldVar`), and the string table and
  the memory pointers point into. Each has its own globals; the ones fteqcc
  marks with its `shared` keyword (a flag in the def, "copied over when
  progs changes") and the parameter slots are copied across the switch
  (`sharedvar_t`).
- A function value is `(progs << 24) | index`. `externcall(prnum, name, ...)`
  finds the function by name (`-1` is the current program, `-2` the first
  that has it, `0` the main one) and runs it with the arguments moved down
  two slots; a missing name runs `MissingFunc` of that program instead.
  `externrefcall(prnum, func, ...)` is the same with a function value.
  `externvalue(prnum, name)` returns a global by name (or a function number,
  or the global's address for a name with a `&`), `externset` writes one.
- `addprogs(name)` loads the file and returns its number. It is allowed only
  from `init(float prevprogs)`, which each program has called as it loads,
  while no entity exists; `initents()` runs once every field is known.

**What Icaro would need.** Of the two designs, per-program state (FTE's) is
the one to build; merging the second program's tables into the first's means
relocating every statement operand, and a constant without a def cannot be
relocated.

1. *Units in a VM.* `Qcvm` holds one program's tables. Make a unit the
   functions, statements, global arrays and string base, and the VM a list of
   units with a current one; unit 0 is today's. `prExecuteProgram` keeps the
   statement array, globals and function table in locals, so a call into
   another unit and the return from it must reload them. That is the hot path
   of the `qcvm` bench, so the single-unit loop must stay as fast (the
   checksums and the minimums are the check) and the unit switch can be a
   slower path taken only on an opcode whose callee is in another unit.
2. *Function values.* The index is an `int` that the VM looks up in
   `prFunctions`; give it the unit in the top byte, as FTE does, and decode
   it where `OP_CALL`, threads (`fork` saves a stack that must record each
   frame's unit) and `getfunction`-style builtins read it. A program that
   builds a function value from a global (an `ev_function` default) needs its
   unit's number added at load.
3. *Fields.* PR 28's `prRelocateFields` already maps a program's fields to
   the engine's by name. A second program's fields go through the same map,
   and a name no earlier program had is appended, which grows `entityfields`
   and so the edict size: that is only possible before the first edict
   exists, which is why FTE allows `addprogs` only in `init` and gives
   `initents`. So the loader has to finish its field table after the last
   `init`, and not in `prInstallProgs`.
4. *Globals.* Each unit has its own array. The engine's system globals
   (`self`, `time`, ...) are found by name in unit 0 (`prNamedGlobals`), and
   a call across units copies the parameter and return slots, and the
   globals the second unit shares by name with the first (every system
   global it declares), both ways, or the ones the defs flag `shared`
   (the open question below).
5. *Strings.* One table, with each unit's strings appended and its `string_t`
   defaults and statement constants shifted by its base. Appending needs the
   table not to be growing in temp strings at the time (`init` is such a
   time). Whether every `string_t` constant of a fteqcc program has a global
   def to relocate by has to be checked first on fteqcc's output: if not,
   the shift is a pass over the statements.
6. *The builtins.* `addprogs` reads the file through the engine's own file
   system, as `progs.dat` is loaded; on the client a second program is loaded
   by the same version and header checks as the first (PR 28), without the
   header's CRC being the profile's. `externvalue`, `externset` and `&name`
   use the pointer scheme (`pr_pointer.ts`), where a global's address is
   region 1.
7. *Where.* The client VM first: server progs are saved in games (a unit map
   would go in the save file, and `pr_save` would need it) and FTE's CSQC
   programs are what use this. The server VM can follow.

**Staging, each its own PR with a bench gate**: (a) units, `addprogs`,
`externvalue`, `externset` and the `init` and `initents` calls, with no
cross-unit calls; (b) `externcall`, `externrefcall`, unit-tagged function
values, threads and `MissingFunc`.

**Testing.** Tests need two small programs that call each other, which no
hand-built `progs.dat` in `tests/` is; build them with fteqcc into `$TMPDIR`
and read the dat from there when it exists, as the csqctest check did, and
write the `DDef`/`DFunction` arrays by hand for the unit tests of the switch
(a function in unit 1 that reads a shared global and returns).

**Open questions**: whether the server is wanted at all (FTE's server mods
use it more than CSQC does); whether fteqcc's output sets `DEF_SHARED` on the
globals that need it (it decides item 4); whether a unit is freed on a CSQC
restart or lives with the VM.

## Files, URIs, packets and bindings

Four PRs add builtins that reach outside the VM. Each does what its reference
does, within the rules below; [Security](#security) lists the rules by where
the program came from.

- **Files (PR 23).** QSS's file builtins (`fopen` and its family, `search_*`,
  `buf_loadfile`, `buf_writefile`) and FTE's (`fread`, `fwrite`, `fseek`,
  `fsize`, `fexists`, `fremove`, `frename`, `fcopy`, `rmtree`) follow the
  server's `pr_files.ts`: reads come from the search path, and writes go under
  `data/` in the settings store. A downloaded program reads the same paths but
  writes only under `data/csqc/<hash>/`, with a 4 MB quota.
  - The code is `server/pr_files.ts` (files, owned by the VM that opened them,
    and the folder rule: `clLoadCSProgsFrom` calls `csqcFilesSetDownloaded` with
    the program's hash for a downloaded program) and `server/pr_search.ts` (`search_*`,
    `whichpack`, `getgamedirinfo`). The server's VM still has only
    `fopen`, `fclose`, `fgets` and `fputs`.
  - A name is refused if it has `..`, a `.` or empty segment, a control
    character, `:`, `\` or a leading `/`; the store never decodes a name, so
    `%2e%2e` is only a name. `rmtree` removes stored files under a folder of
    `data/` (FTE's is a stub), and never all of it.
  - Deviations: files in the store are text, so appending keeps what is
    there (QSS truncates); `fread` and `fwrite` take a string-table offset as
    the pointer until PR 27; files have no modification time, so
    `search_getfilemtime` is the epoch; `whichpack` names the game directory and
    hides the pak, as QSS does (FTE's `WP_FULLPACKAGEPATH` shows it); a loose
    file on the Deno disk is not listed.
- **`uri_get` and `uri_post` (PR 24)** port FTE's `pr_bgcmd.c PF_uri_get`; QSS's
  is a stub.
  - The request is a `fetch` with `credentials: "omit"`,
    `redirect: "error"` and `referrerPolicy: "no-referrer"`.
  - At most 32 requests are pending (FTE's limit), and a reply over 1 MB is
    cut off.
  - The reply calls `URI_Get_Callback(id, code, body, length)` with 200 as
    0, as FTE does. It is queued until `csqcCanCall()` allows it (FTE queues
    it behind a timer too) and dropped if the map changed.
  - A program from the player's own files may fetch its own origin without
    asking. Any other origin needs the player's approval, given per origin and
    per program hash and kept for the session. The player gives it with the
    console command `csqc_uri_allow <origin>`, which no server can run; a
    refused request prints it.
  - A downloaded program needs approval for every origin, including the
    site's own: same-origin would let a server's code reach the site's own
    endpoints.
  - `pr_enable_uriget` (FTE's cvar, default 1) turns all of it off.
- **`sendpacket` (PR 25).** FTE's `PF_cl_SendPacket` sends an out-of-band UDP
  packet to any address, which a browser cannot do. Icaro's version:
  - It accepts only the address of the server the client is connected to.
  - It sends the payload as a client message on the game connection.
  - The server passes it to its progs' `SV_ParseConnectionlessPacket` hook if
    the progs has one, and drops it otherwise.
  - It is rate-limited to the connection's command rate: 10 a second with a
    burst of 10, on the client and again on the server.
  - Any other destination returns FTE's `NETERR_NOROUTE`.
  - Revision 13 carries it as `ICARO_EXT_PACKET` (`clc_icaro_ext`), at most
    1023 bytes, so a QC temp string holds it. The server passes the client's
    own address as the sender and the client's player as `self`.
- **Binding writes (PR 22).** `setkeybind`, `setbindmaps` and `getbindmaps`
  write to a bind layer that belongs to the program:
  - Lookups check that layer before the player's binds.
  - The layer is cleared when the program unloads.
  - It is never written to `config.cfg`, and `bindlist` shows it apart.
  - Escape, the console key and the menu keys can't be bound, as in
    `CSQC_InputEvent`: a key the player has on `toggleconsole`, `togglemenu`
    or `menu_main` keeps the player's bind, and `setkeybind` returns 0.
  - There are eight bind maps, as in Quakespasm-Spiked; a key looks up the two
    that `getbindmaps` names (0 and 1 at first), in order, then the player's.
    `getkeybind` reads the program's bind first in map 0, and only the
    program's own in the others. Modifiers are not supported.

## MenuQC: a follow-on project

MenuQC is a third QuakeC VM: QSS's `cls.menu_qcvm`, loading `menu.dat`, with
its own entry points (`m_init`, `m_toggle`, `m_draw`, `m_keydown`, `m_keyup`,
`m_consolecommand`, `Menu_InputEvent`, `progs.h QCEXTFUNCS_MENU`) and a
`PF_m_*` column in QSS's builtin table. It replaces the engine's menus, so it
touches Icaro's menu, launcher and settings UI rather than the game view.

It is not part of this plan. It reuses what this plan builds (the VM switch,
the 2D command list of PR 11, fonts, files, server-list builtins), so its own
design should come after PR 11. The server-list builtins (`*hostcache*`, PR 29)
are in this plan because QSS's client table has them.

## Security

The VM has no `eval` and no DOM; builtins are its only reach. Until PR 21 the
program is always code the player chose, from a game directory the client
mounted (the site's, or the player's own files). From PR 21 it may also be the
server's, downloaded. Every builtin that reaches outside the VM therefore takes
two things into account:

- **Where the server is.** The HUD set's rule (csqc-design) gates a program's
  outputs when the server is not the player's own (`clStuffTextIsLocal()`
  false, which includes demos).
- **Where the program came from.** A downloaded program always counts as remote,
  even when the server it came from is gone.

The HUD set's table stays (`localcmd` and `cvar_set` limited to `SERVER_OK`
and never saved, and `registercommand` capped and unable to replace a command).
These rows are added:

| Surface | Own program | Downloaded program |
| --- | --- | --- |
| Full CSQC on a remote server | only with a matching identity, the server's consent, as in QSS | always matches; it is the server's own |
| `Input_Frame`, `getinputstate`, view `setproperty`s, `deltalisten`, `getentity` | full programs only (QSS `nogameaccess`, FTE `csqc_nogameaccess`) | same |
| `CSQC_Parse_StuffCmd` | full only; `//st` and `//sts` never reach it; what it runs goes through `localcmd`'s gate | same, with the remote gate always on |
| `localcmd`, `cvar_set` | the HUD set's gate when the server is remote; as Ironwail on the player's own server | the remote gate always |
| `CSQC_InputEvent` | never Escape, the console or menu keys | same |
| `setcursormode` | can release pointer lock, never take it (the browser asks for a gesture) | same |
| Binding writes (PR 22) | the program's own layer, never saved, cleared at unload; not Escape, console or menu keys | same |
| File reads (PR 23) | the search path | same |
| File writes (PR 23) | under `data/` in the settings store, as `pr_files.ts` | only under `data/csqc/<hash>/`, 4 MB |
| `uri_get`, `uri_post` (PR 24) | own origin freely; other origins with the player's approval, per origin; never credentials, never redirects | every origin, the site's included, with approval |
| Console links (PR 26) | the program is told of a click and decides; the engine runs nothing from a link, and a console takes no typed line | same |
| `sendpacket` (PR 25) | only to the connected server, over the game connection, rate-limited | same |
| `setlocaluserinfo` (PR 26) | keys the player could `setinfo`; never `*` keys | also never `name`, colours, `team` or any key holding a password |
| `clipboard_set` (PR 26) | only inside an input event (the browser needs a user gesture) | same |
| `setwindowcaption` (PR 26) | `document.title`, capped at 64 characters, restored at unload | same |
| `js_run_script` | refused (Decision 4) | refused |
| VM version 7, pointers (PR 27) | every pointer an offset into the VM's own memory, bounds-checked | same |
| Downloading (PR 21) | | only the file the server hashed, at most 8 MB, checked against the hello, cached by hash outside the search path |
| Server list (PR 29) | `refreshhostcache` asks only the lobby the player already uses (`netLobbyServer`, which the player confirmed for a `?server=` link), at most once every 3 seconds; at most 256 rooms, 64 characters a string, no control characters; the `cname` is built by `netLobbyJoinURL`, never taken from the reply | same |
| Edicts, zone strings, skeletons, render targets, fonts | capped (above); past the cap is a run error or a dropped call | same |
| Time | each call is bounded by the runaway-loop limit | same |

A run error in the client program is `hostError`, as now, and `cl_nocsqc 1`
is the way out. URL parameters stay out of it: `cl_nocsqc` is not `URL_SAFE`
([multiplayer-security](../audit/multiplayer-security.md)).

PR 26 (`cl_csqc_info.ts`) keeps the userinfo builtins to what NetQuake has
(`name`, `topcolor`, `bottomcolor`, `rate` through the player's own commands;
a downloaded program sets none, and no program a `*` key). `CL_RotateMoves`
does nothing and returns 0 on an Icaro revision 9 stream, which turns the
moves for a teleport itself.

Its leftovers are three modules. `cl_csqc_con.ts` is `FTE_CSQC_ALTCONSOLES`
(`con_*`, `CSQC_ConsoleLink`): up to 16 named consoles of 1024 lines, drawn by
the program, scrolled by keys, the wheel or `con_input`, with `^[text\key\value^]`
links. A click on a link calls `CSQC_ConsoleLink(text, info)` in the program,
which decides; the engine never runs one. They take no typed line (FTEQW's
QC consoles take none either), and `""` is the main console, which a program
prints to but can't draw. `cl_csqc_loc.ts` is `getlocationname`: the map's
`locs/<name>.loc` (points or boxes), `someplace` without one. `cl_csqc_blob.ts`
is the four `*blob` builtins over text keys. `getplayerstat` answers for the
watched player only, and `setmousetarget`/`getmousetarget` are the cursor
(`setcursormode`). `CSIE_PASTE` is not built: FTEQW's own code for it in a
client program is commented out (its menu program's is live). `getextresponse`
answers the null string, as there are no out-of-band packets.
`FTE_INFOBLOBS` is not offered, since it needs a protocol extension.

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
- `deno task netplay` scripts for CSQC entities under loss, once PRs 8 and 9 land.
- Download: a server that sends a program, a client that caches it by hash,
  and bytes that fail the size or hash check being dropped; a request for any
  other file getting nothing.
- Origins: each row of the Security table for a program marked downloaded,
  including `uri_get` against a fake `fetch` and a file write outside
  `data/csqc/<hash>/`.
- VM version 7: a synthetic progs per new opcode group, pointer stores past the
  VM's memory failing, and version 6 programs' bench checksums unchanged.
- `deltalisten`: a loopback server's packet entities reaching a listener, and
  a true return keeping the engine from drawing the entity.

Browser (`icaro-browser-check` skill):

- AD with PRs 1 to 4: its HUD over the engine's scene, on WebGPU and WebGL2,
  `+showscores`, the intermission, the loading plaque, `cl_nocsqc 1` falling
  back, and AD's custom HUD styles once its `csqcping` reaches the server.
- Copper unchanged.
- Pointer lock and `setcursormode`, touch controls with a full program, and the
  frame time on a low-end profile.
- PRs 11, 13, 14, 17 and 18: every screen (HUD, menus, console, intermission)
  before and after, several scenes and render targets from a synthetic program,
  the rerelease's MD5 models under GPU skinning, and the frame time on a
  low-end profile.

Real data (AD, Copper) can't be in CI; their checks are manual, listed in each
PR's **Not verified**.

## Plan of PRs

Each lands on its own and leaves the engine working: a PR's builtins stay
`pfFixme` until it lands. The groups are the [milestones](#milestones). The
order within each follows the "Needs" column, not the number.

| #   | PR | Size | Risk | Needs |
| --- | --- | --- | --- | --- |
| 0   | This design | S | none | |
| 1   | The console and event hooks and their builtins (`ConsoleCommand`, `Parse_Print`, `Parse_CenterPrint`, `Parse_Damage`, `InputEvent` for keys, `print`, `cprint`, `serverkey`, `isdemo`, `isserver`, key names); `+showscores`/`-showscores` offered to the program first (QSS `qcinterceptable`) | M | low | |
| 2   | Hold the program's `cmd` lines until signon ends (deviation, below), which turns AD's custom HUDs on | S | low | |
| 3   | MD4 `Com_BlockChecksum`; `ICARO_REVISION` 10 with the identity in the hello; full or HUD-only at load; `CSQC_Init`'s first argument; `serverkey`'s `*csprogs` keys; `Parse_StuffCmd` | M | medium (protocol revision) | |
| 4   | `CSQC_UpdateView` and `UpdateViewLoading` with the engine's scene; `clearscene`, `addentities` (engine masks), `setproperty`/`getproperty` for QSS's `VF_*`, `renderscene`, `project`, `unproject`; `drawworld` in `RenderFrame`. Arcane Dimensions runs | M | medium (render path; browser check) | 3 |
| 5   | `world.ts` state per VM (areanodes, world model), passed explicitly; no behaviour change; bench checksums unchanged | L | high (server hot path) | |
| 6   | Client edicts and id's builtins for the client; client model precache; `addentity`, `drawmask`/`predraw`, `RF_*`; a stable `Entity` per edict; explicit `frame2`/`lerpfrac`; tags and attachments; client traces, `touchtriggers`, `pushmove`; entity-field reflection | L | high | 4, 5 |
| 7   | Effects and sound: `sound`, `pointsound`, particles and DarkPlaces' particle spawner, dynamic lights, decals, `te_*`, light styles; `Event_Sound` (`Parse_TempEntity` moved to PR 9) | L | medium | 6 |
| 8   | Server: `SendEntity`/`SendFlags`/`pvsflags`, per-client masks on the delta frames, `enablecsqc`; a revision's sized svc 58 | L | high | 3 |
| 9   | Client: `CSQC_Ent_Update`/`_Remove`/`_Spawn`, `Read*` builtins, sized and QSS-demo forms; `Parse_Event`, `svcfte_cgamepacket`, `CSQC_Parse_TempEntity` and `sendevent` | M | high | 6, 8 |
| 10  | Input and prediction: `Input_Frame`, `getinputstate`, `runstandardplayerphysics` on `pmove`, the `input_*` and `pmove_*` globals, mouse, gyroscope and axis events, cursor modes, `setsensitivityscaler`, gamepad rumble (Gamepad API `vibrationActuator`) | M | high (prediction) | 6 |
| 11  | 2D on the GPU: the `Draw2D` port of engine-interfaces decision 6; the Canvas 2D overlay goes | L | high (every screen; low-end profile) | |
| 12  | Polygons: FTE's 2D and 3D `R_BeginPolygon`, `R_EndPolygonRibbon`, `drawline`, rotated pics | M | medium | 4, 11 |
| 13  | Several `renderscene`s a frame, 3D over 2D, the skyroom camera, `VF_VRBASEORIENTATION` | M | high (render path) | 4, 11 |
| 14  | Render targets (`VF_RT_*`, `VF_ENVMAP`, `precache_cubemap`), `r_uploadimage`, `r_readimage`, custom skins | M | medium | 13 |
| 15  | Common builtins: the server's string, math, tokenizer, buffer and info builtins in the client table, plus FTE's hash tables, JSON, base64, digests, `callfunction` and `strtrim`. Left to other PRs: `buf_loadfile` and `buf_writefile` (23, files), `base64encode`, `base64decode` and `createbuffer` (27, they take pointers); never built: `gettimed` (a double), `cvars_haveunsaved` (no record of unsaved cvars), `strippedstringlen` and `decolorizedstring` (no engine has them) | M | low | |
| 16  | Audio streams: `queueaudio`, `getqueuedaudiotime` (an `AudioWorklet` queue), `setup_reverb` (a `ConvolverNode`); the data comes by pointer, which is a string-table offset until PR 27 | S | low | 7 |
| 17  | Fonts: `findfont`, `loadfont`, `drawfont` through `FontFace` | M | medium | 11 |
| 18  | GPU skinning (Ironwail's) for MD5, reversing `gl_md5.ts`'s CPU deviation; an IQM loader | L | high (renderer, binary parser) | |
| 19  | `skel_*`, `skeletonindex`, base-frame fields, model events | M | medium | 6, 18 |
| 20  | `deltalisten` and `getentity`: the engine's network entities in the program | M | medium | 6 |
| 21  | Downloading `csprogs.dat`: the next revision's `csdownload` and chunked reply, the IndexedDB cache, `cl_download_csprogs` | M | high (protocol; code from the server) | 3 |
| 22  | Binding writes into the program's own bind layer | S | low | 1 |
| 23  | Files: QSS's and FTE's file and search builtins on `pr_files.ts` rules, with the downloaded program's own folder | M | medium | |
| 24  | `uri_get`, `uri_post` and `URI_Get_Callback` over `fetch`, with the origin rules | M | medium (network from a program) | |
| 25  | `sendpacket` to the connected server, and the server's `SV_ParseConnectionlessPacket` hook | S | medium (protocol) | 3 |
| 26  | Player and server info and client extras: `PlayerInfoChanged`, `ServerInfoChanged`, `WorldLoaded`, `RendererRestarted`, `ConsoleLink`, `Parse_SetAngles`, `GameCommand`, userinfo builtins, `clipboard_set`, `setwindowcaption`, `con_*`, location names, `CSIE_PASTE` | M | low | 1 |
| 27  | Progs version 7 and FTE's opcodes in both VMs; pointer builtins; QC threads; several progs in one VM | L | high (both VMs' hot path) | |
| 28  | FTE- and DarkPlaces-header programs: header CRCs 22390 and 52195, globals and fields by name, DarkPlaces' numbers and `VF_*` | M | medium | 27 |
| 29  | Server-list builtins (`*hostcache*`) over the lobby's room list | S | low | 15 |

Where to start: PR 5 and PR 11 are independent of the rest, long and
risky, so start them early. PR 27 also stands alone. PRs 8 and 9 have no test
case in the data folder, so they need synthetic programs (Testing).

## Deviations from Quakespasm-Spiked

| Where                         | QSS                                          | Icaro                                                     | Why                                                        |
| ----------------------------- | -------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------- |
| Identity                      | `*csprogs` in the serverinfo string          | hash and size in the revision 10 hello                      | Icaro has no serverinfo string                             |
| svc 58 on Icaro's protocol    | unsized                                      | sized                                                     | clients without the program, and demos, can skip it        |
| Update budget                 | until the datagram is full                   | at most half of what the datagram has left, ahead of the packet entities; one larger than that is dropped with a warning (PR 8) | neither CSQC entities nor packet entities may starve the other |
| Acknowledgement               | one per snapshot, in the netchan             | a `clc_delta` per snapshot read since the last move, the newest eight (PR 8) | `clc_delta` is one byte and the client sends one move per frame |
| `disablecsqc`                 | removes are not sent                         | clears the masks without sending removes (PR 8)           | the client has no program to remove them from              |
| An update the program read short or long | FTEQW (sized) warns and skips; QSS has no length | the same as FTEQW (PR 9)                      | one program's bug must not lose the rest of the message    |
| A server entity whose client edict the program freed | QSS keeps its table entry     | new again at its next update, `CSQC_Ent_Spawn` again (PR 9) | as FTEQW's `remove` leaves it                  |
| `sendevent` types             | `s f v e i u` and the 64-bit and double ones  | `F`, `I` and `U` are a warning and nothing is sent (PR 9)  | this VM has no double or 64-bit values                     |
| `sendevent` before signon is over | sent as called                           | held and sent after `begin`, at most 32 (PR 9)            | as `cmd` (Decision 1)                                      |
| `ReadPicture` (FTE)           | reads the name and the picture's bytes, and precaches it | reads the name and skips the bytes; nothing is downloaded (PR 9) | the server has no `WritePicture` yet                  |
| Parent's PVS (`tag_entity`)   | an entity follows its parent's PVS           | an entity's own leafs only (PR 8)                         | the packet entities do the same                            |
| `renderscene`                 | any number a frame                           | four a frame, drawn as called (PR 13)                     | each view is a render of the world; the fifth is dropped   |
| 2D order                      | GL order, 3D may cover 2D                    | 2D before a `renderscene` is under it, after it is over (PR 13); not in WebXR | the 2D pass draws a list; a scene flushes it |
| `addentity`                   | a temp entity per call                       | a stable `Entity` per edict                                | the renderer keeps state on the object                     |
| `visedicts`                   | grows                                        | fixed capacity                                            | Golden Rule #4                                             |
| Client edicts                 | `max_edicts` allocated at load               | grown in chunks                                           | memory on low-end devices                                  |
| `runstandardplayerphysics`    | `PM_PlayerMove` with the hull of the entity's box | the client's prediction (`cl_nqpmove`) on the standard hull | the program's prediction matches the engine's; the hulls are fixed |
| `InputEvent`                  | any key in game                              | never Escape, console or menu keys                        | a program must not trap the player                         |
| `cmd` from the program        | sent as it is queued                         | held until signon ends (PR 2, Decision 1)                    | AD's `csqcping` must survive `spawn`                       |
| Download                      | none (FTE downloads to `csprogsvers/`)       | FTE's, over the game connection, cached by hash in IndexedDB (PR 21) | no file system; the cache stays outside the search path |
| `sendpacket` (FTE)            | out-of-band UDP to any address               | a client message to the connected server only (PR 25)     | browsers have no UDP; a program must not reach other hosts |
| `uri_get` (FTE; QSS stub)     | any URL                                      | `fetch` without credentials or redirects; other origins, or any for a downloaded program, need the player's approval (PR 24) | the page's origin carries the player's session |
| `setkeybind` (QSS)            | changes the player's binds                   | a bind layer of the program's own, never saved (PR 22)     | a program must not rebind the player's keys for good       |
| Polygons (FTE; QSS 2D only)   | 3D polygons in a dynamic scene list          | a fixed dynamic buffer; vertices past it dropped (PR 12)   | Golden Rule #4                                             |

## Decisions

The maintainer decided these on 2026-12-11, each as recommended.

1. **PR 2.** Hold `cmd` lines a client program queues before signon ends and
   send them after `begin`, so AD's `csqcping` survives `hostSpawnF`. The
   alternative is to keep QSS's order and leave AD's custom HUDs refused (the
   player can type `cmd csqcping` after spawning, as now). Decided: hold.
2. **Revisions 10 and 11** for the identity (revision 9 went to the teleport
   turn) and, with PR 8, sized CSQC entities, rather than a required
   capability bit. Decided: a revision, as revisions 2 to 8 were.
3. **MD4** as the hash, for QSS's values. The alternative is the CRC-16 Icaro
   already has (`src/core/common/crc.ts`, id's `crc.c`), simpler but weaker
   and a different `*csprogs` from QSS's.
   Decided: MD4.
4. **`js_run_script`** (FTE, web build only: `pr_bgcmd.c PF_js_run_script`
   runs a string as page JavaScript, with a FIXME about trusting the module).
   Decided: refuse, for any program. It would hand the page's own
   privileges, the player's session included, to a program, and from PR 21 to a
   server.
5. **FTE subsystems Icaro has none of.** Each would be a project of its own, and
   none is browser-blocked. Decided: not planned until a mod needs one:
   - the in-game map editor (`terrain_edit`, `brush_*`, `patch_*`,
     `CSQC_MapEntityEdited`);
   - ODE rigid-body physics (`physics_*`, the joint and damping fields,
     ragdolls);
   - the navmesh (`route_calculate`);
   - shader scripts (`shaderforname`, `remapshader`, `forceshader`,
     `CSQC_GenerateMaterial`);
   - the QC debugger (`breakpoint`, `setwatchpoint`);
   - Half-Life models (`bonecontrol*`, `subblend*`).
6. **`cl_download_csprogs`'s default.** FTE's is 1. Decided: 1, because the
   origin rules above bound what a downloaded program can do. The alternative
   is 0, with the launcher offering to turn it on when a room needs it.
7. **The order of the rest.** PRs 11 to 29 are ordered by dependency only.
   Decided: let a mod that needs one pull it forward.

## Not verified

- AD's custom HUDs refused under QSS: read from QSS's source, not run.
- The survey's reachability is static; a function reached only through a field
  the program sets in unreached code is missed.
- No other CSQC mod was surveyed; the claims about FTE- and DarkPlaces-header
  programs come from FTE's source.
- The renderer's cost of `drawworld` false and of explicit lerping was not
  measured.
- The coverage rows were classified by name and number. For builtins without a
  section in this design (most of PR 15's and PR 26's, and FTE's extras), the
  reference implementations were not read.
- Header and VM claims for PRs 27 and 28 come from FTE's `qclib` and
  `pr_csqc.c`; no FTE- or DarkPlaces-header program was loaded.
- The renderer PRs' costs (11, 13, 18) were not measured.

## Coverage

Every CSQC symbol of the three engines and its status. The table was made by a
script, not committed, that read:

- QSS's `progs.h` (`QCEXTFUNCS_*`, `QCEXTGLOBALS_*`, `QCEXTFIELDS_*`),
  `pr_cmds.c pr_csqcbuiltins[]` and the client column of `pr_ext.c
  extensionbuiltins[]` (rows with `PF_NoCSQC` left out, commented rows
  skipped);
- FTE's `pr_common.h` `csqcglobals` and `legacycsqcglobals`, `progdefs.h`
  `comextqcfields`, `csqcextfields`, `frame34fields` and
  `HALFLIFEMODEL_FIELDS`, and `pr_csqc.c BuiltinList[]`;
- DarkPlaces' `csprogsdefs.qc` and the client functions of `prvm_offsets.h`;
- Icaro's client and server builtin tables (`cl_csqc.ts csqcRows`,
  `pr_cmds.ts`), for `built` and for which server builtins PR 15 can share.

"From" names the engines that declare the symbol; "(stub)" marks QSS's
`uri_get`. A builtin row is a number, with every engine's name for it; where
the names on one row have different statuses, each is given. "base" is id's
own layout, present in every program.

### Entry points

| Name | From | Status |
| --- | --- | --- |
| `CSQC_ConsoleCommand` | QSS, FTE, DP | PR 1 |
| `CSQC_ConsoleLink` | FTE | PR 26 |
| `CSQC_DrawHud` | QSS, FTE, DP | built |
| `CSQC_DrawScores` | QSS, FTE, DP | built |
| `CSQC_Ent_Remove` | QSS, FTE, DP | PR 9 |
| `CSQC_Ent_Spawn` | FTE, DP | PR 9 |
| `CSQC_Ent_Update` | QSS, FTE, DP | PR 9 |
| `CSQC_Event` | DP | PR 9 |
| `CSQC_Event_Sound` | QSS, FTE, DP | PR 7 |
| `CSQC_GenerateMaterial` | FTE | Decision 5: FTE's shader scripts |
| `CSQC_Init` | QSS, FTE, DP | built |
| `CSQC_Input_Frame` | QSS, FTE | PR 10 |
| `CSQC_InputEvent` | QSS, FTE, DP | PR 1 |
| `CSQC_LoadResource` | FTE | no client meaning (commented out in FTE) |
| `CSQC_MapEntityEdited` | FTE | Decision 5: FTE's in-game map editor |
| `CSQC_Parse_CenterPrint` | QSS, FTE, DP | PR 1 |
| `CSQC_Parse_Damage` | QSS, FTE | PR 1 |
| `CSQC_Parse_Event` | QSS, FTE | PR 9 |
| `CSQC_Parse_Print` | QSS, FTE, DP | PR 1 |
| `CSQC_Parse_SetAngles` | FTE | PR 26 |
| `CSQC_Parse_StuffCmd` | QSS, FTE, DP | PR 3 |
| `CSQC_Parse_TempEntity` | QSS, FTE, DP | PR 9 |
| `CSQC_PlayerInfoChanged` | FTE | PR 26 |
| `CSQC_RendererRestarted` | FTE | PR 26 |
| `CSQC_ServerInfoChanged` | FTE | PR 26 |
| `CSQC_ServerSound` | FTE | PR 7 |
| `CSQC_Shutdown` | QSS, FTE, DP | built |
| `CSQC_UpdateView` | QSS, FTE, DP | PR 4 |
| `CSQC_UpdateViewLoading` | QSS, FTE | PR 4 |
| `CSQC_WorldLoaded` | FTE | PR 26 |
| `EndFrame` | QSS, FTE | PR 6 |
| `GameCommand` | QSS, FTE, DP | PR 26 |
| `StartFrame` | FTE | PR 6 |
| `URI_Get_Callback` | FTE, DP | PR 24 |

### Globals

| Name | From | Status |
| --- | --- | --- |
| `autocvar_vid_conheight` | FTE | PR 1 |
| `autocvar_vid_conwidth` | FTE | PR 1 |
| `clframetime` | QSS, FTE | built |
| `clientcommandframe` | QSS, FTE, DP | PR 4 |
| `cltime` | QSS, FTE | built |
| `coop` | FTE | built |
| `cycle_wrapped` | FTE | PR 6 |
| `deathmatch` | FTE | built |
| `dimension_default` | FTE | PR 6 |
| `drawfont` | DP | PR 17 |
| `frametime` | QSS, FTE, DP | built |
| `gamespeed` | FTE | PR 6 |
| `getlight_ambient` | DP | PR 6 |
| `getlight_diffuse` | DP | PR 6 |
| `getlight_dir` | DP | PR 6 |
| `gettaginfo_forward` | DP | PR 6 |
| `gettaginfo_name` | DP | PR 6 |
| `gettaginfo_offset` | DP | PR 6 |
| `gettaginfo_parent` | DP | PR 6 |
| `gettaginfo_right` | DP | PR 6 |
| `gettaginfo_up` | DP | PR 6 |
| `global_gravitydir` | FTE | PR 6 |
| `input_angles` | QSS, FTE, DP | PR 10 |
| `input_buttons` | QSS, FTE, DP | PR 10 |
| `input_clienttime` | FTE | PR 10 |
| `input_cursor_entitynumber` | QSS, FTE | PR 10 |
| `input_cursor_screen` | QSS, FTE | PR 10 |
| `input_cursor_trace_endpos` | QSS, FTE | PR 10 |
| `input_cursor_trace_start` | QSS, FTE | PR 10 |
| `input_head_angles` | FTE | PR 10 |
| `input_head_avelocity` | FTE | PR 10 |
| `input_head_origin` | FTE | PR 10 |
| `input_head_status` | FTE | PR 10 |
| `input_head_velocity` | FTE | PR 10 |
| `input_head_weapon` | FTE | PR 10 |
| `input_impulse` | QSS, FTE | PR 10 |
| `input_left_angles` | FTE | PR 10 |
| `input_left_avelocity` | FTE | PR 10 |
| `input_left_origin` | FTE | PR 10 |
| `input_left_status` | FTE | PR 10 |
| `input_left_velocity` | FTE | PR 10 |
| `input_left_weapon` | FTE | PR 10 |
| `input_lightlevel` | FTE | PR 10 |
| `input_movevalues` | QSS, FTE, DP | PR 10 |
| `input_right_angles` | FTE | PR 10 |
| `input_right_avelocity` | FTE | PR 10 |
| `input_right_origin` | FTE | PR 10 |
| `input_right_status` | FTE | PR 10 |
| `input_right_velocity` | FTE | PR 10 |
| `input_right_weapon` | FTE | PR 10 |
| `input_sequence` | QSS, FTE | PR 10 |
| `input_servertime` | QSS, FTE | PR 10 |
| `input_timelength` | QSS, FTE, DP | PR 10 |
| `input_weapon` | QSS, FTE | PR 10 |
| `intermission` | QSS, FTE, DP | built |
| `intermission_time` | QSS, FTE | built |
| `mapname` | DP | base (id's layout) |
| `maxclients` | QSS, FTE, DP | built |
| `movevar_accelerate` | DP | PR 10 |
| `movevar_airaccelerate` | DP | PR 10 |
| `movevar_entgravity` | DP | PR 10 |
| `movevar_friction` | DP | PR 10 |
| `movevar_gravity` | DP | PR 10 |
| `movevar_maxspeed` | DP | PR 10 |
| `movevar_spectatormaxspeed` | DP | PR 10 |
| `movevar_stopspeed` | DP | PR 10 |
| `movevar_wateraccelerate` | DP | PR 10 |
| `movevar_waterfriction` | DP | PR 10 |
| `numclientseats` | FTE | PR 10 |
| `other` | FTE, DP | base (id's layout) |
| `particle_airfriction` | DP | PR 7 |
| `particle_alpha` | DP | PR 7 |
| `particle_alphafade` | DP | PR 7 |
| `particle_angle` | DP | PR 7 |
| `particle_blendmode` | DP | PR 7 |
| `particle_bounce` | DP | PR 7 |
| `particle_color1` | DP | PR 7 |
| `particle_color2` | DP | PR 7 |
| `particle_delaycollision` | DP | PR 7 |
| `particle_delayspawn` | DP | PR 7 |
| `particle_gravity` | DP | PR 7 |
| `particle_liquidfriction` | DP | PR 7 |
| `particle_orientation` | DP | PR 7 |
| `particle_originjitter` | DP | PR 7 |
| `particle_qualityreduction` | DP | PR 7 |
| `particle_size` | DP | PR 7 |
| `particle_sizeincrease` | DP | PR 7 |
| `particle_spin` | DP | PR 7 |
| `particle_stainalpha` | DP | PR 7 |
| `particle_staincolor1` | DP | PR 7 |
| `particle_staincolor2` | DP | PR 7 |
| `particle_stainsize` | DP | PR 7 |
| `particle_staintex` | DP | PR 7 |
| `particle_stretch` | DP | PR 7 |
| `particle_tex` | DP | PR 7 |
| `particle_time` | DP | PR 7 |
| `particle_type` | DP | PR 7 |
| `particle_velocityjitter` | DP | PR 7 |
| `particles_alphamax` | DP | PR 7 |
| `particles_alphamin` | DP | PR 7 |
| `particles_colormax` | DP | PR 7 |
| `particles_colormin` | DP | PR 7 |
| `particles_fade` | DP | PR 7 |
| `physics_mode` | QSS, FTE | PR 6 |
| `player_localentnum` | QSS, FTE, DP | built |
| `player_localnum` | QSS, FTE, DP | built |
| `pmove_jump_held` | FTE | PR 10 |
| `pmove_maxs` | FTE, DP | PR 10 |
| `pmove_mins` | FTE, DP | PR 10 |
| `pmove_onground` | FTE | PR 10 |
| `pmove_org` | FTE, DP | PR 10 |
| `pmove_vel` | FTE, DP | PR 10 |
| `pmove_waterjumptime` | FTE | PR 10 |
| `self` | FTE, DP | base (id's layout) |
| `servercommandframe` | QSS, FTE, DP | PR 4 |
| `serverdeltatime` | FTE | PR 6 |
| `serverprevtime` | FTE | PR 6 |
| `servertime` | FTE | PR 6 |
| `time` | QSS, FTE, DP | built |
| `trace_allsolid` | FTE, DP | base (id's layout) |
| `trace_bone_id` | FTE | PR 6 |
| `trace_brush_faceid` | FTE | PR 6 |
| `trace_brush_id` | FTE | PR 6 |
| `trace_dphitcontents` | FTE, DP | PR 6 |
| `trace_dphitq3surfaceflags` | FTE, DP | PR 6 |
| `trace_dphittexturename` | FTE, DP | PR 6 |
| `trace_dpstartcontents` | FTE, DP | PR 6 |
| `trace_endcontentsf` | FTE | PR 6 |
| `trace_endcontentsi` | FTE | PR 6 |
| `trace_endpos` | FTE, DP | base (id's layout) |
| `trace_ent` | FTE, DP | base (id's layout) |
| `trace_fraction` | FTE, DP | base (id's layout) |
| `trace_inopen` | FTE, DP | base (id's layout) |
| `trace_inwater` | FTE, DP | base (id's layout) |
| `trace_networkentity` | FTE, DP | PR 6 |
| `trace_plane_dist` | FTE, DP | base (id's layout) |
| `trace_plane_normal` | FTE, DP | base (id's layout) |
| `trace_startsolid` | FTE, DP | base (id's layout) |
| `trace_surface_id` | FTE | PR 6 |
| `trace_surfaceflagsf` | FTE | PR 6 |
| `trace_surfaceflagsi` | FTE | PR 6 |
| `trace_surfacename` | FTE | PR 6 |
| `trace_triangle_id` | FTE | PR 6 |
| `transparent_offset` | DP | PR 28 |
| `v_forward` | FTE, DP | base (id's layout) |
| `v_right` | FTE, DP | base (id's layout) |
| `v_up` | FTE, DP | base (id's layout) |
| `view_angles` | QSS, FTE, DP | PR 4 |
| `view_punchangle` | DP | PR 4 |
| `view_punchvector` | DP | PR 4 |
| `world` | DP | base (id's layout) |

### Fields

| Name | From | Status |
| --- | --- | --- |
| `alpha` | QSS, FTE | PR 6 |
| `angles` | QSS, DP | base (id's layout) |
| `avelocity` | DP | base (id's layout) |
| `basebone` | FTE | PR 19 |
| `baseframe` | FTE | PR 19 |
| `baseframe1time` | FTE | PR 19 |
| `baseframe2` | FTE | PR 19 |
| `baseframe2time` | FTE | PR 19 |
| `baselerpfrac` | FTE | PR 19 |
| `basesubblend2frac` | FTE | Decision 5: FTE's Half-Life models |
| `basesubblendfrac` | FTE | Decision 5: FTE's Half-Life models |
| `blocked` | DP | base (id's layout) |
| `bonecontrol1` | FTE | Decision 5: FTE's Half-Life models |
| `bonecontrol2` | FTE | Decision 5: FTE's Half-Life models |
| `bonecontrol3` | FTE | Decision 5: FTE's Half-Life models |
| `bonecontrol4` | FTE | Decision 5: FTE's Half-Life models |
| `bonecontrol5` | FTE | Decision 5: FTE's Half-Life models |
| `bouncefactor` | FTE | PR 6 |
| `bouncestop` | FTE | PR 6 |
| `camera_transform` | FTE | PR 6 |
| `chain` | DP | base (id's layout) |
| `chainmoved` | FTE | PR 6 |
| `classname` | DP | base (id's layout) |
| `clipgroup` | DP | PR 6 |
| `color` | FTE | PR 6 |
| `colormap` | DP | base (id's layout) |
| `colormod` | QSS, FTE | PR 6 |
| `contentstransition` | FTE | PR 6 |
| `customphysics` | QSS, FTE | PR 6 |
| `damp_angular` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `damp_linear` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `dimension_hit` | FTE | PR 6 |
| `dimension_solid` | FTE | PR 6 |
| `dphitcontentsmask` | FTE, DP | PR 6 |
| `drawmask` | QSS, FTE, DP | PR 6 |
| `effects` | DP | base (id's layout) |
| `enemy` | DP | base (id's layout) |
| `entnum` | QSS, FTE, DP | PR 6 |
| `erp` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `fatness` | FTE | PR 6 |
| `flags` | DP | base (id's layout) |
| `forceshader` | FTE | Decision 5: FTE's shader scripts |
| `frame` | QSS, DP | base (id's layout) |
| `frame1time` | QSS, FTE, DP | PR 6 |
| `frame2` | QSS, FTE, DP | PR 6 |
| `frame2time` | QSS, FTE, DP | PR 6 |
| `frame3` | FTE, DP | PR 6 |
| `frame3time` | FTE, DP | PR 6 |
| `frame4` | FTE, DP | PR 6 |
| `frame4time` | FTE, DP | PR 6 |
| `friction` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `geomtype` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `glowmod` | FTE | PR 6 |
| `gravity` | QSS, FTE | PR 6 |
| `gravitydir` | FTE | PR 6 |
| `hitcontentsmask` | FTE | PR 6 |
| `hitcontentsmaski` | FTE | PR 6 |
| `hull` | FTE | PR 6 |
| `idealpitch` | FTE | base (id's layout) |
| `jointgroup` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `jointtype` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `lerpfrac` | QSS, FTE, DP | PR 6 |
| `lerpfrac3` | FTE, DP | PR 6 |
| `lerpfrac4` | FTE, DP | PR 6 |
| `light_lev` | FTE | PR 6 |
| `mass` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `max_angular` | FTE | Decision 5: FTE's ODE rigid-body physics |
| `model` | DP | base (id's layout) |
| `modelflags` | QSS, FTE | PR 6 |
| `modelindex` | DP | base (id's layout) |
| `modellight_ambient` | DP | PR 6 |
| `modellight_diffuse` | DP | PR 6 |
| `modellight_dir` | DP | PR 6 |
| `movechain` | FTE | PR 6 |
| `movetype` | DP | base (id's layout) |
| `netname` | DP | base (id's layout) |
| `nextthink` | DP | base (id's layout) |
| `oldorigin` | DP | base (id's layout) |
| `origin` | QSS, DP | base (id's layout) |
| `owner` | DP | base (id's layout) |
| `pflags` | FTE | PR 6 |
| `pitch_speed` | FTE | PR 6 |
| `pmove_flags` | QSS, FTE | PR 10 |
| `predraw` | QSS, FTE, DP | PR 6 |
| `punchangle` | FTE | base (id's layout) |
| `renderflags` | QSS, FTE | PR 6 |
| `scale` | QSS, FTE | PR 6 |
| `size` | DP | base (id's layout) |
| `skeletonindex` | FTE, DP | PR 19 |
| `skin` | QSS, DP | base (id's layout) |
| `solid` | DP | base (id's layout) |
| `style` | FTE | PR 6 |
| `subblend2frac` | FTE | Decision 5: FTE's Half-Life models |
| `subblendfrac` | FTE | Decision 5: FTE's Half-Life models |
| `tag_entity` | QSS, FTE | PR 6 |
| `tag_index` | QSS, FTE | PR 6 |
| `think` | DP | base (id's layout) |
| `touch` | DP | base (id's layout) |
| `use` | DP | base (id's layout) |
| `velocity` | DP | base (id's layout) |

### Builtins

| # | Names | From | Status |
| --- | --- | --- | --- |
| 1 | `makevectors` | QSS, FTE, DP | PR 6 |
| 2 | `setorigin` | QSS, FTE, DP | PR 6 |
| 3 | `setmodel` | QSS, FTE, DP | PR 6 |
| 4 | `setsize` | QSS, FTE, DP | PR 6 |
| 5 | `setabssize` | QSS | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 6 | `break`, `breakpoint`, `break_to_debugger` | QSS, FTE, DP | `break`: built; `breakpoint`: Decision 5: FTE's QC debugger |
| 7 | `random` | QSS, FTE, DP | built |
| 8 | `sound`, `sound7` | QSS, FTE, DP | PR 7; DarkPlaces' arguments: PR 28 |
| 9 | `normalize` | QSS, FTE, DP | built |
| 10 | `error` | QSS, FTE, DP | PR 1 |
| 11 | `objerror` | QSS, FTE, DP | PR 1 |
| 12 | `vlen` | QSS, FTE, DP | built |
| 13 | `vectoyaw` | QSS, FTE, DP | built |
| 14 | `spawn` | QSS, FTE, DP | PR 6 |
| 15 | `remove` | QSS, FTE, DP | PR 6 |
| 16 | `traceline` | QSS, FTE, DP | PR 6 |
| 17 | `checkclient` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 18 | `find` | QSS, FTE, DP | PR 6 |
| 19 | `precache_sound` | QSS, FTE, DP | PR 7 |
| 20 | `precache_model` | QSS, FTE, DP | PR 6 |
| 21 | `stuffcmd` | QSS, FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 22 | `findradius`, `findradius_tofield` | QSS, FTE, DP | PR 6 |
| 23 | `bprint` | QSS, FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 24 | `sprint` | QSS, FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 25 | `dprint` | QSS, FTE, DP | built |
| 26 | `ftos` | QSS, FTE, DP | built |
| 27 | `vtos` | QSS, FTE, DP | built |
| 28 | `coredump` | FTE, DP | PR 15 |
| 29 | `traceon` | FTE, DP | built |
| 30 | `traceoff` | FTE, DP | built |
| 31 | `eprint` | FTE, DP | PR 15 |
| 32 | `walkmove` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 34 | `droptofloor` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 35 | `lightstyle` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 36 | `rint` | FTE, DP | built |
| 37 | `floor` | FTE, DP | built |
| 38 | `ceil` | FTE, DP | built |
| 40 | `checkbottom` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 41 | `pointcontents` | FTE, DP | PR 6 |
| 43 | `fabs` | FTE, DP | built |
| 44 | `aim` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 45 | `cvar` | FTE, DP | built |
| 46 | `localcmd` | FTE, DP | built |
| 47 | `nextent` | FTE, DP | PR 6 |
| 48 | `particle` | FTE, DP | PR 7 |
| 49 | `changeyaw`, `ChangeYaw` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 51 | `vectoangles`, `vectoangles2` | QSS, FTE, DP | `vectoangles`: built; `vectoangles2`: PR 6 |
| 60 | `sin` | QSS, FTE, DP | built |
| 61 | `cos` | QSS, FTE, DP | built |
| 62 | `sqrt` | QSS, FTE, DP | built |
| 63 | `changepitch` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 64 | `tracetoss` | QSS, FTE, DP | PR 6 |
| 65 | `etos` | QSS, FTE, DP | built |
| 67 | `movetogoal` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 68 | `precache_file` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 69 | `makestatic` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 70 | `changelevel` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 72 | `cvar_set` | FTE, DP | built |
| 73 | `centerprint` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 74 | `ambientsound` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 75 | `precache_model2` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 76 | `precache_sound2` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 77 | `precache_file2` | FTE, DP | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 78 | `setspawnparms` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 79 | `logfrag` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 80 | `infokey` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 81 | `stof` | QSS, FTE, DP | built |
| 82 | `multicast` | FTE | no client meaning; built on the server with `MSG_MULTICAST` and a private datagram per client for its unreliable forms, as QSS |
| 90 | `tracebox` | QSS, FTE, DP | PR 6 |
| 91 | `randomvec` | QSS, FTE, DP | PR 15 |
| 92 | `getlight`, `getlight2` | QSS, FTE, DP | PR 6 |
| 93 | `registercvar` | QSS, FTE, DP | PR 15 |
| 94 | `min` | QSS, FTE, DP | built |
| 95 | `max` | QSS, FTE, DP | built |
| 96 | `bound` | QSS, FTE, DP | built |
| 97 | `pow` | QSS, FTE, DP | built |
| 98 | `findentity`, `findfloat` | QSS, FTE, DP | PR 6 |
| 99 | `checkextension` | QSS, FTE, DP | built; the client answers from `prClientQcextensions` (the server's list less `EXT_CSQC`/`EXT_CSQC_1`, and the client-only names, among them `EXT_CSQC` and `EXT_CSQC_1` with the client's own builtins); the server offers `EXT_CSQC` (`multicast`, `clientstat`) and `EXT_CSQC_1` (and `globalstat`) |
| 100 | `builtin_find` | QSS | PR 15 |
| 102 | `anglemod` | QSS, FTE | PR 6 |
| 110 | `fopen` | QSS, FTE, DP | PR 23 |
| 111 | `fclose` | QSS, FTE, DP | PR 23 |
| 112 | `fgets` | QSS, FTE, DP | PR 23 |
| 113 | `fputs` | QSS, FTE, DP | PR 23 |
| 114 | `strlen` | QSS, FTE, DP | built |
| 115 | `strcat` | QSS, FTE, DP | built |
| 116 | `substring` | QSS, FTE, DP | built |
| 117 | `stov` | QSS, FTE, DP | built |
| 118 | `strzone` | QSS, FTE, DP | built |
| 119 | `strunzone` | QSS, FTE, DP | built |
| 177 | `localsound` | QSS, FTE, DP | PR 7 |
| 200 | `getmodelindex` | FTE | PR 6 |
| 201 | `externcall` | FTE | PR 27 |
| 202 | `addprogs` | FTE | PR 27 |
| 203 | `externvalue` | FTE | PR 27 |
| 204 | `externset` | FTE | PR 27 |
| 205 | `externrefcall` | FTE | PR 27 |
| 206 | `instr` | FTE | PR 15 |
| 207 | `openportal` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 208 | `registertempent` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 209 | `customtempent` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 210 | `fork` | FTE | PR 27 |
| 211 | `abort` | FTE | PR 27 |
| 212 | `sleep` | FTE | PR 27 |
| 213 | `forceinfokey` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 214 | `chat` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 215 | `particle2` | FTE | PR 7 |
| 216 | `particle3` | FTE | PR 7 |
| 217 | `particle4` | FTE | PR 7 |
| 218 | `bitshift` | QSS, FTE, DP | PR 15 |
| 219 | `te_lightningblood` | QSS, FTE | PR 7 |
| 221 | `strstrofs` | QSS, FTE, DP | PR 15 |
| 222 | `str2chr` | QSS, FTE, DP | built |
| 223 | `chr2str` | QSS, FTE, DP | built |
| 224 | `strconv` | QSS, FTE, DP | built |
| 225 | `strpad` | QSS, FTE, DP | PR 15 |
| 226 | `infoadd` | QSS, FTE, DP | PR 15 |
| 227 | `infoget` | QSS, FTE, DP | PR 15 |
| 228 | `strcmp`, `strncmp` | QSS, FTE, DP | PR 15 |
| 229 | `strcasecmp` | QSS, FTE, DP | PR 15 |
| 230 | `strncasecmp` | QSS, FTE, DP | PR 15 |
| 231 | `calltimeofday` | FTE | PR 15 |
| 232 | `clientstat` | FTE | no client meaning; built on the server |
| 233 | `globalstat` | QSS, FTE | no client meaning; built on the server (FTE's CSQC table lists `runclientphys` here, which the client does not bind) |
| 234 | `rotatevectorsbytag` | FTE | PR 6 |
| 235 | `rotatevectorsbyangle` | FTE | PR 15 |
| 236 | `rotatevectorsbyvectors` | FTE | PR 15 |
| 237 | `skinforname` | FTE | PR 6 |
| 238 | `shaderforname` | FTE | Decision 5: FTE's shader scripts |
| 239 | `te_bloodqw` | QSS, FTE | PR 7 |
| 240 | `checkpvs` | QSS, FTE | PR 6 |
| 242 | `sendpacket` | FTE | PR 25 |
| 245 | `mod` | QSS, FTE | built |
| 250 | `sqlconnect` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 251 | `sqldisconnect` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 252 | `sqlopenquery` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 253 | `sqlclosequery` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 254 | `sqlreadfield` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 255 | `sqlerror` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 256 | `sqlescape` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 257 | `sqlversion` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 258 | `sqlreadfloat` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 259 | `stoi` | QSS, FTE | PR 15 |
| 260 | `itos` | QSS, FTE | PR 15 |
| 261 | `stoh` | QSS, FTE | PR 15 |
| 262 | `htos` | QSS, FTE | PR 15 |
| 263 | `skel_create` | FTE, DP | PR 19 |
| 264 | `skel_build` | FTE, DP | PR 19 |
| 265 | `skel_get_numbones` | FTE, DP | PR 19 |
| 266 | `skel_get_bonename` | FTE, DP | PR 19 |
| 267 | `skel_get_boneparent` | FTE, DP | PR 19 |
| 268 | `skel_find_bone` | FTE, DP | PR 19 |
| 269 | `skel_get_bonerel` | FTE, DP | PR 19 |
| 270 | `skel_get_boneabs` | FTE, DP | PR 19 |
| 271 | `skel_set_bone` | FTE, DP | PR 19 |
| 272 | `skel_premul_bone`, `skel_mul_bone` | FTE, DP | PR 19 |
| 273 | `skel_premul_bones`, `skel_mul_bones` | FTE, DP | PR 19 |
| 274 | `skel_copybones` | FTE, DP | PR 19 |
| 275 | `skel_delete` | FTE, DP | PR 19 |
| 276 | `frameforname` | QSS, FTE, DP | PR 6 |
| 277 | `frameduration` | QSS, FTE, DP | PR 6 |
| 278 | `terrain_edit` | FTE | Decision 5: FTE's in-game map editor |
| 279 | `touchtriggers` | QSS, FTE | PR 6 |
| 281 | `skel_ragupdate` | FTE | Decision 5: needs FTE's rigid-body physics |
| 282 | `skel_mmap` | FTE | PR 27 |
| 283 | `skel_set_bone_world` | FTE | Decision 5: needs FTE's rigid-body physics |
| 284 | `frametoname` | QSS, FTE | PR 6 |
| 285 | `skintoname` | FTE | PR 6 |
| 286 | `resourcestatus` | FTE | PR 6 |
| 287 | `hash_createtab` | FTE | PR 15 |
| 288 | `hash_destroytab` | FTE | PR 15 |
| 289 | `hash_add` | FTE | PR 15 |
| 290 | `hash_get` | FTE | PR 15 |
| 291 | `hash_delete` | FTE | PR 15 |
| 292 | `hash_getkey` | FTE | PR 15 |
| 293 | `hash_getcb` | FTE | PR 15 |
| 294 | `checkcommand` | QSS, FTE | built |
| 295 | `argescape` | FTE | PR 15 |
| 300 | `clearscene` | QSS, FTE, DP | PR 4 |
| 301 | `addentities` | QSS, FTE, DP | PR 4 |
| 302 | `addentity` | QSS, FTE, DP | PR 6 |
| 303 | `setproperty` | QSS, FTE, DP | PR 4 |
| 304 | `renderscene` | QSS, FTE, DP | PR 4 |
| 305 | `dynamiclight_add`, `adddynamiclight`, `adddynamiclight2` | QSS, FTE, DP | PR 7; DarkPlaces' arguments: PR 28 |
| 306 | `R_BeginPolygon` | QSS, FTE, DP | built |
| 307 | `R_PolygonVertex` | QSS, FTE, DP | built |
| 308 | `R_EndPolygon` | QSS, FTE, DP | built |
| 309 | `getproperty`, `getpropertyvec` | QSS, FTE, DP | PR 4; DarkPlaces' arguments: PR 28 |
| 310 | `unproject`, `cs_unproject` | QSS, FTE, DP | PR 4 |
| 311 | `project`, `cs_project` | QSS, FTE, DP | PR 4 |
| 315 | `drawline` | FTE, DP | built |
| 316 | `iscachedpic` | QSS, FTE, DP | built |
| 317 | `precache_pic`, `precache_cubemap` | QSS, FTE, DP | `precache_pic`: built; `precache_cubemap`: PR 14 |
| 318 | `drawgetimagesize`, `draw_getimagesize` | QSS, FTE, DP | built |
| 319 | `freepic` | FTE, DP | PR 1 |
| 320 | `drawcharacter` | QSS, FTE, DP | built |
| 321 | `drawrawstring` | QSS, FTE | built |
| 322 | `drawpic` | QSS, FTE, DP | built |
| 323 | `drawfill` | QSS, FTE, DP | built |
| 324 | `drawsetcliparea` | QSS, FTE, DP | built |
| 325 | `drawresetcliparea` | QSS, FTE, DP | built |
| 326 | `drawstring`, `drawcolorcodedstring`, `drawcolorcodedstring2` | QSS, FTE, DP | built; DarkPlaces' arguments: PR 28 |
| 327 | `stringwidth` | QSS, FTE | built |
| 328 | `drawsubpic` | QSS, FTE | built |
| 329 | `drawrotpic_dp` | FTE | built |
| 330 | `getstati` | QSS, FTE, DP | built |
| 331 | `getstatf` | QSS, FTE, DP | built |
| 332 | `getstats` | QSS, FTE, DP | built |
| 333 | `setmodelindex` | QSS, FTE, DP | PR 6 |
| 334 | `modelnameforindex` | QSS, FTE, DP | PR 6 |
| 335 | `particleeffectnum` | QSS, FTE, DP | PR 7 |
| 336 | `trailparticles`, `trailparticles_dp` | QSS, FTE, DP | PR 7 |
| 337 | `pointparticles` | QSS, FTE, DP | PR 7 |
| 338 | `cprint` | QSS, FTE | PR 1 |
| 339 | `print` | QSS, FTE, DP | PR 1 |
| 340 | `keynumtostring` | QSS, FTE, DP | PR 1 |
| 341 | `stringtokeynum` | QSS, FTE, DP | PR 1 |
| 342 | `getkeybind`, `getkeybind_bindmap` | QSS, FTE, DP | PR 1 |
| 343 | `setcursormode` | QSS, FTE, DP | PR 10 |
| 344 | `getmousepos` | FTE, DP | PR 10 |
| 345 | `getinputstate` | QSS, FTE, DP | PR 10 |
| 346 | `setsensitivityscaler`, `setsensitivityscale` | QSS, FTE, DP | PR 10 |
| 347 | `runstandardplayerphysics` | QSS, FTE, DP | PR 10 |
| 348 | `getplayerkeyvalue` | QSS, FTE, DP | built |
| 349 | `isdemo` | QSS, FTE, DP | PR 1 |
| 350 | `isserver` | QSS, FTE, DP | PR 1 |
| 351 | `SetListener` | QSS, FTE, DP | PR 7 |
| 352 | `registercommand` | QSS, FTE, DP | built |
| 353 | `wasfreed` | QSS, FTE, DP | PR 6 |
| 354 | `serverkey` | QSS, FTE, DP | PR 1 |
| 355 | `getentitytoken` | QSS, FTE | PR 6; bound in PR 30 (csqctest's `CSQC_WorldLoaded` calls it) |
| 356 | `findfont` | FTE | PR 17 |
| 357 | `loadfont` | FTE | PR 17 |
| 359 | `sendevent` | QSS, FTE | PR 9 |
| 360 | `readbyte`, `ReadByte` | QSS, FTE, DP | PR 9 |
| 361 | `readchar`, `ReadChar` | QSS, FTE, DP | PR 9 |
| 362 | `readshort`, `ReadShort` | QSS, FTE, DP | PR 9 |
| 363 | `readlong`, `ReadLong` | QSS, FTE, DP | PR 9 |
| 364 | `readcoord`, `ReadCoord` | QSS, FTE, DP | PR 9 |
| 365 | `readangle`, `ReadAngle` | QSS, FTE, DP | PR 9 |
| 366 | `readstring`, `ReadString` | QSS, FTE, DP | PR 9 |
| 367 | `readfloat`, `ReadFloat` | QSS, FTE, DP | PR 9 |
| 368 | `readentitynum` | QSS, FTE | PR 9 |
| 371 | `deltalisten` | FTE | PR 20 |
| 372 | `dynamiclight_get` | FTE | PR 7 |
| 373 | `dynamiclight_set` | FTE | PR 7 |
| 374 | `particleeffectquery` | FTE | PR 7 |
| 375 | `adddecal` | FTE | PR 7 |
| 376 | `setcustomskin` | FTE | PR 14 |
| 377 | `loadcustomskin` | FTE | PR 14 |
| 378 | `applycustomskin` | FTE | PR 14 |
| 379 | `releasecustomskin` | FTE | PR 14 |
| 384 | `memalloc` | FTE | PR 27 |
| 385 | `memfree` | FTE | PR 27 |
| 386 | `memcpy` | FTE | PR 27 |
| 387 | `memfill8` | FTE | PR 27 |
| 388 | `memgetval` | FTE | PR 27 |
| 389 | `memsetval` | FTE | PR 27 |
| 390 | `memptradd` | FTE | PR 27 |
| 391 | `con_getset` | FTE | PR 26 |
| 392 | `con_printf` | FTE | PR 26 |
| 393 | `con_draw` | FTE | PR 26 |
| 394 | `con_input` | FTE | PR 26 |
| 400 | `copyentity` | QSS, FTE, DP | PR 6 |
| 401 | `setcolor` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 402 | `findchain`, `findchain_tofield` | QSS, FTE, DP | PR 6 |
| 403 | `findchainfloat`, `findchainfloat_tofield` | QSS, FTE, DP | PR 6 |
| 404 | `effect` | QSS, FTE, DP | PR 7 |
| 405 | `te_blood` | QSS, FTE, DP | PR 7 |
| 406 | `te_bloodshower` | QSS, FTE, DP | PR 7 |
| 407 | `te_explosionrgb` | QSS, FTE, DP | PR 7 |
| 408 | `te_particlecube` | QSS, FTE, DP | PR 7 |
| 409 | `te_particlerain` | QSS, FTE, DP | PR 7 |
| 410 | `te_particlesnow` | QSS, FTE, DP | PR 7 |
| 411 | `te_spark` | QSS, FTE, DP | PR 7 |
| 412 | `te_gunshotquad` | QSS, FTE, DP | PR 7 |
| 413 | `te_spikequad` | QSS, FTE, DP | PR 7 |
| 414 | `te_superspikequad` | QSS, FTE, DP | PR 7 |
| 415 | `te_explosionquad` | QSS, FTE, DP | PR 7 |
| 416 | `te_smallflash` | QSS, FTE, DP | PR 7 |
| 417 | `te_customflash` | QSS, FTE, DP | PR 7 |
| 418 | `te_gunshot` | QSS, FTE, DP | PR 7 |
| 419 | `te_spike` | QSS, FTE, DP | PR 7 |
| 420 | `te_superspike` | QSS, FTE, DP | PR 7 |
| 421 | `te_explosion` | QSS, FTE, DP | PR 7 |
| 422 | `te_tarexplosion` | QSS, FTE, DP | PR 7 |
| 423 | `te_wizspike` | QSS, FTE, DP | PR 7 |
| 424 | `te_knightspike` | QSS, FTE, DP | PR 7 |
| 425 | `te_lavasplash` | QSS, FTE, DP | PR 7 |
| 426 | `te_teleport` | QSS, FTE, DP | PR 7 |
| 427 | `te_explosion2` | QSS, FTE, DP | PR 7 |
| 428 | `te_lightning1` | QSS, FTE, DP | PR 7 |
| 429 | `te_lightning2` | QSS, FTE, DP | PR 7 |
| 430 | `te_lightning3` | QSS, FTE, DP | PR 7 |
| 431 | `te_beam` | QSS, FTE, DP | PR 7 |
| 432 | `vectorvectors` | QSS, FTE, DP | built |
| 433 | `te_plasmaburn` | QSS, FTE, DP | PR 7 |
| 434 | `getsurfacenumpoints` | QSS, FTE, DP | PR 6 |
| 435 | `getsurfacepoint` | QSS, FTE, DP | PR 6 |
| 436 | `getsurfacenormal` | QSS, FTE, DP | PR 6 |
| 437 | `getsurfacetexture` | QSS, FTE, DP | PR 6 |
| 438 | `getsurfacenearpoint` | QSS, FTE, DP | PR 6 |
| 439 | `getsurfaceclippedpoint` | QSS, FTE, DP | PR 6 |
| 440 | `clientcommand` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 441 | `tokenize` | QSS, FTE, DP | built |
| 442 | `argv` | QSS, FTE, DP | built |
| 443 | `setattachment` | QSS, FTE, DP | PR 6 |
| 444 | `search_begin`, `search_packfile_begin` | QSS, FTE, DP | PR 23 |
| 445 | `search_end` | QSS, FTE, DP | PR 23 |
| 446 | `search_getsize` | QSS, FTE, DP | PR 23 |
| 447 | `search_getfilename` | QSS, FTE, DP | PR 23 |
| 448 | `cvar_string` | QSS, FTE, DP | PR 15 |
| 449 | `findflags` | QSS, FTE, DP | PR 6 |
| 450 | `findchainflags`, `findchainflags_tofield` | QSS, FTE, DP | PR 6 |
| 451 | `gettagindex` | FTE, DP | PR 6 |
| 452 | `gettaginfo` | FTE, DP | PR 6 |
| 453 | `dropclient` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 454 | `spawnclient` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 455 | `clienttype` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| 457 | `te_flamejet` | FTE, DP | PR 7 |
| 459 | `edict_num`, `entitybyindex` | QSS, FTE, DP | PR 6 |
| 460 | `buf_create` | QSS, FTE, DP | PR 15 |
| 461 | `buf_del` | QSS, FTE, DP | PR 15 |
| 462 | `buf_getsize` | QSS, FTE, DP | PR 15 |
| 463 | `buf_copy` | QSS, FTE, DP | PR 15 |
| 464 | `buf_sort` | QSS, FTE, DP | PR 15 |
| 465 | `buf_implode` | QSS, FTE, DP | PR 15 |
| 466 | `bufstr_get` | QSS, FTE, DP | PR 15 |
| 467 | `bufstr_set` | QSS, FTE, DP | PR 15 |
| 468 | `bufstr_add` | QSS, FTE, DP | PR 15 |
| 469 | `bufstr_free` | QSS, FTE, DP | PR 15 |
| 471 | `asin` | QSS, FTE, DP | built |
| 472 | `acos` | QSS, FTE, DP | built |
| 473 | `atan` | QSS, FTE, DP | built |
| 474 | `atan2` | QSS, FTE, DP | built |
| 475 | `tan` | QSS, FTE, DP | built |
| 476 | `strlennocol`, `strippedstringlen` | QSS, FTE, DP | PR 15 |
| 477 | `strdecolorize`, `decolorizedstring` | QSS, FTE, DP | PR 15 |
| 478 | `strftime` | QSS, FTE, DP | PR 15 |
| 479 | `tokenizebyseparator` | QSS, FTE, DP | PR 15 |
| 480 | `strtolower` | QSS, FTE, DP | PR 15 |
| 481 | `strtoupper` | QSS, FTE, DP | PR 15 |
| 482 | `cvar_defstring` | QSS, FTE, DP | PR 15 |
| 483 | `pointsound` | QSS, FTE, DP | PR 7 |
| 484 | `strreplace` | QSS, FTE, DP | PR 15 |
| 485 | `strireplace` | QSS, FTE, DP | PR 15 |
| 486 | `getsurfacepointattribute` | QSS, FTE, DP | PR 6 |
| 487 | `gecko_create` | FTE | browser: a page can't render another origin's page into a texture |
| 488 | `gecko_destroy` | FTE | browser: a page can't render another origin's page into a texture |
| 489 | `gecko_navigate` | FTE | browser: a page can't render another origin's page into a texture |
| 490 | `gecko_keyevent` | FTE | browser: a page can't render another origin's page into a texture |
| 491 | `gecko_mousemove` | FTE | browser: a page can't render another origin's page into a texture |
| 492 | `gecko_resize` | FTE | browser: a page can't render another origin's page into a texture |
| 493 | `gecko_get_texture_extent` | FTE | browser: a page can't render another origin's page into a texture |
| 494 | `crc16` | QSS, FTE, DP | PR 15 |
| 495 | `cvar_type` | QSS, FTE, DP | PR 15 |
| 496 | `numentityfields` | QSS, FTE, DP | PR 6 |
| 497 | `entityfieldname` | QSS, FTE, DP | PR 6 |
| 498 | `entityfieldtype` | QSS, FTE, DP | PR 6 |
| 499 | `getentityfieldstring` | QSS, FTE, DP | PR 6 |
| 500 | `putentityfieldstring` | QSS, FTE, DP | PR 6 |
| 501 | `ReadPicture` | FTE, DP | PR 9 |
| 502 | `boxparticles` | FTE, DP | PR 7 |
| 503 | `whichpack` | QSS, FTE, DP | PR 23 |
| 504 | `getentity`, `getentityvec` | QSS, FTE, DP | PR 20; DarkPlaces' arguments: PR 28 |
| 510 | `uri_escape` | QSS, FTE, DP | PR 15 |
| 511 | `uri_unescape` | QSS, FTE, DP | PR 15 |
| 512 | `num_for_edict` | QSS, FTE, DP | PR 6 |
| 513 | `uri_get`, `uri_post`, `crypto_uri_postbuf` | QSS, FTE, DP | PR 24; DarkPlaces' arguments: PR 28 |
| 514 | `tokenize_console` | QSS, FTE, DP | built |
| 515 | `argv_start_index` | QSS, FTE, DP | PR 15 |
| 516 | `argv_end_index` | QSS, FTE, DP | PR 15 |
| 517 | `buf_cvarlist` | QSS, FTE | PR 15 |
| 518 | `cvar_description` | QSS, FTE | PR 15 |
| 519 | `gettime`, `gettimef` | QSS, FTE, DP | PR 15 |
| 520 | `keynumtostring_omgwtf` | FTE | PR 1 |
| 521 | `findkeysforcommand` | QSS, FTE, DP | PR 1 |
| 522 | `initparticlespawner` | DP | PR 7 |
| 523 | `resetparticle` | DP | PR 7 |
| 524 | `particletheme` | DP | PR 7 |
| 525 | `particlethemesave`, `particlethemeupdate` | DP | PR 7 |
| 526 | `particlethemefree` | DP | PR 7 |
| 527 | `quickparticle`, `spawnparticle` | DP | PR 7 |
| 528 | `delayedparticle`, `quickdelayedparticle` | DP | PR 7 |
| 529 | `loadfromdata` | FTE, DP | PR 6 |
| 530 | `loadfromfile` | FTE, DP | PR 6 |
| 531 | `setpause` | FTE, DP | PR 1 |
| 532 | `log` | QSS, FTE | PR 15 |
| 533 | `getsoundtime` | FTE, DP | PR 7 |
| 534 | `soundlength` | QSS, FTE, DP | PR 7 |
| 535 | `buf_loadfile` | QSS, FTE | PR 23 |
| 536 | `buf_writefile` | QSS, FTE | PR 23 |
| 537 | `bufstr_find` | FTE | PR 15 |
| 540 | `physics_enable` | FTE | Decision 5: FTE's ODE rigid-body physics |
| 541 | `physics_addforce` | FTE | Decision 5: FTE's ODE rigid-body physics |
| 542 | `physics_addtorque` | FTE | Decision 5: FTE's ODE rigid-body physics |
| 566 | `findbox`, `findbox_tofield` | DP, FTE | PR 28 follow-up |
| 567 | `nudgeoutofsolid` | DP | PR 6 |
| 603 | `setmousetarget` | FTE | PR 26 |
| 604 | `getmousetarget` | FTE | PR 26 |
| 605 | `callfunction` | QSS, FTE, DP | PR 15 |
| 606 | `writetofile` | QSS, FTE, DP | PR 6 |
| 607 | `isfunction` | QSS, FTE, DP | PR 15 |
| 608 | `getresolution` | QSS, FTE | PR 15 |
| 609 | `keynumtostring_menu` | FTE | PR 1 |
| 610 | `findkeysforcommand_menu` | FTE | PR 1 |
| 611 | `gethostcachevalue` | QSS, FTE | PR 29 |
| 612 | `gethostcachestring` | QSS, FTE | PR 29 |
| 613 | `parseentitydata` | QSS, FTE, DP | PR 6 |
| 614 | `stringtokeynum_menu` | FTE | PR 1 |
| 615 | `resethostcachemasks` | QSS, FTE | PR 29 |
| 616 | `sethostcachemaskstring` | QSS, FTE | PR 29 |
| 617 | `sethostcachemasknumber` | QSS, FTE | PR 29 |
| 618 | `resorthostcache` | QSS, FTE | PR 29 |
| 619 | `sethostcachesort` | QSS, FTE | PR 29 |
| 620 | `refreshhostcache` | QSS, FTE | PR 29 |
| 621 | `gethostcachenumber` | QSS, FTE | PR 29 |
| 622 | `gethostcacheindexforkey` | QSS, FTE | PR 29 |
| 623 | `addwantedhostcachekey` | QSS, FTE | PR 29 |
| 624 | `getextresponse` | FTE | PR 26 (answers the null string: the browser has no UDP or DNS API, so no out-of-band packets) |
| 625 | `netaddress_resolve` | FTE | browser: no UDP or DNS API, so no out-of-band packets |
| 626 | `getgamedirinfo` | QSS, FTE | PR 23 |
| 627 | `sprintf` | QSS, FTE, DP | built |
| 628 | `getsurfacenumtriangles` | QSS, FTE, DP | PR 6 |
| 629 | `getsurfacetriangle` | QSS, FTE, DP | PR 6 |
| 630 | `setkeybind`, `setkeybind_bindmap` | QSS, FTE, DP | PR 22 |
| 631 | `getbindmaps` | QSS, FTE, DP | PR 22 |
| 632 | `setbindmaps` | QSS, FTE, DP | PR 22 |
| 638 | `CL_RotateMoves` | FTE | PR 26 |
| 639 | `digest_hex` | QSS, FTE, DP | PR 15 |
| 640 | `V_CalcRefdef` | FTE, DP | PR 4 |
| 650 | `fcopy` | FTE | PR 23 |
| 651 | `frename` | FTE | PR 23 |
| 652 | `fremove` | FTE | PR 23 |
| 653 | `fexists` | FTE | PR 23 |
| 654 | `rmtree` | FTE | PR 23 |
| 730 | `stachievement_unlock` | FTE | browser: no Steam client or API |
| 731 | `stachievement_query` | FTE | browser: no Steam client or API |
| 732 | `ststat_setvalue` | FTE | browser: no Steam client or API |
| 733 | `ststat_increment` | FTE | browser: no Steam client or API |
| 734 | `ststat_query` | FTE | browser: no Steam client or API |
| 735 | `stachievement_register` | FTE | browser: no Steam client or API |
| 736 | `ststat_register` | FTE | browser: no Steam client or API |
| 740 | `controller_query` | FTE | PR 10 |
| 741 | `controller_rumble` | FTE | PR 10 |
| 742 | `controller_rumbletriggers` | FTE | PR 10 |
| by name | `addentity_lighting` | FTE | PR 14 |
| by name | `addtrisoup_simple` | FTE | PR 27 |
| by name | `anglesub` | FTE | PR 6 |
| by name | `argc` | QSS, FTE | built |
| by name | `base64decode` | FTE | PR 15 |
| by name | `base64encode` | FTE | PR 15 |
| by name | `brush_calcfacepoints` | FTE | Decision 5: FTE's in-game map editor |
| by name | `brush_create` | FTE | Decision 5: FTE's in-game map editor |
| by name | `brush_delete` | FTE | Decision 5: FTE's in-game map editor |
| by name | `brush_findinvolume` | FTE | Decision 5: FTE's in-game map editor |
| by name | `brush_get` | FTE | Decision 5: FTE's in-game map editor |
| by name | `brush_getfacepoints` | FTE | Decision 5: FTE's in-game map editor |
| by name | `brush_selected` | FTE | Decision 5: FTE's in-game map editor |
| by name | `checkbuiltin` | QSS, FTE | PR 15 |
| by name | `clipboard_set` | FTE | PR 26 |
| by name | `createbuffer` | FTE | PR 15 |
| by name | `crossproduct` | QSS, FTE | built |
| by name | `cvars_haveunsaved` | FTE | PR 15 |
| by name | `digest_ptr` | FTE | PR 27 |
| by name | `drawrotpic` | FTE | built |
| by name | `drawrotsubpic` | FTE | built |
| by name | `dynamiclight_spawnstatic` | FTE | PR 7 |
| by name | `entityfieldref` | QSS, FTE | PR 6 |
| by name | `entityprotection` | FTE | PR 6 |
| by name | `etof` | QSS | PR 6 |
| by name | `find_list` | FTE | PR 6 |
| by name | `findentityfield` | QSS, FTE | PR 6 |
| by name | `findkeysforcommandex` | QSS, FTE | PR 1 |
| by name | `findradius_list` | FTE | PR 6 |
| by name | `forceinfokeyblob` | FTE | no client meaning (server only: QSS `PF_Fixme`/`PF_NoCSQC` or FTE `PF_NoCSQC`) |
| by name | `frameforaction` | FTE | PR 6 |
| by name | `fread` | FTE | PR 23 |
| by name | `fseek` | QSS, FTE | PR 23 |
| by name | `fseek64` | FTE | PR 23 |
| by name | `fsize` | FTE | PR 23 |
| by name | `fsize64` | FTE | PR 23 |
| by name | `ftoe` | QSS | PR 6 |
| by name | `ftoi` | QSS, FTE | built |
| by name | `ftou` | QSS, FTE | PR 15 |
| by name | `fwrite` | FTE | PR 23 |
| by name | `generateentitydata` | FTE | PR 6 |
| by name | `getchannellevel` | FTE | PR 7 |
| by name | `getcursormode` | QSS, FTE | PR 10 |
| by name | `getlightstyle` | FTE | PR 7 |
| by name | `getlightstylergb` | FTE | PR 7 |
| by name | `getlocaluserinfo` | FTE | PR 26 |
| by name | `getlocaluserinfoblob` | FTE | PR 26 |
| by name | `getlocationname` | FTE | PR 26 |
| by name | `getmodeleventidx` | FTE | PR 19 |
| by name | `getnextmodelevent` | FTE | PR 19 |
| by name | `getpackagemanagerinfo` | FTE | no client meaning (Icaro has no package manager) |
| by name | `getplayerkeyblob` | FTE | PR 26 |
| by name | `getplayerkeyfloat` | QSS, FTE | built |
| by name | `getplayerstat` | FTE | PR 26 |
| by name | `getqueuedaudiotime` | FTE | PR 16 |
| by name | `getsoundindex` | FTE | PR 7 |
| by name | `gettimed` | QSS, FTE | PR 15 |
| by name | `gp_getlayout` | FTE | PR 10 |
| by name | `gp_rumble` | FTE | PR 10 |
| by name | `gp_rumbletriggers` | FTE | PR 10 |
| by name | `gp_setledcolor` | FTE | browser: the Gamepad API has no LED or adaptive-trigger control |
| by name | `gp_settriggerfx` | FTE | browser: the Gamepad API has no LED or adaptive-trigger control |
| by name | `itof` | QSS, FTE | built |
| by name | `js_run_script` | FTE | Decision 4: refused (runs page JavaScript) |
| by name | `json_find_object_child` | FTE | PR 15 |
| by name | `json_free` | FTE | PR 15 |
| by name | `json_get_child_at_index` | FTE | PR 15 |
| by name | `json_get_float` | FTE | PR 15 |
| by name | `json_get_integer` | FTE | PR 15 |
| by name | `json_get_length` | FTE | PR 15 |
| by name | `json_get_name` | FTE | PR 15 |
| by name | `json_get_string` | FTE | PR 15 |
| by name | `json_get_value_type` | FTE | PR 15 |
| by name | `json_parse` | FTE | PR 15 |
| by name | `logarithm` | FTE | PR 15 |
| by name | `memcmp` | FTE | PR 27 |
| by name | `memrealloc` | FTE | PR 27 |
| by name | `memstrsize` | FTE | PR 27 |
| by name | `modelframecount` | FTE | PR 6 |
| by name | `patch_create` | FTE | Decision 5: FTE's in-game map editor |
| by name | `patch_evaluate` | FTE | Decision 5: FTE's in-game map editor |
| by name | `patch_getcp` | FTE | Decision 5: FTE's in-game map editor |
| by name | `patch_getmesh` | FTE | Decision 5: FTE's in-game map editor |
| by name | `pointcontentsmask` | FTE | PR 6 |
| by name | `processmodelevents` | FTE | PR 19 |
| by name | `pushmove` | FTE | PR 6 |
| by name | `queueaudio` | FTE | PR 16 |
| by name | `R_EndPolygonRibbon` | FTE | built |
| by name | `r_readimage` | FTE | PR 14 |
| by name | `r_uploadimage` | FTE | PR 14 |
| by name | `readdouble` | QSS, FTE | PR 9 |
| by name | `readint` | QSS, FTE | PR 9 |
| by name | `readint64` | QSS, FTE | PR 9 |
| by name | `readuint` | QSS | PR 9 |
| by name | `readuint64` | QSS, FTE | PR 9 |
| by name | `remapshader` | FTE | Decision 5: FTE's shader scripts |
| by name | `removeentity` | FTE | PR 6 |
| by name | `removeinstant` | FTE | PR 6 |
| by name | `route_calculate` | FTE | Decision 5: FTE's navmesh |
| by name | `search_fopen` | FTE | PR 23 |
| by name | `search_getfilemtime` | QSS, FTE | PR 23 |
| by name | `search_getfilesize` | QSS, FTE | PR 23 |
| by name | `search_getpackagename` | QSS, FTE | PR 23 |
| by name | `serverkeyblob` | FTE | PR 26 |
| by name | `serverkeyfloat` | QSS, FTE | PR 1 |
| by name | `setlocaluserinfo` | FTE | PR 26 |
| by name | `setlocaluserinfoblob` | FTE | PR 26 |
| by name | `setmousepos` | FTE | PR 10 |
| by name | `setup_reverb` | FTE | PR 16 |
| by name | `setwatchpoint` | FTE | Decision 5: FTE's QC debugger |
| by name | `setwindowcaption` | QSS, FTE | PR 26 |
| by name | `skel_build_ptr` | FTE | PR 27 |
| by name | `skel_postmul_bone` | FTE | PR 19 |
| by name | `soundnameforindex` | FTE | PR 7 |
| by name | `soundupdate` | FTE | PR 7 |
| by name | `spriteframe` | FTE | PR 6 |
| by name | `stopsound` | FTE | PR 7 |
| by name | `strtrim` | QSS, FTE | PR 15 |
| by name | `te_muzzleflash` | QSS | PR 7 |
| by name | `tokenize_menuqc` | QSS | PR 15 |
| by name | `utof` | QSS, FTE | PR 15 |
