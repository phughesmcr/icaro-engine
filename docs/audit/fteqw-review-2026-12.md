# FTEQW review, December 2026

An independent read of `src/` against FTEQW, looking for bugs, robustness gaps
and security issues that FTEQW handles and Icaro doesn't. It was done without
reading the earlier audits, and checked against them only at the end: a
search of `docs/audit/` and `docs/archive/port-review.md` found none of these
findings there. Snapshot of `dev` at `a94ed0e` (2026-12-09).

Status: every finding is fixed, each marked **Done** below: 1 to 13 in
#777, #778, #779, #781 and #783, and 14 in #785, #786 and #787.

References, shallow clones:

- FTEQW `fte-team/fteqw` `f09ac7c` (2026-11-02), `engine/`
- id `id-Software/Quake` `bf4ac42` (`WinQuake/`, `QW/`)
- QuakeSpasm `sezero/quakespasm` `13f16f2`, Ironwail
  `andrei-drexler/ironwail` `d5979e2`, Quakespasm-Spiked `Shpoike/Quakespasm`
  `qsrebase` `4c0c55f`

The layer's primary reference (AGENTS.md, Compatibility and fidelity) still
wins. Where FTEQW differs from it, each finding says whether FTEQW's way fixes
a real bug or is only its own choice.

## Method

Six reviewers read one area each, against FTEQW and the primary reference: net
and protocol, client prediction, server and physics, the QuakeC VM and
extensions, models and content formats, and console, cvars and sound. Two more
were told to refute the findings, and findings 1 to 4 were checked again by
reading the code. Every finding below was confirmed by a second reader, apart
from the self-`exec` loop in finding 14, which one reader checked. Some findings were reproduced by calling the real
functions on scratch inputs, or on LibreQuake's `e1m1` hulls (noted as
**run**). The rest are **read**. Nothing here was checked in a browser.

Severity:

- **Critical**: a remote peer can crash or hang the other side, run commands,
  or persist config.
- **High**: common content (a mod) or a remote input gives a crash, hang or
  wrong state that players would hit.
- **Medium**: malformed content or a rare path gives a crash, hang or visible
  divergence.
- **Low**: a minor edge case, or a worse error than the reference gives.

Two things shape the failure modes. A JS infinite loop can't be caught: it
freezes the tab, or the dedicated room. An exception that isn't a `HostError`
goes to the app's Host_Frame guard (`src/app/host_guard.ts`), which ends the
game after about 30 failing frames; in a dedicated room (`Room_RunFrame`) any
throw ends the room for every player.

## Findings, ranked

### 1. Critical: a non-finite `_movevars` value hangs the client in prediction (run)

