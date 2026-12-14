# CSQC HUD design (December 2026)

Built; status and open work: [quakec](../wiki/quakec.md). Full text with history: `git show fe7b366:docs/design/csqc-design-2026-12.md`.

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
`Parse_*` stay out.

## A second progs beside the server's

`src/vm/progs_state.ts` holds a VM in one `qcvm_t`, modelled on Ironwail's.
Icaro follows Ironwail: two `qcvm_t` objects (`sv_qcvm`, `cl_qcvm`) and a
switch.

- `export let qcvm` is written only by its `set_qcvm` setter in
  `progs_state.ts`, which `prSwitchQCVM` there calls, mirroring Ironwail's
  global `qcvm`. Importers see the new object through the live binding. Both
  objects are built by one function, so they have one shape and the
  interpreter's loads stay monomorphic. This avoids passing a VM argument
  through some 300 call sites.
- Deviation: Ironwail has no active VM outside a switch. Icaro keeps the
  server's VM active by default, so server code does not change. Every CSQC call
  is a switch, the call and a switch back in a `finally`, and a `hostError`
  inside it also resets that VM's stack depth.
- No CSQC call while server QuakeC is running (its stack depth is above 0); that
  frame draws the classic HUD, as Ironwail's `Sbar_Draw` does when a VM is
  already active (`!qcvm`). It happens: during signon `conPrintf` redraws the
  screen (`src/console/console_host.ts`), a server builtin's print
  included. `hostError` resets
  both depths.

State that is per VM (held in `qcvm`, or reached through it), and what stays
outside (the client's builtin table is in `program.ts`):

| Where                    | State                                                                            | Why it must be per VM                                              |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `exec.ts`             | call stack, depth, local stack                                                   | Ironwail keeps them in `qcvm`                                      |
| `progs.ts`               | temp-string index, zone lists                                                    | offsets into one VM's string table                                 |
| `progs.ts`               | `prGlobalVector` views                                                                 | keyed on `pr_globals_float`: every switch would rebuild (allocate) |
| `edict.ts`            | field, global and function name indexes                                          | keyed on the def tables: every switch would rebuild                |
| `edict.ts`            | `pr_extfields`                                                                   | server only                                                        |
| `builtins/core.ts`         | `qctoken`                                                                        | tokens from one program must not reach the other                   |
| `server_builtins.ts`             | the builtin table                                                                | a second table, `csqc` slots; unlisted numbers stay `pfFixme`     |
| `server_builtins.ts`             | `sv_customstats`                                                                 | server only: loading `csprogs.dat` must not clear it               |
| `progs.ts`, `exec.ts` | `server_context.sv.edicts` in `prEdictNum`, `prProgToEdict` and the edict opcodes | each VM has its own edict table                                    |

- Edicts: the HUD set has no `spawn`, so the client VM allocates the world edict
  only (deviation: Ironwail allocates `max_edicts`). The "assignment to world
  entity" check stays a server-VM check.
- Globals and fields: `pr_global_struct` and `entvars` come from the same
  `progdefs` as the server's. The CSQC globals (`cltime`, `clframetime`,
  `maxclients`, `intermission`, `intermission_time`, `player_localnum`,
  `player_localentnum`) are found by name once, at load, and the offsets kept.
  `view_angles`, `clientcommandframe` and `servercommandframe` are not looked
  up: the HUD set never writes them, as in Ironwail.
- The loader has one parse (`progs_load.ts`), whose result replaces the active
  VM's program in one step, so a bad file never leaves half a program in it. The server's
  `prLoadProgs` adds the server-only steps (`pr_effects_mask`,
  `sv_customstats`, extension fields). `prLoadClientProgs` loads `csprogs.dat`
  and is not fatal: a wrong version or CRC, or a malformed file, prints a
  message and leaves the classic HUD.
- A run error in CSQC is `hostError`, as in Ironwail. `cl_nocsqc 1` is the way
  out.
- Console commands (`edicts`, `profile`) keep acting on the server VM.

## Loading

Follows `host.c CL_LoadCSProgs`.

