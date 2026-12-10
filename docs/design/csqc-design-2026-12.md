# CSQC HUD design (December 2026)

Step 7.9 of
[../archive/architecture-phases-2026-12.md](../archive/architecture-phases-2026-12.md),
for finding F2 of
[../archive/fidelity-baseline-2026-12.md](../archive/fidelity-baseline-2026-12.md).
A design note, written before any code changed. Step 7.10 builds it, and parts a
to g are done (the HUD included: #490, #494, #502, #501, #510; Arcane
Dimensions' extras, part g: #521; loose files, part f: #524); the maintainer
approved its cut on 2026-12-03 ([Decided](#decided-on-2026-12-03)).

Reference: Ironwail at `3fa96fe` (`host.c`, `pr_exec.c`, `pr_edict.c`,
`pr_cmds.c`, `sbar.c`, `cl_parse.c`, `cl_main.c`, `sv_main.c`, `sv_user.c`).
Ironwail's CSQC draws the HUD only. Quakespasm-Spiked (`4c0c55f`) and FTEQW do
far more; QuakeSpasm has none.

## What the two mods need

Both `csprogs.dat` files are progs version 6 with the NetQuake header CRC
(5927), so they share the server progs' system globals and fields.

|              | Copper                          | Arcane Dimensions                                                                                      |
| ------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Where        | loose file                      | `pak0.pak`, `pak2.pak`                                                                                 |
| Entry points | `Init`, `DrawHud`, `DrawScores` | those, plus `UpdateView`, `InputEvent`, `ConsoleCommand`, `Parse_Damage`, `Parse_Event`, `Parse_Print` |
| Custom stats | 32-37                           | 40, 50-58 (some strings)                                                                               |
| `autocvar_`  | none                            | `autocvar_skill`                                                                                       |

(Entry points are named `CSQC_*`.)

Following static calls from `CSQC_Init`, `CSQC_DrawHud` and `CSQC_DrawScores`
(calls through function variables are not followed), everything both mods reach
is in Ironwail's client builtin set except `error` (#10), reached only when an
array index is out of range. Ironwail leaves it unimplemented, which stops the
program anyway. AD's other builtins outside that set (#300-304, #339, #354,
#440) are reached only from entry points Ironwail never calls, or not from a
client entry point at all.

So Ironwail's set is enough for both HUDs. AD's `UpdateView`, `InputEvent` and
`Parse_*` stay out, as the plan's "Not planned" says.

No other content in the data folder (LibreQuake, id1, the mission packs, quoth,
the rerelease's games, Icaro's base) has a `csprogs.dat`, a `CSQC_DrawHud` or a
`CSQC_DrawScores` in its `progs.dat`, or a call to #232. So nothing below
changes their HUD, their message stream or the bench checksums.

## A second progs beside the server's

`src/core/progs/progs_state.ts` holds a VM in one `qcvm_t`, modelled on Ironwail's.
Icaro follows Ironwail: two `qcvm_t` objects (`sv_qcvm`, `cl_qcvm`) and a
switch.

- `export let qcvm` is written only by its `set_qcvm` setter in
  `progs_state.ts`, which `PR_SwitchQCVM` there calls, mirroring Ironwail's
  global `qcvm`. Importers see the new object through the live binding. Both
  objects are built by one function, so they have one shape and the
  interpreter's loads stay monomorphic. This avoids passing a VM argument
  through some 300 call sites.
- Deviation: Ironwail has no active VM outside a switch. Icaro keeps the
  server's VM active by default, so server code does not change. Every CSQC call
  is a switch, the call and a switch back in a `finally`, and a `Host_Error`
  inside it also resets that VM's stack depth.
- No CSQC call while server QuakeC is running (its stack depth is above 0); that
  frame draws the classic HUD, as Ironwail's `Sbar_Draw` does when a VM is
  already active (`!qcvm`). It happens: during signon `Con_Printf` redraws the
  screen (`src/core/console/console_host.ts`), a server builtin's print
  included. `Host_Error` resets
  both depths.
- Gate: `server_bench` checksums and times, before and after. If a `let` binding
  costs measurably, keep `const qcvm` and copy the fields on a switch.

State that is per VM (held in `qcvm`, or reached through it), and what stays
outside (the client's builtin table is in `cl_csqc.ts`):

| Where                    | State                                                                            | Why it must be per VM                                              |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `pr_exec.ts`             | call stack, depth, local stack                                                   | Ironwail keeps them in `qcvm`                                      |
| `progs.ts`               | temp-string index, zone lists                                                    | offsets into one VM's string table                                 |
| `progs.ts`               | `G_VECTOR` views                                                                 | keyed on `pr_globals_float`: every switch would rebuild (allocate) |
| `pr_edict.ts`            | field, global and function name indexes                                          | keyed on the def tables: every switch would rebuild                |
| `pr_edict.ts`            | `pr_extfields`                                                                   | server only                                                        |
| `pr_builtins.ts`         | `qctoken`                                                                        | tokens from one program must not reach the other                   |
| `pr_cmds.ts`             | the builtin table                                                                | a second table, `csqc` slots; unlisted numbers stay `PF_Fixme`     |
| `pr_cmds.ts`             | `sv_customstats`                                                                 | server only: loading `csprogs.dat` must not clear it               |
| `progs.ts`, `pr_exec.ts` | `server_context.sv.edicts` in `EDICT_NUM`, `PROG_TO_EDICT` and the edict opcodes | each VM has its own edict table                                    |

- Edicts: the HUD set has no `spawn`, so the client VM allocates the world edict
  only (deviation: Ironwail allocates `max_edicts`). The "assignment to world
  entity" check stays a server-VM check.
- Globals and fields: `pr_global_struct` and `entvars` come from the same
  `progdefs` as the server's. The CSQC globals (`cltime`, `clframetime`,
  `maxclients`, `intermission`, `intermission_time`, `player_localnum`,
  `player_localentnum`) are found by name once, at load, and the offsets kept.
  `view_angles`, `clientcommandframe` and `servercommandframe` are not looked
  up: the HUD set never writes them, as in Ironwail.
- The loader has one parse (`pr_file.ts`), whose result replaces the active
  VM's program in one step, so a bad file never leaves half a program in it. The server's
  `PR_LoadProgs` adds the server-only steps (`pr_effects_mask`,
  `sv_customstats`, extension fields). `PR_LoadClientProgs` loads `csprogs.dat`
  and is not fatal: a wrong version or CRC, or a malformed file, prints a
  message and leaves the classic HUD.
- A run error in CSQC is `Host_Error`, as in Ironwail. `cl_nocsqc 1` is the way
  out.
- Console commands (`edicts`, `profile`) keep acting on the server VM.

## Loading

Follows `host.c CL_LoadCSProgs`.

- When: in `CL_SignonReply`, before `prespawn` is sent (`cl_main.ts`).
  `CSQC_Shutdown` and unloading happen in `CL_ClearState`, in `Host_ClearMemory`
  and (deviation) in `CL_Disconnect` before the server's cvar changes are
  undone. `Host_Error` drops the program without running more of it, and so does
  any error thrown inside it. Recalculate the refdef after either.
- Only if `pr_checkextension` is set, `cl_nocsqc` is not, and the client has a
  renderer. Deviation: the headless host and agents load no client VM, so their
  state and checksums do not change.
- File: `csprogs.dat` if it has `CSQC_DrawHud` or `CSQC_DrawScores`, else
  `progs.dat` if it has `CSQC_DrawHud`. Without `CSQC_DrawHud` the load is
  abandoned.
- Then set `maxclients`, `time`, `mapname`, `total_monsters`, `total_secrets`,
  `deathmatch`, `coop`, `player_localnum` and the world edict's `solid`,
  `modelindex`, `model`, `mins`, `maxs` and `message`, and call
  `CSQC_Init(0, "Icaro", version)`.
- The load is synchronous, so a loose `csprogs.dat` must be in memory by then:
  it is read when its game directory mounts (below).

### A prerequisite: loose `progs.dat`

Copper ships `progs.dat` and `csprogs.dat` loose beside its pak, so they must
be searched before the directories below. Before part f Icaro searched every
pak before any loose file, so it ran id's QuakeC under Copper; the Copper rows
of the fidelity baseline's tour were made that way.

Part f gave those two names, and no others, their directory's place in the
search path. Since then every loose file in a game directory has it, and in
Quakespasm-Spiked's order: the directory's loose files, then its paks, then the
directory below (`src/core/pak/pak_fs.ts`). Over HTTP a browser reads the
directory's `icaro-files.json` listing; without one it asks for the two progs
files of a directory other than the base.

## What a remote server may make a client load

Nothing new. The code is the player's; only the data is the server's.

- The file name is fixed (`csprogs.dat`, else `progs.dat`) and is read only from
  the game directories the client itself mounted: the site's own files or the
  player's stored ones. The server cannot name, send or choose a progs. Contrast
  the lazy map fetch, where the server names a file under a checked path.
- FTE's `csprogs` download is not ported, and Ironwail has none.
- The server chooses when the program starts (signon) and what it reads: stats,
  player names and scores, map name, `deathmatch`, `coop`.

Because server data flows into the program, its outputs are gated when the
server is not the player's own (`CL_StuffTextIsLocal()` false, which includes
demos). On the player's own server they behave as in Ironwail.

| Builtin or feature | Ironwail                      | Icaro, remote server or demo                                                                                      |
| ------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `localcmd` #46     | `Cbuf_AddText`                | whole lines through `Cbuf_AddUntrustedQCText` (`SERVER_OK` only), plus `cmd`, whose text goes only to that server |
| `cvar_set` #72     | any cvar                      | `SERVER_OK` cvars only, not saved, restored on disconnect, as a stuffed command                                   |
| `registercommand`  | adds a command, never removed | refuses existing names; capped; removed at shutdown (deviation, local too)                                        |
| `autocvar_`        | creates the cvar if missing   | the same: an existing cvar is only read; a created one is never saved                                             |
| `break` #6         | crashes on purpose            | prints (deviation, local too)                                                                                     |
| `cvar` #45         | reads any cvar                | the same: a value can leave only through `cmd`, if the player's own program sends it                              |

The `cmd` allowance goes inside the server-text gate in
`src/core/console/cmd_system.ts` (fed by `src/core/console/cbuf.ts` and
re-exported via `src/core/console/cmd.ts`), so that a `;` cannot carry an
unlisted command past it. Tests cover that.

## Custom stats

Both mods' HUDs read stats the server registers with `clientstat`/`addstat`
(#232). This also matters before any HUD: Copper's server, finding
`pr_checkextension` set, sends its screen tints as stats instead of stuffing
`v_cshift`, so once its own `progs.dat` loads, the tints are lost until its HUD
draws them.

The transport is Ironwail's, so that its demos on the protocols Icaro reads keep
working and `PROTOCOL_ICARO` needs no change.

- Server (`SV_CalcStats`, `SV_WriteStats`): only registered stats, from number
  11 up, only on change, with each client's last values cleared whenever
  serverinfo is sent. Below 32 an integer goes as `svc_updatestat`; otherwise,
  and for every stat from 32 up, as stuffed text `//st <n> <value>` or
  `//sts <n> "<string>"`. Both mods' stats are all from 32 up. With nothing
  registered the stream is byte-identical. No allocation per frame unless a
  value changes.
- Deviations: values go only to spawned clients (`Host_Spawn_f` clears the
  message, which would lose a value already recorded as sent); a field outside
  the edict is skipped; in a `//sts` string, `"` is sent as `'` and the string
  is cut at 1000 characters.
- `clientstat` refuses `ev_string`, as Ironwail and Quakespasm-Spiked do, so
  AD's `addstat` of its four key names (stats 50 to 53) sends nothing. AD's
  `csprogs.dat` declares `getstats` but never calls it, so its HUD loses
  nothing. The `//sts` writer and parser handle a string stat.
- Client: `cl.stats` holds 256, with `cl.statsf` and `cl.statss` beside it,
  mirrored where Ironwail mirrors them, including `stats[STAT_ITEMS]`. That is
  number 15, which the NetQuake server uses for its ping (`STAT_PING`), so the
  client keeps a received ping in `cl.server_ping`.
- `//st` and `//sts` are data, not commands: `CL_ParseStuffText` parses them
  itself and they never reach the command buffer, from any server. An index out
  of range is a `Host_Error`. Other `//` lines behave as before (comments).
- `agent.ts` hashes the first 32 stats and keeps doing so; bench checksums do
  not change.

## The first builtin set

Ironwail's whole client table (`pr_cmds.c`):

- Client only: `iscachedpic` 316, `precache_pic` 317, `drawgetimagesize` 318,
  `drawcharacter` 320, `drawrawstring` 321, `drawpic` 322, `drawfill` 323,
  `drawsetcliparea` 324, `drawresetcliparea` 325, `drawstring` 326,
  `stringwidth` 327, `drawsubpic` 328, `getstati` 330, `getstatf` 331,
  `getstats` 332, `getplayerkeyvalue` 348, `getplayerkeyfloat` (bound by name),
  `registercommand` 352.
- Shared with the server: the math, string, cvar, token and `sprintf` builtins
  Ironwail registers for both VMs. Icaro has them in `src/core/progs/pr_builtins.ts`,
  for both tables to use.
- Everything else, the world and entity builtins included, is `PF_Fixme`.

`getplayerkeyvalue` takes a negative index as a place in frag order; the client
VM sorts for itself, since core may not import the game's `sbar.ts`.

## Drawing, and the classic HUD

The CSQC canvas is the screen from its top left, scaled by
`CLAMP(1, scr_sbarscale, width / 320)`, which is what `Draw_SetCanvasScale`
already does for the status bar. `drawsetcliparea` has `Draw_SetClipRect`.
`gl_draw.ts` has the rest: `Draw_SubPicScaled` (a pic or part of one at any
size, in a colour with alpha), `Draw_CharacterEx`, `Draw_RawStringEx`,
`Draw_MarkupStringEx`, `Draw_GetStringWidth`, `Draw_FillEx` and
`Draw_CachePicQC`. Tinted copies are cached in a fixed number of slots
(`draw_tint.ts`), never made each frame; a missing pic is remembered, not
retried or printed each frame. `gfx/name` with no extension is a `gfx.wad` lump,
as in `DrawQC_CachePic`. A bare name also finds a wad pic the engine has already
loaded (the status bar's `ibar`), as Ironwail's one cache of pics does. A name
that isn't a wad pic and has no extension, or ends in `.tga` or `.png`, also
finds an image file of that name, as in Quakespasm-Spiked's `Draw_TryCachePic`
(Ironwail reads qpics only). A `.png` is blank until the browser has decoded it,
and an image in a lazily opened pak is no pic until it has been fetched. `.jpg`
is not read, and a `.lmp` is not replaced by an image of its name.

The gates. With no client program loaded, each one does what it does today:

| Where                               | With `CSQC_DrawHud` loaded                                                                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Sbar_Draw` (`sbar.c Sbar_Draw`)    | before the intermission test: `CSQC_DrawHud(virtsize, showscores)`; then `CSQC_DrawScores` if present and no menu is open, else, in deathmatch with scores shown or the player dead, the engine's overlay; return |
| `Sbar_IntermissionOverlay`          | set `intermission`, `intermission_time`; call `CSQC_DrawScores`                                                                                                                                                   |
| `Sbar_FinaleOverlay`                | unchanged (not hooked)                                                                                                                                                                                            |
| `SCR_HudLines` (`gl_screen_hud.ts`) | 0 lines: the view is full height                                                                                                                                                                                  |

All three `drawHud` calls in `gl_screen.ts` (play, loading, quit dialog) reach
`Sbar_Draw` through `SCR_DrawSbar`, so none needs its own test. The modern HUD
styles (`hudstyle`) are inside the replaced path. `drawIntermission` calls
`Sbar_IntermissionOverlay` directly, so that path sets the CSQC canvas itself.
The touch controls ask `Sbar_GetFootprint` where the status bar is; with a
client program they must not assume the classic one.

Before the calls, set `time`, `frametime`, `cltime`, `clframetime`,
`player_localentnum` and the other CSQC globals, as `Sbar_Draw` does in
Ironwail.

## The cut of 7.10

Each part is one PR of at most about 20 files, keeps `deno task ci`, `layers`
and `smoke` green and the bench checksums unchanged. CI has no QuakeC compiler,
so the "small test progs" is built by a synthetic progs writer in `tests/`, as
`tools/formats/synthetic_bsp.js` does for maps; no `.dat` is committed.

| Part | What                                                                                                                                                                          | Files (about)                                                                                             | Tests                                                                                                                  | Browser check                              |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| a    | Move the shared builtins out of `core/server/pr_cmds.ts`. Mechanical, no behaviour change; its own PR                                                                         | `pr_cmds.ts`, new `core/pr_builtins.ts`, importers (8)                                                    | existing                                                                                                               | none (smoke)                               |
| b    | The second VM: `qcvm` switch, per-VM state, split non-fatal loader                                                                                                            | `progs_state`, `progs`, `pr_exec`, `pr_edict`, `pr_cmds`, `pr_builtins`, synthetic writer, tests (10)     | two progs run alternately with separate stacks, strings and indexes; bad header is not fatal; `server_bench`           | none (smoke)                               |
| c    | Custom stats, server and client                                                                                                                                               | `sv_main`, `pr_cmds`, `server`, `client`, `cl_parse`, `engine_defs`, `quakedef`, tests (10)               | server to client round trip of each type; `//st` never runs a command; bounds; stream unchanged with none registered   | classic HUD on id1 or LibreQuake           |
| d    | The 2D draw functions                                                                                                                                                         | `gl_draw`, canvas helpers, tests (5)                                                                      | against a recording canvas context; no new canvas on a repeated draw                                                   | classic HUD and menus unchanged            |
| e    | The HUD: load and shutdown, client builtins, `cl_nocsqc`, the gates, the trust rules                                                                                          | new `core/client/cl_csqc`, `cl_main`, `cmd`, `cvar`, `sbar`, `gl_screen_hud`, input footprint, tests (14) | each gate with and without a test program; each trust row, `;` included; error unloads cleanly; headless loads nothing | test program's HUD; classic HUD without it |
| f    | **Copper**: loose `progs.dat` and `csprogs.dat` in reference order                                                                                                            | `pak`, `engine_start`, `game_server`, `headless_host`, tests (8)                                          | search order; a loose-file game directory                                                                              | Copper: HUD, scores, keys, tints           |
| g    | **Arcane Dimensions**: external images in the HUD, `autocvar_`, `SV_ParseClientCommand` (`sv_user.c`; AD's `CSQC_Init` reports itself with `cmd`, and Icaro has no such hook) | `cl_csqc`, `sv_user`, `pr_edict`, `image`, tests (8)                                                      | the hook, `spawn`/`prespawn`/`begin` excluded; a TGA and PNG HUD pic                                                   | AD: HUD, scores, a map with its keys       |

Order: a, b, then c and d in either order, e, f, g. Part f changes which
`progs.dat` Copper runs, so it lands after c and e, or Copper loses its tints.

Part f and step 7.14 both change `pak.ts` in Wave D: whichever starts second
waits for the first. For part e's browser check, the synthetic writer builds a
test `csprogs.dat` into a throwaway game directory's `pak0.pak` (a directory
needs one to mount) in the data folder; nothing of it is committed.

## Decided on 2026-12-03

The maintainer approved the cut of 7.10 into parts a to g, and decided:

1. A remote server's CSQC `localcmd` may run `cmd`, as well as the `SERVER_OK`
   commands: `cmd` only sends text back to the server the client is connected
   to.
2. Part f (loose `progs.dat` and `csprogs.dat`) stays in 7.10 and lands after
   parts c (custom stats) and e (the HUD), so Copper keeps its screen tints.
3. The second VM is `export let qcvm` with a `set_*` setter, mirroring
   Ironwail's global `qcvm` and `PR_SwitchQCVM`, per AGENTS.md's rule on
   module-export globals.

Checked for part g, with AD 1.81 from the data folder:

- AD's `CSQC_Init` sends `cmd csqcping`. Its server's `SV_ParseClientCommand`
  sets `self.ext_csqc` for that and passes every other command to
  `clientcommand`.
- The ping arrives before `spawn`, whose `Host_Spawn_f` clears the player's
  fields, flag included. So AD refuses its custom-HUD impulse (178) with "Custom
  HUDS not supported!". From their source (not run), Ironwail and
  Quakespasm-Spiked clear the fields too, and Ironwail loads CSQC just before
  `prespawn`. Typing `cmd csqcping` after spawning enables the HUDs until the
  next map. Open for the maintainer: keep this, or hold a `cmd` from `CSQC_Init`
  until signon has finished.
- Its `csprogs.dat` names only `.lmp` HUD pics, no TGA or PNG.
