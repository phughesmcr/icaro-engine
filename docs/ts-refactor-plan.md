# TypeScript refactor plan

Conventions and area-by-area roadmap for making `src/` idiomatic TypeScript
without changing how Quake content plays. Grounded in `AGENTS.md` ("Behaviour
and names, not structure").

## Ground rules

- **Behaviour stays, C names go**: ported code keeps its reference's observable
  behaviour, cvar/console names, QuakeC builtins/fields, and `Origin:`
  provenance header line. Internal names become TypeScript names, each citing
  its C name with `@see` (AGENTS.md, Names).
- **Keep C structure where it is the behaviour**: entity link and iteration
  order, float32 rounding (`Math.fround`), QuakeC VM memory semantics, and wire,
  demo and save formats do not change.
- **A new check is a behaviour change**: one that rejects content `dev` accepts
  needs a reference that rejects it too, or a reason in a comment and the PR
  body. Damaged content raises `COM_HostError`, not `Sys_Error`, unless the
  reference's own check is fatal.
- **No `src/` layer regressions**: every refactor respects the five layers
  (`platform/`, `core/`, `render/`, `games/`, `app/`) checked by
  `deno task layers`.
- **Small, bisectable PRs**: one area (or cohesive half of an area) per PR, with
  no unrelated formatting or file-move churn mixed in.

## Type-check configuration

Root `deno.json` and workspace member `server/deno.json` both enable:

- `strict: true`
- `noFallthroughCasesInSwitch: true`
- `noImplicitReturns: true`

`deno task check` explicitly includes `src/core/server/*.ts` alongside the other
`src/` directories so server modules are checked directly, not only
transitively.

Deferred or excluded options:

- `exactOptionalPropertyTypes` is deferred: current structs copy optional
  properties across fields (for example `cvar_t.source_before_server` and
  `CvarDesc` booleans). Revisit once area refactors tighten optional fields.
- `noUncheckedIndexedAccess` is excluded globally: fixed-length vectors,
  palettes, and typed arrays (`vec[0]`, `rgb[0]`, `Float32Array`) are everywhere
  in Quake math and rendering, and requiring `!` on every indexed read adds
  noise without catching real bugs.

## Idiomatic TypeScript conventions

1. **Preserve V8 layouts with `declare` on hot structs**: classes instantiated
   frequently or populated from plain descriptors (`cvar_t`, `edict_t`,
   `entity_t`, BSP/model structs) keep `declare` field declarations so TS emits
   no `defineProperty` initializers that perturb hidden classes or clobber
   descriptor fields.
2. **Zero hot-path allocations (Golden Rule #4)**: pre-allocate module-level
   scratch buffers and typed arrays (`Uint8Array`, `Int32Array`, `Float32Array`)
   with integer indices instead of boxed `number[]` or per-frame objects.
3. **`as const` literal unions + exhaustive `switch`**: prefer `const` values
   plus union types (`export const src_client = 0 as const; export type
   cmd_source_t = typeof src_client | typeof src_command;`) over TypeScript
   `enum`. In switches over closed unions, assert `never` in `default` so new
   variants fail at compile time.
4. **Explicit parameters over ambient globals (wrapper-then-retire)**: replace
   globals that stand in for arguments (`host_client`, `com_token`,
   `cmd_state.Cmd_AddCommand`) in two steps when callers are spread across
   modules: first add the explicit parameter with a thin compatibility wrapper
   (or default), migrate callers, then retire the wrapper and ambient slot.
5. **`Map` / `Set` over intrusive `.next` lists**: replace singly-linked C lists
   and linear searches with `Map` or `Set` while preserving observable order
   where players, configs, or tests depend on it (newest-first for
   `Cvar_WriteVariables` and `alias` listing, registration order for
   `Cmd_ClientNames`, sorted output for `cmdlist`/`cvarlist`). Keep intrusive
   links only where link order is the simulation behaviour (for example
   `world.ts` area links).
6. **Typed dependency interfaces over mutable `*_SetExternals` bags**: prefer
   explicit `init(deps)` parameters or once-initialized typed port interfaces
   over mutable partial callback bags. Where multi-stage boot or unit tests
   still need partial registration, check fields with explicit `!== undefined`
   and delete dead fields.
7. **Typed error classes over `.message` matching**: throw and narrow with
   `instanceof` on dedicated error classes (`HostError`, `SysError`, format
   errors) rather than matching error message substrings.
8. **Strict checks and explicit public return types**: follow Golden Rule #2
   (`x !== null`, `x !== undefined`, explicit numeric comparisons instead of
   falsy checks) and annotate return types on exported functions.
9. **Classes only where the game needs them**: group module-private state into
   typed objects (`ext`, `runtime`) rather than scattered `let`s. Add a class
   when the game needs more than one instance, or when it replaces the old code
   instead of wrapping it; being easier to unit-test is not enough. Keep
   reference-named module exports (`Con_*`, `Cmd_*`, `Cvar_*`) and zero-import
   `*_state.ts` cycle-breakers; avoid `static`-only singleton wrapper classes.
   Wave 1 was written before this rule: simplify its classes where they get in
   the way, not in a sweep.
10. **Documentation & internal naming**:
    - Give each refactored file a top-level `/** ... @module */` JSDoc header
      with a concise module synopsis (1–3 sentences preserving key
      architectural, cycle-breaker, and web-deviation notes), `Origin: <sources>`
      within the first 15 lines (`deno task layers --origins` matches both
      `// Origin:` and JSDoc ` * Origin:`), and a `@module` tag.
    - Add `/** */` JSDoc where the name and type don't already explain a
      declaration: behaviour that isn't obvious, units and ranges, the upstream
      reference (`WinQuake/cmd.c`, `Ironwail cvar.c`), and web-only deviations.
      Don't restate the signature. Convert legacy `// Foo_f -- author` headers
      that still say something to `/** */`, and remove section banners and stale
      C-era comments.
    - Keep `//` for inline notes, deviation callouts, and algorithm steps; omit
      redundant `@param {T}` / `@returns {T}` JSDoc type tags (TypeScript types
      are the source of truth).
    - Use TypeScript names for exports, state fields, module-private state and
      locals; a declaration ported from C cites it with
      `@see <engine path> <C name>` (AGENTS.md, Names). Reserve a leading `_`
      for unused C-parity parameters and `_exhaustive` `never` checks.
    - Optionally run `NO_COLOR=1 deno doc --lint <files>` on refactored areas to
      catch private type references and missing explicit types; ignore its
      missing-JSDoc reports.
11. **Test through what the game calls**: tests use the functions the game
    calls and check what they do, so the structure behind them can change. Don't
    add an export, getter or class only for a test, or test a state the game
    can't reach.

## Phased area-by-area roadmap

Areas follow the grouping in `docs/architecture-plan.md` and move from the
lowest-coupling core modules outward to the browser and renderer:

| Wave | Order | Scope | Main refactor targets |
| --- | --- | --- | --- |
| 1 | 1.1 Console (done) | `src/core/console/` (`cbuf`, `cmd`, `cmd_args`, `cmd_state`, `cmd_system`, `cvar`, `cvar_cmds`, `cvar_registry`, `cvar_state`, `con_buffer`, `con_tab`, `con_draw`, `con_state`, `console`, `console_host`, `console_system`, `sprintf`) | `ConsoleSystem` container (`CvarRegistry`, `CommandSystem`, `ConsoleHost`) + thin facades, `Map`s + `CaseInsensitiveIndex`, chunk-deque `CommandBuffer`, zero-slice `CommandLine`, `cmd_source_t` + `CbufMark` unions, `Cvar_Init(addCommand)` + `cvar_cmds`, `Uint8Array` `ConsoleBuffer`, binary-search `TabCompleter`, DOM-free `ConExternals` |
| 1 | 1.2 Core Common (done) | `src/core/common/` (`common`, `sizebuf`, `msg`, `msg_io`, `msg_state`, `com_args`, `com_args_host`, `com_args_state`, `parse`, `parse_state`, `loc`, `loc_store`, `unicode_translit`, `link`, `path`, `wordwrap`, `con_print`) + `src/core/pak/` (`pak`, `pak_format`, `pak_readers`, `pak_fs`) + `src/core/keys/` (`keys`, `key_state`, `key_tables`, `key_bindings`, `key_editor`, `key_system`) + `host_error`, `mathlib`, `crc`, `zone` | `SizeBuf`, `MSG_Read*`/`MSG_Write*`, `CommandArgs`, `ComParser`, `LocalizationStore`, `PakFileSystem` (`PakError`, O(1) pack index, lazy readers), `KeySystem`/`KeyBindings`/`KeyEditor` (`keydest_t` union, `Uint8Array` `key_lines`, `ReadonlyMap` key lookup, DOM-free clipboard host, tightened `KeyExternals`) + thin C facades, `HostError`/`HostEndGame` classes, `sizebuf_t` bounds, `CRC_Block`, `mathlib`/`zone` cleanup |
| 1 | 1.3 Model (done) | `src/core/model/` (`mod_types`, `model_state`, `model_cache`, `mod_shared`, `model`, `mod_alias`, `mod_sprite`, `bsp_bspx`, `bsp_external`, `bsp_geometry`, `bsp_tree`, `mod_brush`), `bspfile`, `image`, `client/wad` | `ModelCache` with a `Map` from names to slots, `WadFile`, `Image_LoadTGA`/`Image_LoadExternal`, `BspFormat` + `BspLoadContext` + bounds-checked BSP29/`2PSB`/`BSP2`/BSPX/external loaders, discriminated `modtype_t`/`aliasframetype_t` unions, zero `any`/casts/`!` |
| 2 | 2.1 Net (done) | `src/core/net/`, `protocol_defs`, `net_channel` | Two PRs. Driver contracts (done): `net_driver_t` is an interface every driver fills completely, `Init(level)` and `NET_NewQSocket(driver)` replace the `net_driverlevel` global, return codes are `NetReceived`/`NetSent`. Sockets (done): a `Set` of open sockets and a new `qsocket_t` per connection replace the pool's `.next` lists, and `slist`'s two timers replace `PollProcedure`. Left as they are: `svc_`/`clc_` (a byte off the wire can be anything, and the handler table and `default` case cover it), `net_channel` and the wire format |
| 2 | 2.2 Sound (done) | `snd_dma`, `snd_mem`, `cd_audio`, `bgm_tracker` | Two PRs. Sound effects (done): one nullable `SoundOutput` and a `voice` per channel replace separately nullable globals and fields, sounds are found by name in a `Map`, the WAV parser takes its file and offset as parameters, `SoundCallbacks` is complete, and the fake DMA buffer is gone. Music (done; `cd_audio`, `bgm_tracker`, `audio_port`): one `MusicPlayer` (the media element or a tracker module) replaces separate flags and duplicated pause, resume and stop code, the driver starts in one place, the port registers without casts, and the CD drive emulation (`cd`, `-nocdaudio`) is gone. Renaming `cd_audio.ts` waits for a mechanical PR |
| 3 | 3.1 QuakeC (done) | `src/core/progs/`, `cl_csqc` | Two PRs. VM core (done; `progs_state`, `progs`, `pr_exec`, `pr_file`, `pr_print`): the loader reads a whole program before it replaces the VM's, a VM's tables are empty rather than null before one loads, the interpreter prints values directly, and the VM builds the field layout itself, so `pr_profile` keeps only what the game supplies. `tools/bench/qcvm_bench.js` times the interpreter alone. Edicts and builtins (done; `pr_edict`, `pr_builtins`, `pr_sprintf`, `cl_csqc`): an `etype_t` union, with Ironwail's `ev_ext_integer`, that the switches outside the interpreter name in full; the server finds `gravity` and `items2` once per program, as it does `alpha` and `scale`, rather than by name each frame; return types. `pr_cmds` keeps its untyped builtins for its own wave. The active `qcvm` stays a global, as in Ironwail: about 130 builtins read it. The interpreter's `switch` keeps its integer labels, which V8 compiles to a jump table. `HostError` already covers VM errors |
| 3 | 3.2 Server (done) | `src/core/server/`, `host`, `host_cmd` | Three PRs. Server loops (done; `sv_user`, `sv_send`, `sv_main`): the client is a parameter, as in QuakeWorld's server (`SV_ClientThink(client)`, `SV_ReadClientMessage(client)`, `SV_DropClient(client, crash)`, `SV_ClientPrintf(client, ...)`), so no loop sets and restores `host_client`; `host_client` is set only while a client's commands run, and `sv_player` stays a global, since id's `SV_WalkMove` waterjump test and `SV_SetIdealPitch` read it. Client commands (done; `host_cmd`, `sv_user`, `pr_cmds`): `host_client` stays the command context, a deliberate exception to rule 4, since about 90 command reads use it as C does. `SV_ExecuteUserCommand` (QW's name) is the one place that sets it, around a client's command, Ironwail's `SV_ParseClientCommand` hook and `clientcommand`, so it is null outside one (C leaves it past `svs.clients`); commands read it through `Host_CommandClient()`, which throws `NoCommandClientError` there. Types (done): `movetype_t`, read from QuakeC through `SV_MoveType` (`union | -1`), with `SV_Physics_Client`'s switch exhaustive (other comparisons unchanged; there is no solid switch to type); `svs.clients` empty rather than null before `Host_FindMaxClients`; return types on every `pr_cmds` function; and in `world.ts`, which already had return types and no `any`, `moveclip_t`'s vectors non-null, with the area links untouched. `SV_Move`'s `type` stays a number, since it comes from QuakeC |
| 4 | 4.1 Client & Games (done) | `src/core/client/`, `gl_refrag`, `src/games/` | Two PRs. Client state (done): `cl.scores` is empty rather than null until `svc_serverinfo` allocates it; `cl_reconnect`'s dependencies are read through `CLR_Deps()`, which throws `ReconnectNotReadyError` before `CLR_Init`, and its phase is a union; `R_Efrag_Init(cl)` replaces `R_Efrag_SetExternals`, and the efrag walk takes the entity and client state as parameters instead of C's `r_addent`; `Draw_SetExternals` tests its fields explicitly; every client export has a return type, and truthiness tests on numbers are explicit (`!== 0`). `pmove` keeps QuakeWorld's module globals (`QW/client/pmove.c`: `pmove`, `onground`, `waterlevel`, `forward`/`right`/`up`): they are its design, and prediction is a hot path. Games (done): Icaro's HUD fills its picture arrays with null rather than leaving them empty, so it no longer passes `undefined` pictures, and `gl_draw` and `gl_screen` test their objects against null; `gl_draw`'s picture cache is a `Map`; `cl.paused` is a number, as C's `qboolean`; every game export has a return type, and its truthiness tests are explicit. `Sbar_DrawPic` still tests for undefined, because its callers index the picture arrays with stats |
| 4 | 4.2 Renderer (done) | `src/render/` | Two PRs. Explicit entity (done): `r_state.currententity` is gone, as in Ironwail. `R_TextureAnimation(base, frame)` takes the frame, as QuakeSpasm's and Ironwail's do; brush entities pass theirs and the world passes 0. `R_DrawViewModel` keeps its entity in a local, and `BuildSurfaceDisplayList(fa, model)` takes the model that `gl_rsurf`'s `currentmodel` and `r_pcurrentvertbase` held. Resource lifecycles (surveyed, no PR): changing map seven times between lq_e1m1 and lq_e1m2 brings Three.js's geometry and texture counts back to the same values on every visit, on WebGPU and WebGL2. `GL_BuildLightmaps` frees the last map's batches, materials and lightmap atlas, `gl_rmain`'s `R_NewMap` its entity meshes and sprite materials, and `Mod_ClearAll` every non-alias model's textures, as QuakeSpasm's `TexMgr_FreeTexturesForOwner` does; the scratch geometries kept by triangle count are bounded. Left as they are: the second `R_NewMap` (Icaro's scene reset, which `gl_rmisc`'s imports as `R_NewMap_rmain`) and the six disposals in `GL_BuildLightmaps` that C's has not. `glpoly_t.next` and the texture chains stay: they are built at load or relinked each frame without allocating. The TSL node casts stay; they work around Three.js's typings. **Done (#772)**: `gl_water` and `gl_rsurf` test `texinfo` and its texture against null instead of asserting them; `BuildSurfaceDisplayList` and `R_WaterSurfaceGeometry` throw on a face without one, and the draw paths skip it. **Done (#781)**: so are those left in `gl_brush`, `gl_lightmap`, `gl_rlight` and `gl_warp` (`SubdividePolygon` throws on a face without one) |
| 4 | 4.3 Platform, Agent & App (done) | `src/platform/`, `src/core/agent/`, `src/app/` | Two PRs. Ports (done): `Port_Register` (`port_register.ts`) replaces the four `*_RegisterPort` loops and their `as unknown as Record` casts, and throws `UnknownPortHookError` where `NET_RegisterPort` threw; the connect and lobby timeouts are `ConnectTimeoutError` and `LobbyTimeoutError`, which the WebRTC and WebSocket drivers test for instead of the message; `in_web`'s event sink names its four events instead of taking `any`; every platform export has a return type; 30 truthiness tests on nullable objects and numbers are explicit, and 41 stay, mostly feature tests and values a browser supplies (`fullscreenElement`, `movementX`, `getGamepads()`'s slots), plus some strings and callbacks. **Done (#771)**: counted per expression by type, 61 more are explicit (`== null` and `??` on browser objects that may be `null` or `undefined`, `typeof x === "function"` and `!== undefined` on features a browser may lack, `roomId !== null && roomId !== ""` where an empty string means no room), and 22 stay: numbers a browser or a parse supplies (`movementX`, `parseFloat(...) || 0`, `touch_size.value || 1`), legacy numeric gamepad buttons, `getGamepads()` itself, `isContentEditable`, `roomInfo.port` from JSON, and the WebXR rejection reasons. Left out: `vid_state`'s `unknown`s, which stand in for Three.js types because core and the server reach the file; typing them is a choice for later (three casts depend on them). **Done (#772)**: they are `import type`s from three (`XRSession`, `Group`, `ArrayCamera`, `HTMLCanvasElement | OffscreenCanvas`), which the layers check doesn't count; `Con_SetExternals` and `Key_SetExternals` already took the named `ConExternals` and `KeyExternals`, so nothing changed there. Agent and app (done): the agent's six `export let`s (mode, tics, the event log's `event_seq` and `event_read`, the walk graph and its base costs) are fields of `agent_state` (`agent_core.ts`), written in place where the `set_*` setters were; the agent's 26 exports and the app's 11 have return types, with the larger shapes named (`AgentRLSpec`, `AgentScreenRGBA`, `HeadlessSearchPaths`) |

## Verification gates

Every PR runs:

- `deno task layers` (zero new layer or engine-name violations)
- `NO_COLOR=1 deno task ci` (`fmt-check`, `test`, `lint`, `check`)

Additional gates by area:

- **Net & Server (Waves 2.1, 3.2)**: `deno task test-net`, plus
  `deno task netplay <script>` when transport, rate, or prediction logic moves.
  Use a script with `runs: 8` and compare the median of the `mean` in its
  `stable` field (`tools/netplay/README.md`, "Comparing two builds"), not one
  run's mean: with the room's spawns seeded, two builds that behave alike agree
  within about 0.02 on a quiet script, and a 10 % change in the client's ground
  friction shows. A script with `kill`, `setpos` or a respawn measures the
  respawn's distance, which only the seed fixes.
- **Hot paths — Model, QuakeC, Server physics, Client prediction, Renderer
  (Waves 1.3, 3.1, 3.2, 4.1, 4.2)**: `deno task bench-ab` against `origin/dev`
  to confirm zero checksum drift and no frame-time regression.
- **Console drawing, Sound, Client UI, Renderer, Browser Platform (Waves 1.1b,
  2.2, 4.1–4.3)**: `deno task smoke`, `deno task dev-compare` for visual diffs,
  and an `icaro-browser-check` pass for rendering, audio, or touch paths (report
  explicitly under **Not verified** if skipped).
