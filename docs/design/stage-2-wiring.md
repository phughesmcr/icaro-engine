# Stage 2: explicit wiring

Draft, 2026-12-13, against `dev` at `0754922`. The inventory and PR plan for
stage 2 of the [migration plan](structure-migration-plan.md), for the reasons
in root cause 1 of the [structure review](structure-review-2026-12.md). No code
moves with this note.

## In short

- **35 module-scope `*RegisterPort` calls**, the plan's figure. Another 36
  import-time statements wire things by other means.
- **DOM at import time is already clean.** Nothing to remove.
- **The tests can't prove this stage.** A missed registration falls back to a
  silent no-op, so each PR needs the checks under [Proving the gate](#proving-the-gate).
- **Back-edges are fixed by injecting or by moving a symbol.**
- **This plan counts fewer back-edges than the brief and #1134 do.** It
  keeps the 22 imports from `ui/` and `fx/` into `client/`
  (open question 1).

## Names since the plan

| The plan says | Today |
| --- | --- |
| `serverContext` | `src/host/services.ts`, filled by seven other modules |
| `input_port` | `src/platform/ports/input_port.ts` |
| `r_bind` | `src/platform/ports/scene_bind.ts` (`rBound`) |
| register-on-import | the `*RegisterPort` calls, plus [other forms](#other-import-time-wiring) |

`serverContext` was created on purpose
([engine-interfaces](engine-interfaces.md) 3.3, decision 2) to replace the
`SV_*` setters. Stage 2 replaces it in turn.

## Target pattern

[Decision 3](structure-review-2026-12.md) keeps one instance per realm, so
`compose.ts` does not thread objects through call signatures. It calls each
module's install function once, with every dependency.

```ts
// Today: src/net/socket.ts, at module scope
netRegisterPort({ getServer: localServer, szClear, szWrite });
// src/net/framing.ts
export function netRegisterPort(hooks: Partial<NetPort>): void;

// After: src/net/framing.ts takes the whole port
export function netInstall(port: NetPort): void; // Object.assign onto netPort
// src/net/socket.ts only exports localServer, szClear and szWrite.
// The realm's wiring:
netInstall({ getServer: localServer, szClear, szWrite, /* every member */ });
```

- The port object and its defaults stay, so consumers, hot paths and tests
  that swap a member don't change.
- The parameter is not `Partial`, so `deno check` fails on an unwired member.
- Each port exports its defaults, and a root with no provider for a member
  passes that default (`netDefaults.openMainMenu`). Several do real work
  (`conPrintf`, `szClear`, `szWrite`) or return a value, so a new no-op
  would change behaviour.
- A dependency record belongs to the module that reads it. `inputPort` becomes
  one for `in_web` and one for `touch`, not one shared bag.

## Composition roots

| Root | Realm | Registering modules it imports today |
| --- | --- | --- |
| `apps/web/src/engine_start.ts` | page, lazy chunk | 49 |
| `apps/web/src/server_worker.ts` | Worker | 18 |
| `apps/room-server/game_server.ts` | Deno | the Worker's 18 |
| `apps/headless/host.ts`, with the caller's games | Deno | 36: the page's, without the six three.js hooks and seven browser drivers |
| `apps/web/src/main.ts`, `intro.ts` | page, before the engine | 4 and 3, browser drivers only |
| `apps/lobby`, `apps/edge` | | none: no `compose.ts` |

- Server wiring is the same in four realms and client wiring in two, so put
  them in `apps/shared/wire_server.ts` and `wire_client.ts`. Each app's
  `compose.ts` calls those and adds its own drivers (open question 4).
- `apps/web` needs two: `compose.ts` (page) and `compose_worker.ts`. One file
  would pull `render/` and the menus into the Worker's graph.
- The room server's `Dockerfile` copies `src/` and `apps/room-server/`, so
  PR 1 adds `apps/shared/`.
- `src/host/server_worker_link.ts`, which the layer check already holds to
  the app layer, stays where it is in this stage.
- `intro.ts` and `main.ts` must not import the shared wiring, which would load
  the engine with the launcher.

## Inventory

Counted with a TypeScript-AST pass over `src/` and `apps/`, tests excluded.
The `rg` command below reproduces the first set.

### The 35 module-scope port registrations

```sh
rg -n '^(input|net|storage|hostHidden|audio)RegisterPort\(' src
```

| Port | Calls | Files (`src/`, `.ts`) |
| --- | --- | --- |
| input | 18 | `audio/output`, `client/{cl_main,input,session}`, `client/view/view`, `client/csqc/{cl_csqc,input}`, `console/{args,cmd,console,cvar}`, `console/keys/keys`, `host/local_server`, `server/{host_cmd,host_frame}`, `sim/pmove`, `ui/gl_screen`, `ui/menu/dispatch` |
| storage | 6 | `console/{cmd,console,cvar}`, `console/keys/keys`, `fs/game_files`, `server/host_frame` |
| net | 5 | `client/net/reconnect`, `console/keys/keys`, `net/{net_main,socket}`, `ui/menu/join` |
| host hidden | 4 | `console/console`, `host/server_defs`, `net/msg`, `render/dynamic_resolution` |
| audio | 2 | `audio/output`, `fs/game_files` |

`games/quake/status_bar.ts` and `games/icaro/hud.ts` also register
`sbarGetFootprint`, but from their init functions, so the last game initialised
wins. `apps/room-server/game_server.ts` registers `conDebugPort.open` at run
time.

### Port members: providers and readers

`browser/` is `src/platform/browser/`. `cl_pitchspeed` and `cl_yawspeed` are
registered and never read, as is the userdata driver's `openStore`.

#### `inputPort`

| Provider | Members | Read by |
| --- | --- | --- |
| `audio/output` | `sBlockSound`, `sUnblockSound` | `browser/in_web` |
| `audio/output` | `sUnlockAudio` | `browser/touch/touch`, `browser/in_web` |
| `client/cl_main` | `freelook`, `lookstrafe`, `m_forward`, `m_pitch`, `m_side`, `m_yaw`, `sensitivity` | `browser/in_web` |
| `client/csqc/cl_csqc` | `csqcMouse` | `browser/in_web` |
| `client/csqc/input` | `csqcCursor`, `csqcSensitivity` | `browser/in_web` |
| `client/input` | `cl_pitchspeed`, `cl_yawspeed` | **nothing** |
| `client/input` | `clClampPitch`, `cl_backspeed`, `cl_forwardspeed`, `cl_movespeedkey`, `cl_sidespeed`, `inMlook`, `inStrafe` | `browser/in_web` |
| `client/input` | `inAttack`, `inJump`, `inDown` | `browser/touch/touch` |
| `client/session` | `cl`, `cls`, `ca_connected` | `browser/touch/touch`, `browser/in_web` |
| `client/view/view` | `vStopPitchDrift`, `noclipAngleHack` | `browser/in_web` |
| `console/args` | `checkParm` | `browser/in_web` |
| `console/cmd` | `cbufAddText` | `browser/touch/touch`, `browser/in_web` |
| `console/cmd` | `cmdArgc`, `cmdArgv` | `browser/touch/touch_editor` |
| `console/cmd` | `cmdAddCommand` | `browser/touch/touch_editor`, `browser/in_web` |
| `console/console` | `conSetNotifyTop` | `browser/touch/touch` |
| `console/console` | `conPrintf` | `browser/touch/touch_editor`, `browser/in_web` |
| `console/cvar` | `cvarFindVar`, `cvarSetValue` | `browser/touch/touch` |
| `console/cvar` | `cvarRegisterVariable` | `browser/touch/touch`, `browser/in_web` |
| `console/keys/keys` | `getKeyDest`, `keyClearStates`, `keyModalActive`, `getKeybindings` | `browser/in_web` |
| `console/keys/keys` | `keyEvent` | `browser/touch/touch`, `browser/in_web` |
| `games/quake/status_bar`, `games/icaro/hud` | `sbarGetFootprint` | `browser/touch/touch` |
| `host/local_server` | `server` | `browser/touch/touch`, `browser/in_web` |
| `server/host_cmd` | `hostAutoSave`, `hostAutosaveVisible` | `browser/in_web` |
| `server/host_frame` | `getHostFrametime` | `browser/in_web` |
| `sim/pmove` | `movevars` | `browser/in_web` |
| `ui/gl_screen` | `scrFovScale` | `browser/in_web` |
| `ui/menu/dispatch` | `mMouseButton`, `mMousemove`, `mTouchInput`, `menuBindGrab` | `browser/in_web` |

#### `inputDriver`

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/in_web` | `move`, `setAgentDriven` | wrappers, listed below |
| `browser/touch/touch` | `touchExitFullscreen`, `touchMenuShown` | wrappers, listed below |
| `browser/turnstile` | `turnstileCancel` | wrappers, listed below |

#### `netPort`

| Provider | Members | Read by |
| --- | --- | --- |
| none | `clcDisconnect` | `browser/net/websocket`, `browser/net/webtransport`, `browser/net/webrtc` |
| `client/net/reconnect` | `giveUpReconnect` | `browser/net/webrtc` |
| `console/keys/keys` | `setKeyDestMenu` | `net/connect` |
| `net/net_main` | `conPrintf` | `net/connect`, `net/message_port`, `browser/net/websocket`, `browser/net/webtransport`, `browser/net/webrtc`, `browser/net/rtc_lobby` |
| `net/net_main` | `newQSocket` | `net/message_port`, `browser/net/websocket`, `browser/net/webtransport`, `browser/net/webrtc` |
| `net/net_main` | `cvarSet` | `browser/net/rtc_lobby` |
| `net/net_main` | `freeQSocket` | `browser/net/webrtc` |
| `net/net_main` | `lobbyVerifyError` | `browser/net/websocket`, `browser/net/webtransport` |
| `net/net_main` | `quietConnect` | `browser/net/websocket`, `browser/net/webtransport`, `browser/net/webrtc` |
| `net/net_main` | `conDPrintf` | `browser/net/websocket`, `browser/net/webtransport`, `browser/net/webrtc`, `browser/net/rtc_lobby` |
| `net/net_main` | `setTransportUnreachable`, `webSocketFallbackAvailable` | `browser/net/webtransport` |
| `net/socket` | `szClear`, `szWrite` | `net/message_port`, `browser/net/websocket`, `browser/net/webtransport`, `browser/net/webrtc` |
| `net/socket` | `getServer` | `browser/net/rtc_lobby` |
| `ui/menu/join` | `connectionError`, `openMainMenu` | `net/connect` |
| `ui/menu/join` | `clearReturnOnError` | `browser/net/websocket`, `browser/net/webtransport`, `browser/net/webrtc` |

#### `storagePort`

| Provider | Members | Read by |
| --- | --- | --- |
| `console/cmd` | `cbufAddText`, `cmdAddCommand` | `browser/userdata` |
| `console/console` | `conPrintf` | `browser/userdata` |
| `console/cvar` | `cvarWriteVariables` | `browser/userdata` |
| `console/keys/keys` | `keyWriteBindings`, `getKeyDest` | `browser/userdata` |
| `fs/game_files` | `comSetUserFiles`, `comSetUserPaks` | `browser/userdata` |
| `fs/game_files` | `comAddVirtualFile` | `browser/userdata`, `platform/ports/userdata_port` |
| `server/host_frame` | `gameDirs` | `console/console_system` |
| `server/host_frame` | `configKey` | `browser/userdata` |

#### `audioPort`

| Provider | Members | Read by |
| --- | --- | --- |
| `audio/output` | `conPrintf`, `conDPrintf`, `cmdArgc`, `cmdArgv`, `getLooseFileBasePaths`, `bgmvolume`, `cvarSetValue`, `getAudioContext`, `umxFindMusic`, `cvarFindVar`, `cvarRegisterVariable`, `cmdExists`, `cmdAddCommand`, `setSoundCallbacks` | `browser/audio/cd_audio` |
| `audio/output` | `getHiFreqLevel`, `getLoFreqLevel`, `updateLevels` | `browser/in_web` |
| `fs/game_files` | `gameDirPakFile`, `gameDirHasLoose` | `browser/audio/cd_audio` |

#### `audioDriver`

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/audio/cd_audio` | `play`, `pause`, `resume`, `stop` | wrappers, listed below |

#### `hostHiddenPort`

| Provider | Members | Read by |
| --- | --- | --- |
| none | `svcPrint` | `browser/host_hidden` |
| `console/console` | `conPrintf` | `browser/host_hidden` |
| `host/server_defs` | `svs` | `browser/host_hidden` |
| `host/server_worker_link` | `tellJoiners` | `browser/host_hidden` |
| `net/msg` | `msgWriteByte`, `msgWriteString` | `browser/host_hidden` |
| `render/dynamic_resolution` | `dynresResetTiming`, `dynresState`, `dynresSteps` | `browser/host_hidden` |

#### `conDebugPort`

| Provider | Members | Read by |
| --- | --- | --- |
| `apps/room-server/game_server` | `open` | `console/debug` |
| `console/debug` | `sink` | `platform/sys`, `console/console_host` |

#### `csprogsCachePort`

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/csprogs_cache` | `get`, `put` | `client/net/csprogs_download` |

#### `_userdataDriver` (`storageRegisterUserdata`)

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/userdata` | `keepDemo`, `openStore` | wrappers, listed below |

#### `uriPort`

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/uri_fetch` | `origin`, `request` | `client/csqc/uri` |

#### `shellPort`

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/shell_web` | `setClipboard`, `setTitle` | `client/csqc/info` |

#### `vidDriver`

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/video` | `getPixelRatio`, `checkPixelRatio`, `setDynamicScale`, `setScaleDivisor` | wrappers, listed below |

#### `vidContextLoss`

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/context_loss` | `init`, `isLost` | wrappers, listed below |

#### `vidXR`

| Provider | Members | Read by |
| --- | --- | --- |
| `browser/webxr` | `isXRActive`, `getXRRig`, `xrGetControllerWorldPose`, `xrGetHeadOrigin`, `xrGetAimAngles`, `xrPolyBlend`, `xrRenderHUD`, `xrResetHeadOrigin`, `xrSetCamera`, `xrSetupFrusta` | wrappers, listed below |

Readers that go through a wrapper function:

| Driver member | Callers of the wrapper |
| --- | --- |
| `inputDriver.move` (`inMove`) | `client/cl_main`, `client/input` |
| `inputDriver.setAgentDriven` | `apps/headless/agent/clock` |
| `inputDriver.touchExitFullscreen` | `ui/menu/main`, `browser/touch/touch` |
| `inputDriver.touchMenuShown` | `ui/menu/maps`, `ui/menu/draw` |
| `inputDriver.turnstileCancel` | `ui/menu/gameoptions`, `browser/net/rtc_lobby` |
| `audioDriver` (`cdAudio*`) | `client/cl_main`, `client/net/cl_parse` |
| `_userdataDriver.keepDemo` (`udKeepDemo`) | `client/net/demo` |
| `vidDriver`, `vidContextLoss`, `vidXR` | through `src/platform/vid_state.ts`: the renderer, `gl_screen`, `view`, `cl_pred`, `host_frame` and browser drivers |

`netPort.clcDisconnect` and `hostHiddenPort.svcPrint` are constants with no
provider. `server_worker_link.ts` sets `hostHiddenPort.tellJoiners` when a room
is shared, which is run-time wiring and stays.

### Other import-time wiring

| What | Where | Stage 2 |
| --- | --- | --- |
| `serverContext.x = ...` | `host/server_defs` (2), `server/builtins/particles`, `server/builtins/pr_cmds` (2), `server/host_frame` (4), `server/sv_main` (2), `server/world` | removed |
| `comSetHostError(hostError)` | `server/host_frame` | removed |
| `rSetDebugServerHooks` | `server/sv_main` | moves to compose; deleted in stage 4 |
| `defaultModelCache.setLoaders` | `sim/model/load` | moves to compose |
| `urlCfgRegisterMenuPages`, `urlCfgOnMenuPages` | `ui/menu/cvars`, `browser/url_config` | moves to compose |
| `vidRegisterContextRestoredHook` (6), `vidSetXRHudGetter` | `client/csqc/cl_csqc`, `render/{draw2d_pass,gamma,lightmap,post_process,scene_poly_draw}` | moves to compose |
| driver self-registration (12) | `browser/{audio/cd_audio,context_loss,csprogs_cache,in_web,shell_web,touch/touch,turnstile,uri_fetch,userdata,video,webxr}` and `error_display` | installed by compose |
| side-effect imports that exist to register | `engine_start.ts` (4), `main.ts` (`error_display`) | replaced by install calls, except `error_display` |

`error_display` must be in place before the rest of the graph evaluates, so it
stays a side-effect import, from a one-line module in `apps/web/src/`.

Not wiring, and staying: preallocated pools and lookup tables (Golden Rule
#4), `sReverbDefaults()`, and the `../vm/progdefs.ts` import.

### `serverContext`

| Member | Set by | Read by | Becomes |
| --- | --- | --- | --- |
| `sv`, `svs` | `server_defs` at import, `sv_main` (`svSpawnServer`), `tools/bench/qcvm_bench` | `net_main`, `loopback`, `local_server`, `socket_pool`, `builtins/surfaces`, `sim/model/bsp_external`; through `svServer()`: `vm/{edict,exec,progs}`, `builtins/{particles,pr_cmds}` | an `sv()` and `svs()` in each reader's installed record, which tests can still assign |
| `game` | `host_frame` (`hostInit`), `game_server`, `tools/bench/{net,server}_bench`, `tools/room/room_memory_probe` | `sv_main` | passed to the server's init |
| `currentSkill` | `sv_main` | `sv_main`, `host_cmd`, `vm/edict` | a variable in the VM's state, which the server writes |
| `hostError` | `host_frame` | `vm/progs`, `sv_main`, `host_cmd`, `messages` | injected |
| `hostClearMemory`, `hostShutdown`, `hostShutdownServer` | `host_frame` | `sv_main`, `host_cmd` | injected |
| `svDropClient` | `sv_main` | `player` | injected |
| `svUnlinkEdict`, `svReserveSignonSpace`, `pfSpawnFallback`, `svParseEffectKey` | `world`, `sv_main`, `pr_cmds`, `particles` | `vm/edict` | one `edict` deps record |
| `pfChangeyaw` | `pr_cmds` | `monster_move` | injected; decision 2 moves it to `GameModule.progs` later |

Test files that assign a member today, and must keep a way to: `sv` 25,
`svs` 10, `hostError` 9, `game` 7, `svDropClient` and `pfChangeyaw` 1 each.
So every replacement is a record the reading module owns, with assignable
fields, like the ports. A direct import of `server_defs` would make `sv` a
constant that the `builtins/` tests could no longer stub.

`src/host/services.ts` goes with the last member.

### `input_port`

58 files import it, for two unrelated things: the port (above) and the key and
client-event constants (`K_*`, `CSIE_*`, `key_*`). The constants move to
`src/platform/key_codes.ts` first, in a move PR, because `platform/browser`
reads them and may not import `console/`.

`src/platform/browser/in_web.ts` reads one member at module scope,
`const ca_connected = inputPort.ca_connected`, the only module-scope read of
any port, `serverContext` or `rBound`. The default is `2`, which is also the
value `session.ts` registers, so moving the registration changes nothing. PR 7
makes it a constant beside the key codes.

### `scene_bind` (`r_bind`)

| Field | Written by | Read by (`src/render/`) |
| --- | --- | --- |
| `rFrame` | `Renderer.bind`, called by `clHostRegister` | `brush_draw`, `debug_view`, `dynamic_light`, `gamma`, `gl_rmain`, `lightmap`, `mesh`, `particles/{points,script_draw}`, `software_emulation`, `surface_anim`, `view_buffers`, `world_surfaces` |
| `rWorld` | the same call | `brush_draw`, `gl_rmain`, `lightmap`, `particles/{points,script_draw}`, `player_skin`, `renderer`, `software_emulation`, `startup`, `view_buffers`, `water`, `world_meshes`, `world_surfaces` |
| `rDebugserver` | `rSetDebugServerHooks`, at `sv_main` import | `debug_view` |

Only the last is wired at import time. The file sits in `platform/ports/` so
that `sv_main` can reach it. Once compose passes the debug view in
(`renderer.setDebugServer`), it moves to `src/render/bound.ts`. Threading frame
and world through eighteen modules is left to stage 6, which rewrites them
(open question 6).

### DOM at import time

Each of the 361 modules in `src/` was imported under Deno with getters trapping
`document`, `window`, `localStorage` and the other DOM globals, so guarded and
indirect reads count. Four touched one:
`audio/{stream_worklet,waterfx_worklet}`,
`platform/browser/audio/bgm_tracker_worklet` and
`platform/browser/host_tick_worker`. All four are the entry module of their own
worklet or Worker, and registering on load is how those work. No change in
stage 2. Stage 6 moves the two in `src/audio/` to `platform/browser/`.

### Back-edges

The order is `sim < vm < server|client < ui|fx`, as
[stage 6](stage-6-contracts.md) reads it: the client may not import `ui/` or
`fx/`, and they may import the client. So `ui/` to `client/` (18 imports) and
`fx/` to `client/` (4) stay, and are not back-edges (open question 1).
`deno task layers` reports 0 violations today: it lists import cycles, but
none of these folder edges, because `ABOVE` has no `client` row. Add the rows
below to list them.

```js
client: ["server", "ui", "fx"], ui: ["fx"], fx: ["ui"],
```

`ui/` and `fx/` pass already. All the breaks are in `client/`.

| From (`client/`) | Imports | Fix |
| --- | --- | --- |
| `cl_main`, `net/{cl_parse,demo,fte}`, `slots`, `csqc/cl_csqc` | `hostError`, `hostEndGame`, `hostClearMemory`, `hostShutdownServer` from `server/host_frame` | inject: a `ClientHostCalls` record, passed with `ClientPlatform` |
| `csqc/entities` | `svClearWorld`, `svLinkEdict`, `svMoveInto`, `svPointContents`, `svTouchLinks` (`server/world`), `svCheckVelocity`, `sv_maxvelocity` (`server/sv_phys`) | inject: a `CsqcWorld` record. `MOVE_NORMAL` and `Trace` move to `sim/`. [CSQC design](csqc-full-design.md) PR 5 later makes the world per VM |
| `client_setup` | `ui/{draw,gl_screen,screen_state}` | move into `apps/shared/`: it is composition (open question 4) |
| `csqc/{cl_csqc,console,font,polygon,target,view}` | `ui/{draw,draw2d}` | move both to `render/frontend/`, which `client/` may import (open question 3) |
| `cl_main`, `net/cl_parse`, `csqc/{cl_csqc,view}` | `ui/gl_screen` (`scrCenterPrint`, loading plaque, `scrUpdateZoom`, `scrDrawCrosshair`, `conLogCenterPrint`, `conClearLastCenterString`) | inject: a `ClientScreen` record |
| `view/view` | `scr_viewsize` from `ui/screen_state` | move the cvar into `client/` |
| `cl_main`, `net/cl_parse`, `csqc/effects` | `fx/particle_script` | inject: the scripted-effect calls stage 6 declares beside `ParticleSink` |

The imports from `ui/` and `fx/` into `client/` that stay:

| From | Imports from `client/` |
| --- | --- |
| `ui/gl_screen` | `session` (`cl`, `cls`), `view/view` (`vRenderView`, `vUpdatePalette`), `frame` (`clFrame`), `client_state` (`clState`) |
| `ui/menu/{advanced,maps}` | `session` (`cl`, `cls`) |
| `ui/menu/{dispatch,quit}` | `session` (`cls`) |
| `ui/menu/save` | `session` (`cl`) |
| `ui/menu/main` | `session` (`cls`), `cl_main` (`clNextDemo`) |
| `ui/menu/gameoptions` | `cl_main` (`cl_name`) |
| `ui/menu/setup` | `cl_main` (`cl_color`, `cl_name`) |
| `ui/menu/touch` | `cl_main` (`m_pitch`) |
| `ui/menu/options` | `input` (`cl_alwaysrun`), `cvars` (`cl_forwardspeed`, `lookspring`, `lookstrafe`), `cl_main` (`m_pitch`, `sensitivity`), `view/view` (`v_gamma`) |
| `fx/particle_script` | `slots` (`clAllocDlight`), `session` (`cl`, `clVisedicts`), `client_state` (`clState`) |
| `fx/surface` | `session` (`cl`, `clEntities`) |

`sim/`, `vm/` and `server/` also import `host/`, which the order doesn't place
(open question 2), and `console/`, `net/`, `fs/` and `host/` import each other.

## Proving the gate

Tests and `tools/bench` still have to match, but they miss most of this:
`inputPort`'s readers, `in_web` and `touch`, have hardly any tests.

1. **Types.** Complete, non-`Partial` install parameters.
2. **Wiring snapshot.** Before and after each PR, for each root, import the
   modules it imports today (before) or call its wiring (after), in Deno with
   DOM stubs, and print every port member as the name of the function bound to
   it, or `default`. The two lists must match. A throwaway script, with the
   diff reported in the PR body.
3. **Order.** Where several modules set a member (`sv`, `svs`, `game`,
   `sbarGetFootprint`), keep the order.
4. **Module-scope reads.** `rg` for a port read outside a function, as in
   `in_web.ts` above.
5. **Browser smoke** (`icaro-browser-check`) for any PR that touches
   `apps/web` or `platform/browser`.
6. **Benches.** `tools/bench` sets `serverContext` itself. The PR that edits
   them runs them before and after the edit and reports identical checksums.

Tests get their wiring from imports today: 54 test files import `host_frame`,
`sv_main` or `host_cmd`. They call `apps/shared/` wiring instead, as
`tests/support/render_bind.ts` already does for the renderer. So do the
scripts under `tools/` that import the engine (`bench/`, `netplay/`, `room/`,
`dev/`). That seam lands before the first registration is removed.

## PR sequence

Serial, one at a time: most touch `host_frame`, `sv_main`, `engine_start` or
`in_web`. All are gate **mechanical**. "Move" PRs open only while no other PR
touches `src/`.

| PR | Change | Extra proof |
| --- | --- | --- |
| 1 | `apps/shared/`, each app's `compose.ts`, test support. Only existing run-time wiring moves (`productsSet`, browser transports, `clHostRegister`, `serverContext.game`) | smoke |
| 2 | net port | snapshot, benches |
| 3 | storage and userdata ports | snapshot, benches, smoke |
| 4 | audio port and driver | snapshot, benches, smoke |
| 5 | host-hidden and condebug ports | snapshot, benches, smoke |
| 6 | **Move:** key codes out of `input_port` | benches |
| 7 | input port split for `in_web` and `touch`; `input_port.ts` keeps only the driver; `ca_connected` | snapshot, benches, smoke with touch |
| 8 | the other browser drivers and side-effect imports | snapshot, benches, smoke |
| 9 | renderer hooks, `setLoaders`, menu pages | benches, smoke |
| 10 | `serverContext` hooks | snapshot, benches |
| 11 | `serverContext` state (`sv`, `svs`, `game`, `currentSkill`); delete `services.ts` | benches |
| 12 | `scene_bind` | smoke |
| 13 | **Move:** `client_setup`, `draw`, `draw2d`, the small symbols; an `ABOVE` rule keeping `render/frontend/` below `client/` | smoke |
| 14 | `ClientHostCalls`, `CsqcWorld` | smoke |
| 15 | `ClientEffects`, `ClientScreen`; the `ABOVE` rows | smoke |
| 16 | drop AGENTS.md's "Until stage 2" sentence; `docs/wiki/codebase.md` | |

### What goes and what stays

- **Deleted:** `src/host/services.ts`, every `*RegisterPort` and self
  registration, the shared `inputPort` bag, and `scene_bind.ts` at its
  current path.
- **Kept, filled only by compose:** the net, storage, userdata, audio,
  host-hidden, condebug and driver records, and `rBound` in `render/`.

## Open questions

1. **May `ui/` and `fx/` import `client/`?** The #1134 note and its PR list
   those imports with the unenforced ones. *Recommend: yes.* It is what
   `ui|fx` above `client` means, and what stage 6 assumes. If not, add two PRs
   before the `ABOVE` rows: a client-state record for `ui/` (the menu cvars
   found by name or moved down) and one for `fx/`, with `client` added to both
   rows.
2. **Where does `host/` go?** `server_defs` (`sv`, `svs`, the `MOVETYPE_*` and
   `FL_*` values) makes `sim/`, `vm/` and `server/` reach up into it. *Recommend:
   leave `host/` unordered in stage 2, and split it in stage 3: server state to
   `server/`, shared constants to `sim/`.*
3. **Move the 2D list, or inject it?** The review puts it in `ui/`; CSQC calls
   about 35 of its symbols. *Recommend: move it to `render/frontend/`.* An
   interface that wide would only copy the module. It then needs its own rule:
   `render/frontend/` may not import `client/`, `ui/` or `fx/`, which holds
   today.
4. **`apps/shared/`, or repeat the wiring in each app?** *Recommend: shared.*
   "One `compose.ts` per app" still holds, and tests use the same wiring.
5. **Two compose files for `apps/web`?** *Recommend: yes*, one per realm.
6. **How far to take `r_bind`?** *Recommend: stop at the move to `render/`*,
   with compose doing every bind. Stage 6 replaces the arguments.
7. **Injected records, not constructor injection?** *Recommend: records.* It
   follows from decision 3 and leaves call sites alone.