- When: in `clSignonReply`, before `prespawn` is sent (`connection.ts`).
  `CSQC_Shutdown` and unloading happen in `clClearState`, in `hostClearMemory`
  and (deviation) in `clDisconnect` before the server's cvar changes are
  undone. `hostError` drops the program without running more of it, and so does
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
  `CSQC_Init(fullcsqc, "Icaro", version)`: `fullcsqc` is 1 when the
  program is the server's own (its `comBlockChecksum` and size match the
  hello's, or the stream is a 15, 666 or 999 demo), else 0, and only a full
  program gets `CSQC_Parse_StuffCmd`.
- The load is synchronous, so a loose `csprogs.dat` must be in memory by then:
  it is read when its game directory mounts (below).

### A prerequisite: loose `progs.dat`

Copper ships `progs.dat` and `csprogs.dat` loose beside its pak, so they must
be searched before the directories below.

Every loose file in a game directory has its directory's place in the search
path, in Quakespasm-Spiked's order: the directory's loose files, then its paks, then the
directory below (`src/fs/virtual_fs.ts`). Over HTTP a browser reads the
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
server is not the player's own (`clStuffTextIsLocal()` false, which includes
demos). On the player's own server they behave as in Ironwail.

| Builtin or feature | Ironwail                      | Icaro, remote server or demo                                                                                      |
| ------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `localcmd` #46     | `Cbuf_AddText`                | whole lines through `cbufAddUntrustedQCText` (`SERVER_OK` only), plus `cmd`, whose text goes only to that server; a line that runs `cmd` is held until `begin` has been sent, whoever's server it is |
| `cvar_set` #72     | any cvar                      | `SERVER_OK` cvars only, not saved, restored on disconnect, as a stuffed command                                   |
| `registercommand`  | adds a command, never removed | refuses existing names; capped; removed at shutdown (deviation, local too); its line goes to `CSQC_ConsoleCommand` |
| `autocvar_`        | creates the cvar if missing   | the same: an existing cvar is only read; a created one is never saved                                             |
| `break` #6         | crashes on purpose            | prints (deviation, local too)                                                                                     |
| `cvar` #45         | reads any cvar                | the same: a value can leave only through `cmd`, if the player's own program sends it                              |

The `cmd` allowance goes inside the server-text gate in
`src/console/cmd_system.ts` (fed by `src/console/cbuf.ts` and
re-exported via `src/console/cmd.ts`), so that a `;` cannot carry an
unlisted command past it. Tests cover that.

## Custom stats