**Done (#778)**: `_movevars` bounds each value and ignores a command with a NaN, and NetQuake-mode prediction zeroes a NaN velocity or origin, as `SV_CheckVelocity` does.

- **Input and failure**: a server, or a demo, stuffs `_movevars` with a
  non-finite value, for example a 400-digit number (`Q_atof` multiplies without
  bound and returns `Infinity`) or a lone `'` (NaN, finding 3). `_movevars` is
  registered `SERVER_OK`, so remote stufftext reaches it. With `gravity =
  Infinity` the first predicted frame traces from a finite start to a
  non-finite end. In the impact backoff loop, `frac` is NaN, `frac -= 0.1`
  stays NaN, `frac < 0` is never true, and `mid` stays NaN in a solid leaf, so
  the loop never ends. Reproduced on e1m1's real hull: `PM_PlayerMove` with an
  end of `[NaN,0,0]` or `[Infinity,0,0]`, and `PlayerMove()` with `gravity =
  Infinity`, never return.
- **Icaro**: `src/core/client/pmove.ts:655-657` (the backoff loop);
  `src/core/client/cl_pred.ts:1894-1904` (`CL_Movevars_f` takes the ten to
  thirteen values with no finiteness check); the NetQuake velocity clamp in
  `pmove.ts` (~2348) uses `v > max`, which is false for NaN.
- **FTEQW**: `engine/client/cl_pred.c` `CL_PredictUsercmd` zeroes a NaN
  velocity before each predicted move ("nan velocity!"). Its hull trace has a
  NaN exit in `engine/common/q1bsp.c` ("nan in traceline"), but that copy sits
  in the `#else` of an `#if 1` and isn't compiled; FTEQW's live trace guard is
  the server's (finding 2). So FTEQW covers a NaN velocity, not an infinite
  gravity.
- **Primary reference**: id `QW/client/pmovetst.c` `PM_RecursiveHullCheck` has
  the same loop and would hang the same way. A guard fixes a real bug: the
  threat is exactly a hostile server.
- **Fix**: `pmove.ts`: leave the backoff loop when `!(frac >= 0)` with a
  fraction-0 trace (a cold path); write the velocity clamp as `!(v <= max)` and
  zero NaN, as QuakeSpasm's `SV_CheckVelocity` does.
  `cl_pred.ts` `CL_Movevars_f`: ignore the command (or each value) when a value
  isn't finite or is out of a sane range.

### 2. High: a NaN in a server hull trace hangs the server (run)

**Done (#778)**: the hull trace's backoff loop in `pmove.ts` and `world.ts` ends on a NaN fraction (a deviation from id's C, after FTEQW). A non-finite start can still give a non-finite end point; the trace now ends.

- **Input and failure**: the same backoff loop on the server. On `e1m1`'s
  world hulls 0 to 2, the real `hull_recursive_check` never returns for a
  finite start with a NaN or infinite end, or a start or end with only some
  components NaN or infinite. An all-NaN start returns, and so does any trace
  against a box hull. QC reaches a hanging trace outside `traceline`, the only
  path Icaro guards:
  - `walkmove(yaw, nan)` on an `FL_FLY` or `FL_SWIM` monster: a finite start
    and a NaN end (`src/core/server/sv_move.ts:177-199`). A walking monster
    gets an all-NaN start and doesn't hang.
  - `aim()` with a NaN `v_forward` (`pr_cmds.ts:994-995`).
  - A NaN `.gravity` on a toss entity, applied in `SV_AddGravity`
    (`sv_phys.ts:580-590`) after `SV_CheckVelocity` has run.
  - One NaN or infinite origin component (`self.origin_y = 0/0`, then
    `setorigin`) on a MOVETYPE_NONE, PUSH or NOCLIP solid, which
    `SV_CheckVelocity` never sees. It links at the root area node and isn't
    culled in `SV_ClipToLinks`, so traces near it hang.

  The server never returns from the frame: a dedicated room freezes for every
  player, and a browser-hosted game freezes the tab. The hull runs are real;
  the QC paths were traced by reading, not run end to end.
- **Icaro**: `src/core/server/world.ts:1149-1170` (`frac -= 0.1; if (frac <
  0)`); the guard that exists is `PF_traceline`'s, `src/core/server/pr_cmds.ts:464`.
- **FTEQW**: `engine/server/world.c` `World_TransformedTrace` returns an
  allsolid trace for a NaN `end` before tracing ("Nan in traceline"), which
  covers the first three paths; `WPhys_CheckVelocity` (`sv_phys.c`) zeroes NaN
  velocity and origin.
- **Primary reference**: id `WinQuake/world.c` `SV_RecursiveHullCheck` has the
  same loop. QuakeSpasm and Ironwail guard `PF_traceline` and zero NaN in
  `SV_CheckVelocity` (which Icaro has, `sv_phys.ts:287`), and nothing else on
  these paths. FTEQW's guard fixes a real bug; a buggy mod is enough.
- **Fix**: `world.ts` `hull_recursive_check`: leave the backoff loop when
  `!(frac >= 0)` with fraction 0 and the start as endpos (a cold path, no
  effect on finite traces). Optionally reject a non-finite `end` in
  `SV_ClipMoveToEntity`, as FTEQW does.

### 3. Medium: `Q_atof("'")` and `Q_atoi("'")` return NaN (run)

**Done (#778)**: `Q_atof` and `Q_atoi` return 0 for a lone `'`, as C does.

- **Input and failure**: a string whose last character is `'`. The character
  literal branch returns `sign * str.charCodeAt(pos + 1)`, and `charCodeAt`
  past the end is NaN. C reads the terminating NUL and returns 0. A server can
  send `fog '` or `r_skyfog '` (NaN fog density and colour), or `_movevars '`
  (finding 1). A local config gets the same.
- **Icaro**: `src/core/common/parse.ts:67-69` (`Q_atoi`) and `:112-115`
  (`Q_atof`).
- **FTEQW**: `engine/common/common.c` `Q_atof` keeps id's code; in C it
  returns 0 here.
- **Primary reference**: id `WinQuake/common.c` `Q_atof`/`Q_atoi` return
  `sign * str[1]`, which is the NUL, 0, for `"'"`. This is a port bug, not a
  difference between engines.
- **Fix**: `parse.ts`: return 0 when `pos + 1 >= str.length`, in both
  functions.

### 4. Medium: a static sound number of 2048 or more throws from the parser

**Done (#778)**: `CL_ParseStaticSound` skips a sound number past `MAX_SOUNDS`, after reading the whole message.

- **Input and failure**: under `svc_spawnstaticsound2` and PROTOCOL_ICARO the
  sound number is a 16-bit short, so a server can send up to 65535.
  `cl.sound_precache[n]` is then `undefined`, which passes `S_StaticSound`'s
  `sfx === null` test and throws a TypeError in `S_LoadSound`. The rest of
  that message is dropped; repeated, the Host_Frame guard ends the game.
  `CL_ParseStartSoundPacket` already checks `=== undefined`.
- **Icaro**: `src/core/client/cl_parse.ts:2003-2011`,
  `src/core/sound/snd_dma.ts:946-948`.
- **FTEQW**: `engine/client/cl_parse.c` `CL_ParseStaticSound` checks the
  number against the precache count.
- **Primary reference**: Ironwail `cl_parse.c` `CL_ParseStaticSound` doesn't
  check either (C reads past the array instead). FTEQW's check fixes a real
  bug.
- **Fix**: `cl_parse.ts` `CL_ParseStaticSound`: if `sound_num >= MAX_SOUNDS`
  or the precache entry is missing, `Con_DPrintf` and return.

### 5. Medium: BSP2 leaf mark-surface ranges are not validated

**Done (#777)**: a leaf whose mark surfaces run past the lump is a Host_Error naming the leaf, in BSP29, 2PSB and BSP2.

- **Input and failure**: a BSP2/2PSB leaf with `firstmarksurface +
  nummarksurfaces` past the lump. `slice()` clamps the array, but
  `nummarksurfaces` keeps the file's value. On a solid or liquid leaf it
  throws a TypeError at load; on an empty leaf the map loads and the render
  loops spin over up to about 4e9 iterations. BSP29's 16-bit counts cap it at
  65535. Local content (a malformed map).
- **Icaro**: `src/core/model/bsp_tree.ts:252-277`,
  `src/render/gl_world_meshes.ts:195`.
- **FTEQW**: `engine/gl/gl_model.c` `Mod_LoadLeafs` bounds the lump counts
  (`SANITY_LIMIT`); a per-leaf range check was not found.
- **Primary reference**: QuakeSpasm and Ironwail `Mod_LoadLeafs` don't check
  the range either. Icaro's external-vis path already does.
- **Fix**: `bsp_tree.ts` `loadLeafs`: `COM_HostError` when `first + num >
  marksurfaces.length`.

### 6. Medium: an MDL's `numframes` sizes an allocation loop with no upper bound

**Done (#777)**: an MDL with more frames than `MAXALIASFRAMES` gets QuakeSpasm's "Invalid # of frames" before any frame is allocated.

- **Input and failure**: an MDL header with `numframes` of, say, 2^31. Only
  `< 1` is rejected, and per-frame objects are allocated before the frame data
  is read, so a tiny file hangs or runs out of memory instead of failing
  cleanly. Local content.
- **Icaro**: `src/core/model/mod_alias.ts:542-559`.
- **FTEQW**: `engine/common/com_mesh.c` (Q1 MDL loader) also checks only `< 1`
  and lets the allocation fail.
- **Primary reference**: QuakeSpasm `gl_model.c` `Mod_LoadAliasModel` checks
  only `< 1` too.
- **Fix**: `mod_alias.ts`: reject `numframes` larger than the bytes left can
  hold (each frame needs at least a frame type and a frame header), with
  `COM_HostError`.

### 7. Medium: a csprogs `autocvar_` global of function or field type stalls the join (run)

**Done (#779)**: `PR_ValueString` and `PR_UglyValueString` print `bad function <n>` and `bad field <n>` (FTEQW's wording; QuakeSpasm doesn't check), so the csprogs loads and the join goes on. The extra try/catch in `cl_csqc.ts` was left out: nothing there throws now.

- **Input and failure**: a csprogs.dat with an `autocvar_` global of function
  or field type whose value is out of range. `PR_UglyValueString` dereferences
  the missing function or field and throws a TypeError. `PR_EnableAutocvars`
  runs outside any try/catch, so `prespawn` is never sent and the client sits
  at the loading screen with no message. Local content: the client reads
  csprogs.dat from its own game directory (`cl_csqc.ts:677`), not from the
  server. The server's progs.dat takes the same path at `pr_edict.ts:880`.
- **Icaro**: `src/core/progs/pr_print.ts:127-133`, called from
  `src/core/progs/pr_edict.ts:880` and `src/core/client/cl_csqc.ts:693`.
- **FTEQW**: `engine/qclib/pr_edict.c` `PR_ValueString` prints "CORRUPT
  FUNCTION POINTER" for a bad function number (its `PR_UglyValueString` doesn't
  check).
- **Primary reference**: Ironwail `pr_edict.c` `PR_UglyValueString` has the
  same flaw in C.
- **Fix**: `pr_print.ts` `PR_ValueString` and `PR_UglyValueString`: return a
  placeholder when the function or field is missing. `cl_csqc.ts`: treat a
  throw after `PR_LoadClientProgs` as a failed csprogs load.

### 8. Low: BSP face, edge and plane indices are unchecked

**Done (#777)**: a face's bad plane, texinfo, surfedge range, edge or vertex, and a node's bad plane, are Host_Errors. A node's or submodel's surface range past the faces is a Host_Error too (#781).

- **Input and failure**: out-of-range face `planenum` or `texinfo`, surfedge,
  edge or vertex indices, or a node `planenum`. The lookups give `undefined`
  and the load throws a TypeError instead of a clean "bad ..." Host_Error.
  Local content; the effect is only a worse error message.
- **Icaro**: `src/core/model/bsp_geometry.ts:541-544`, `:653-656`;
  `src/core/model/bsp_tree.ts:369`.
- **FTEQW**: `engine/gl/gl_model.c` `Mod_LoadFaces` rejects a bad texinfo
  ("texinfo 0 <= %i < %i").
- **Primary reference**: QuakeSpasm and Ironwail don't check these (C reads
  out of bounds); they check only "bad surface number", which Icaro mirrors.
- **Fix**: `bsp_geometry.ts` `loadFaces` and `calcSurfaceExtents`,
  `bsp_tree.ts` node loading: range checks with `COM_HostError`.

### 9. Low: errors the reference makes fatal, which FTEQW survives

**Done (#783)**: deliberate deviations from id's C, so a room outlives one mod bug. A `SOLID_BSP` that isn't `MOVETYPE_PUSH` clips with its brush hulls, and one with no brush model as its box (Quakespasm-Spiked `SV_HullForEntity`, FTEQW `World_ClipMoveToEntity`); an entity with a bad movetype skips its physics that frame, and a client still runs PlayerPostThink (FTEQW `WPhys_RunEntity`); traces skip a linked solid that QuakeC made `SOLID_TRIGGER` (FTEQW `World_ClipToLinks`); a WAV whose loop ends past its data prints "bad loop length" and plays unlooped (FTEQW shortens the loop instead). Valid content is unchanged: `bench-ab server`'s checksums match (`world` has none).

Icaro matches its reference in each; FTEQW's tolerance is its own choice. They
matter because in a dedicated room one mod bug ends the room for everyone.
Change them only if rooms should outlive mod bugs.

- `SOLID_BSP` without MOVETYPE_PUSH, or with a non-brush model: Host_Error
  (`src/core/server/world.ts:275-283`; id `world.c` `SV_HullForEntity`
  Sys_Errors). FTEQW (`engine/server/world.c` `World_ClipMoveToEntity`) has
  the error commented out and falls back to a box hull.
- A bad movetype: `Sys_Error` (`src/core/server/sv_phys.ts:1319`, `:1604`;
  id `sv_phys.c` `SV_Physics` the same). FTEQW `WPhys_RunEntity` has the error
  commented out and ignores it.
- "Trigger in clipping list": `Sys_Error` (`world.ts:1311`; id
  `SV_ClipToLinks` the same), hit when QC sets `solid = SOLID_TRIGGER` on a
  linked solid without relinking. FTEQW filters on the current `solid`.
- A WAV with an inconsistent cue/LIST loop: `Sys_Error("bad loop length")`
  (`src/core/sound/snd_mem.ts:130-134`; id, QuakeSpasm and Ironwail
  `GetWavinfo` the same). FTEQW `engine/client/snd_mem.c` prints and carries
  on. Icaro already downgraded the similar `S_FindName` errors.

### 10. Low: `SV_WalkMove` and the ideal pitch read `sv_player`, not the moving entity

**Done (#783)**: `SV_WalkMove` tests the walker's own `FL_WATERJUMP`, as Quakespasm-Spiked does, rather than id's `sv_player` read, so one player's water jump no longer stops another's step-up. The ideal-pitch read in `SV_WriteClientdataToMessage` stays: `SV_RunClients` always sets `sv_player` before any client's data is sent.

- **Input and failure**: `SV_WalkMove` tests `host_state.sv_player`'s
  FL_WATERJUMP, which is the last client run, not `ent`. In multiplayer, one
  player's water jump changes another's step-up. With a non-client
  MOVETYPE_WALK entity before any client has run, `sv_player` is null and the
  `!` assertion throws.
- **Icaro**: `src/core/server/sv_phys.ts:1193`; `src/core/server/sv_main.ts:1564`.
- **FTEQW**: `engine/server/sv_phys.c` `WPhys_WalkMove` tests `ent`'s flags.
- **Primary reference**: id `WinQuake/sv_phys.c:990`, QuakeSpasm and Ironwail
  all use `sv_player`. Vanilla behaviour.
- **Fix**: keep the vanilla read, but treat a null `sv_player` as "no water
  jump" (`sv_phys.ts`). Using `ent` would change vanilla multiplayer.

### 11. Low: QC VM errors that become TypeErrors (run)

**Done (#779)**: `OP_CALL` past the function table or below 0, a negative `fnum` in `PR_ExecuteProgram`, running off the end of the statements, and a builtin's edict argument that names no edict (`G_EDICT`) are each a `PR_RunError` with the QC stack; a non-numeric `.entity` key reads as the world, as `atoi` does. A builtin that reads `self` or `msg_entity` is a `PR_RunError` on a number that names no edict too (#781).

The error still ends the map, but as a TypeError with no QC stack, and in a
room as an uncaught throw.

- `OP_CALL` with a function number past the table, and a negative `fnum` in
  `PR_ExecuteProgram` (`src/core/progs/pr_exec.ts:618`, `:309`). FTEQW
  `engine/qclib/execloop.h` checks both.
- Running off the end of the statements makes `PR_RunError` itself throw
  while printing the statement (`pr_exec.ts:166`, `:662`), so the report is
  lost. FTEQW's statement printer checks the index.
- A builtin given an out-of-range entity number (`G_EDICT`,
  `src/core/progs/progs.ts:489`). FTEQW maps it to the world.
  `tests/core/client/csqc_test.js` pins the TypeError today.
- A non-numeric `.entity` value in a map or save gives `EDICT_NUM(NaN)`
  (`src/core/progs/pr_edict.ts:499`). C's `atoi` and FTEQW's `ED_ParseEpair`
  give entity 0. Found by two reviewers.

Fix: `PR_RunError` on each in `pr_exec.ts` and `progs.ts` (cold paths, one
`=== undefined` test); `parseInt(s, 10) || 0` at `pr_edict.ts:499`.

### 12. Low: a csprogs or progs.dat with too few globals

**Done (#777)**: both progs loaders check the header: its lumps lie in the file, and there are at least the 92 system globals. An `entityfields` count below the 105 system fields is refused too (#781).

`PR_HeaderFits` (`src/core/progs/pr_file.ts:82-93`) runs only in the client
loader, not in the server's `PR_LoadProgs` (`pr_edict.ts:779`), and neither
checks `numglobals` against the system globals. A csprogs with the right CRC
and a tiny global count loads, then throws a RangeError from
`CSQC_SetDrawParms` (`cl_csqc.ts:822`) each HUD frame until the guard ends the
game (reproduced by one reviewer, not by the refuter). FTEQW
`engine/qclib/pr_edict.c` checks statement operands against `numglobals` at
load. Fix: `pr_file.ts`, require `numglobals` to cover the parm and system
globals, and call it from `PR_LoadProgs`.

### 13. Low: content allocations sized from headers before the size is checked

**Done (#777)**: a WAV under 1000 Hz, a miptex side over 8192, a targa too short for its stated size and an MD5 count its text can't hold are refused before their buffers are sized. The 1000 Hz and 8192 limits are Icaro's own; neither reference has one. The MD5 pose buffer can still be large, as in Ironwail.

- A WAV with a sample rate of 1 to 100 Hz makes `ResampleSfx` allocate about
  11025/rate times the file's samples (`src/core/sound/snd_mem.ts:76-82`,
  `:203-216`). The RangeError is caught; a size that still fits costs
  gigabytes.
- Miptex width and height size the pixel buffer before the lump is checked
  (`src/core/model/bsp_geometry.ts:248-262`); a 16384x16384 header is about
  356 MB. FTEQW `Mod_LoadTextures` skips any over 0xffff.
- A TGA header sizes the RGBA buffer before the file length is checked
  (`src/core/draw/image.ts:287`).
- An MD5 mesh sizes typed arrays from its counts (`src/render/gl_md5.ts:805-811`);
  a RangeError falls back to the MDL.

Fix: in each file, check the size against the bytes present (or cap it) before
allocating.

### 14. Low: other robustness gaps

**Done (#785, #786, #787)**: nothing in this finding is open.

#785: `remove(world)` and `remove(client)` are refused
with a developer print, as FTEQW's `ED_CanFree` does. A runaway alias or
`exec` loop ends after 16384 alias expansions or 256 execs in one frame, with
one warning: Icaro's own limit, since only FTEQW has a guard (a key chord).
Plain lines aren't counted and a `wait` loop gets a fresh count each frame.
Two QuakeC VM leftovers from finding 11 are fixed too: the "NULL function"
report prints `self` only if it names an edict, and an `enemy` or
`goalentity` read by `walkmove` or `movetogoal`, a `dmg_inflictor`, or an
entity-typed custom stat that names no edict is a `PR_RunError` or a
Host_Error, not a TypeError. Paks and saves are #786, below.

#787, the client items: `svc_updatename` and `svc_lightstyle` keep at most 31
and 63 characters, as QuakeSpasm's `q_strlcpy` into 32- and 64-byte buffers
does. The PROTOCOL_ICARO `CL_ParsePacketEntities` refuses a delta whose base
was flushed, never arrived or is the slot being written, as FTEQW does: each
entity frame records the server sequence it holds, and `FlushEntityPacket`
clears `validsequence`, so the next `clc_move` asks for a full update. The
predicted command holds the move shorts the server reads. `CL_PredictUsercmd`
runs at most 1000 ms of one move, FTEQW's bound; Icaro's msec isn't a byte, so
QW's 255 doesn't apply.

- **Unterminated `alias` and `exec` loops**: `alias a a; a`, or a config that
  `exec`s itself, hangs the frame (`src/core/console/cbuf.ts` `execute()`,
  `cmd_system.ts:507-513`). Local only: a server can't define or run aliases.
  id, QuakeSpasm and Ironwail have no guard either; FTEQW has only a key to
  break out. Fix: a per-frame command count or an alias depth limit.
- **Unbounded msec halving**: `CL_PredictUsercmd` halves an infinite msec
  forever (`src/core/client/cl_pred.ts:1791`). Only from the user's own
  `host_timescale`/`host_framerate`; remote msec is capped. Fix: clamp msec.
- **Names and lightstyles unbounded**: `svc_updatename` and `svc_lightstyle`
  keep up to 2047 characters (`src/core/client/cl_parse.ts:2337`, `:2359`).
  QuakeSpasm truncates them to 32 and 64. Fix: truncate in `cl_parse.ts`.
- **Delta from an invalid frame**: the PROTOCOL_ICARO `CL_ParsePacketEntities`
  deltas from a frame flagged invalid or never received
  (`cl_parse.ts:929-1010`). FTEQW refuses and asks for a full update; QW
  doesn't check. Only a broken server does this. Fix: treat it as a
  no-delta-base request.
- **Predicted move values**: the prediction uses the fractional
  `forwardmove`/`sidemove`/`upmove`, while the server gets them truncated to
  shorts (`src/core/client/cl_input.ts:567-569` vs `:602-604`), so analog
  input drifts by under one unit a second. QW's `usercmd_t` holds shorts. Fix:
  truncate them in the predicted command, as the angles already are.
- **`remove(world)` and `remove(client)`**: `PF_Remove` frees any edict
  (`src/core/server/pr_cmds.ts:751-754`). Freeing the world clears its `solid`
  and `model`, so `SV_HullForEntity` stops using the world hull and all world
  collision goes; freeing a client's edict breaks that player. id, QuakeSpasm
  and Ironwail do the same. FTEQW's `ED_CanFree` (`engine/server/pr_cmds.c`)
  refuses the world and the client slots. Only a broken mod does this; traced by
  reading. Fix: refuse both in `PF_Remove` with a developer print.
- **Paks and saves**: only `icaro/engine.pak` has its entries bounds-checked,
  so an entry past the end of another pak throws a RangeError on each lookup
  (`src/core/pak/pak_format.ts:341`, `pak_fs.ts:438`); and an imported `.sav`'s
  map name is fetched without `URLCfg_MapPathIsSafe`
  (`src/core/host/host_cmd.ts:2119-2126`). Fix: drop bad entries in
  `loadPackDirectory`; check the map name before the fetch.

  **Done (#786)**: `loadPackDirectory` takes the pak's size from every
  loader (whole, a lazy file on disk, HTTP Range, a player's Blob) and skips
  an entry that reaches outside it, with a warning naming the pak and the
  entry, so the rest mounts. id's and QuakeSpasm's `COM_LoadPackFile` keep
  such an entry and read short from it, so this is a deviation. A directory
  that is negative or lies outside the pak is a `PakError`, as it is a
  `Sys_Error` in QuakeSpasm. `engine.pak` is still refused whole by
  `validatePack`. `load` refuses a save whose map isn't mounted and whose
  name fails `URLCfg_MapPathIsSafe`, before any fetch; a save whose map is
  mounted loads as before.

## Differences that need no change

- `MSG_ReadString` stops at byte 0xFF (`src/core/common/msg.ts:154`) under
  every protocol, as id's signed `MSG_ReadChar` does; QuakeSpasm, Ironwail and
  FTEQW read through it, and `tests/core/common/common_test.js` pins id's behaviour. A
  remote client can't use it against other clients: the server's strings never
  hold a 0xFF byte, and `Host_Name_f` keeps only printable ASCII. Against a
  QuakeSpasm or FTEQW server that sends 0xFF in text, an Icaro client would end
  the string early and parse the rest as svc commands. Following QuakeSpasm
  under 666 and 999 would close that.
- Clipnode children aren't checked for range or cycles
  (`src/core/model/bsp_tree.ts:548-566`); a cyclic hull hangs the hull walks.
  id, QuakeSpasm, Ironwail and FTEQW are the same.
- **Done (#789)**: `SV_CheckStuck` is predicted (`PM_NQ_CheckStuck`,
  `pmove.ts`), with the last clear origin carried from step to step, so a stuck
  player no longer snaps when the server state arrives.
- The physics loop fixes the entity count before it runs, so a projectile
  spawned mid-frame moves a tick later than in id; QuakeSpasm and Ironwail do
  the same.

## Checked, no issue

- Stufftext filtering: no bypass with `;`, newlines, quotes, comments, aliases,
  `exec`, `cmd`, `bind` or archived cvars. Server-set cvars aren't saved and
  are restored on disconnect; `color` doesn't reach the saved config.
- Commands, cvars and aliases are kept in `Map`s, so no prototype pollution
  from names; a one-argument print skips `sprintf`.
- Transports: receive queues and oversize messages are bounded. The server
  caps per-frame client messages and clamps names, colours and chat.
- `svc_sound` bounds, static sound and channel limits, UMX parsing, odd WAV
  chunk sizes and sample widths.
- The QC VM, tempstrings, `strzone`, `tokenize`, `sprintf` and the extension
  list follow Ironwail and Quakespasm-Spiked. There are no file builtins
  (`fopen`, `search_*`, `strbuf`), so no path traversal. A runaway csprogs loop
  stops with a Host_Error after about 50 ms. CSQC's `localcmd` and
  `cvar_set` go through the untrusted-text and server-cvar paths.
- PAK path handling (only `.pak` is read, no zip), vis RLE, demo message sizes,
  TGA RLE, `.lit`/`.vis`/`.ent` loading and sprites.
- Prediction against `sv_phys.c`/`sv_user.c` otherwise: the fly and walk
  moves, friction, edge friction, water jump, step-up, `NudgePosition`, the
  teleport snap, the `UPDATE_MASK` wrap, and angle quantisation.

## Not reviewed

- `src/render/`, `src/app/`, `src/core/agent/`, the menus and HUD
  (`src/games/`), `src/core/keys/`, and `src/platform/` beyond the network
  transports.
- `net_connect.ts`, `games/shared/protocol.ts`, `net.ts`, `net_qsocket.ts`, and
  the server's `CLIENT_OK` commands (`tell`, `rate`, `setpos`, `status`).
- `con_tab.ts`, `con_draw.ts`, `con_buffer.ts`, `cvar_cmds.ts`, the mixer and
  music, and the URL config allowlist.
- Save writing, `SV_FindTouchedLeafs` against the C walk, prediction's step and
  mover heuristics, and KEX builtin renumbering.
- Float32 against float64 in hull traces: Icaro's trace math runs in doubles
  where C uses float, so knife-edge epsilon cases may differ. Not measured.
- Whether 1024 nested QC calls fit V8's stack.
- Browser behaviour of the hangs (the tab, the host worker), and every finding
  on real malformed files rather than scratch inputs.