Both mods' HUDs read stats the server registers with `clientstat`/`addstat`
(#232). This also matters before any HUD: Copper's server, finding
`pr_checkextension` set, sends its screen tints as stats instead of stuffing
`v_cshift`, so once its own `progs.dat` loads, the tints are lost until its HUD
draws them.

The transport is Ironwail's, so that its demos on the protocols Icaro reads keep
working and `PROTOCOL_ICARO` needs no change.

- Server (`svCalcStats`, `svWriteStats`): only registered stats, from number
  11 up, only on change, with each client's last values cleared whenever
  serverinfo is sent. Below 32 an integer goes as `svc_updatestat`; otherwise,
  and for every stat from 32 up, as stuffed text `//st <n> <value>` or
  `//sts <n> "<string>"`. Both mods' stats are all from 32 up. With nothing
  registered the stream is byte-identical. No allocation per frame unless a
  value changes.
- Deviations: values go only to spawned clients (`hostSpawnF` clears the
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
- `//st` and `//sts` are data, not commands: `clParseStuffText` parses them
  itself and they never reach the command buffer, from any server. An index out
  of range is a `hostError`. Other `//` lines behave as before (comments).
- `api.ts` hashes the first 32 stats and keeps doing so; bench checksums do
  not change.

## The first builtin set

Ironwail's whole client table (`pr_cmds.c`):

- Client only: `iscachedpic` 316, `precache_pic` 317, `drawgetimagesize` 318,
  `drawcharacter` 320, `drawrawstring` 321, `drawpic` 322, `drawfill` 323,
  `drawsetcliparea` 324, `drawresetcliparea` 325, `drawstring` 326,
  `stringwidth` 327, `drawsubpic` 328, `getstati` 330, `getstatf` 331,
  `getstats` 332, `getplayerkeyvalue` 348, `getplayerkeyfloat` (bound by name),
  `registercommand` 352; and, with the console and event hooks of
  [csqc-full-design](csqc-full-design.md) PR 1: `error` 10, `objerror` 11,
  `freepic` 319, `cprint` 338, `print` 339, `keynumtostring` 340,
  `stringtokeynum` 341, `getkeybind` 342, `isdemo` 349, `isserver` 350,
  `serverkey` 354, `findkeysforcommand` 521, and `serverkeyfloat` and
  `findkeysforcommandex` (bound by name). `serverkey` also answers `*csprogs`
  and `*csprogssize` from the hello (PR 3).
- Shared with the server: the math, string, cvar, token and `sprintf` builtins
  Ironwail registers for both VMs. Icaro has them in `src/vm/builtins/core.ts`,
  for both tables to use.
- Everything else, the world and entity builtins included, is `pfFixme`.

`getplayerkeyvalue` takes a negative index as a place in frag order; the client
VM sorts for itself, since core may not import the game's `status_bar.ts`.

## Drawing, and the classic HUD

The CSQC canvas is the screen from its top left, scaled by
`CLAMP(1, scr_sbarscale, width / 320)`, which is what `drawSetCanvasScale`
already does for the status bar. `drawsetcliparea` has `drawSetClipRect`.
`text.ts`, `pics.ts` and `primitives.ts` have the rest: `drawSubPicScaled` (a pic or part of one at any
size, in a colour with alpha), `drawCharacterEx`, `drawRawStringEx`,
`drawMarkupStringEx`, `drawGetStringWidth`, `drawFillEx` and
`drawCachePicQC`. A colour is a vertex colour of the 2D command list, so
nothing is tinted or copied; a missing pic is remembered, not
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
| `sbarDraw` (`sbar.c Sbar_Draw`)    | before the intermission test: `CSQC_DrawHud(virtsize, showscores)`; then `CSQC_DrawScores` if present and no menu is open, else, in deathmatch with scores shown or the player dead, the engine's overlay; return |
| `sbarIntermissionOverlay`          | set `intermission`, `intermission_time`; call `CSQC_DrawScores`                                                                                                                                                   |
| `sbarFinaleOverlay`                | unchanged (not hooked)                                                                                                                                                                                            |
| `scrHudLines` (`status_hud.ts`) | 0 lines: the view is full height                                                                                                                                                                                  |

All three `drawHud` calls in `screen/screen.ts` (play, loading, quit dialog) reach
`sbarDraw` through `scrDrawSbar`, so none needs its own test. The modern HUD
styles (`hudstyle`) are inside the replaced path. `drawIntermission` calls
`sbarIntermissionOverlay` directly, so that path sets the CSQC canvas itself.
The touch controls ask `sbarGetFootprint` where the status bar is; with a
client program they must not assume the classic one.

Before the calls, set `time`, `frametime`, `cltime`, `clframetime`,
`player_localentnum` and the other CSQC globals, as `Sbar_Draw` does in
Ironwail.

## Decided on 2026-12-03

The maintainer decided:

1. A remote server's CSQC `localcmd` may run `cmd`, as well as the `SERVER_OK`
   commands: `cmd` only sends text back to the server the client is connected
   to.
2. Part f (loose `progs.dat` and `csprogs.dat`) stays in 7.10 and lands after
   parts c (custom stats) and e (the HUD), so Copper keeps its screen tints.
3. The second VM is `export let qcvm` with a `set_*` setter, mirroring
   Ironwail's global `qcvm` and `PR_SwitchQCVM`, per AGENTS.md's rule on
   module-export globals.

Checked with AD 1.81 from the data folder:

- AD's `CSQC_Init` sends `cmd csqcping`. Its server's `SV_ParseClientCommand`
  sets `self.ext_csqc` for that and passes every other command to
  `clientcommand`.
- The ping arrives before `spawn`, whose `hostSpawnF` clears the player's
  fields, flag included. So AD refuses its custom-HUD impulse (178) with "Custom
  HUDS not supported!". From their source (not run), Ironwail and
  Quakespasm-Spiked clear the fields too, and Ironwail loads CSQC just before
  `prespawn`. Typing `cmd csqcping` after spawning enables the HUDs until the
  next map. Open for the maintainer: keep this, or hold a `cmd` from `CSQC_Init`
  until signon has finished.
- Its `csprogs.dat` names only `.lmp` HUD pics, no TGA or PNG.
