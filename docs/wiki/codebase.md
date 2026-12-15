# Codebase

How the source is organised and changed: layers, the TypeScript refactor, tests
and Three.js. [AGENTS.md](../../AGENTS.md) has the rules every change follows;
this page doesn't repeat them.

## In the code

- `apps/`: `web/`, `room-server/`, `lobby/`, `edge/` (the Cloudflare Workers
  for the client and LibreQuake) and `headless/` (the headless host, the agent
  and the developer tools).
- `src/`: one folder per job, each in a layer (`tools/layer_graph.js`,
  `deno task layers`); `content/base/`, `vendor/`.
- `tests/`, `tools/`, `tools/dev/`.
- `.github/workflows/`: `ci.yml` (format, tests, lint, check, client build) and
  `runtime.yml` (browser smoke test of the base, game-room image).

## Wiring

Stage 2 of the [migration plan](../design/structure-migration-plan.md)
replaced wiring by import with explicit calls, as
[stage 2 wiring](../design/stage-2-wiring.md) sets out. It is complete:
#1137, #1139 to #1141, #1143, #1147 to #1149, #1152 and #1156 to #1159. Each
app that runs the engine has a `compose.ts` (the page also `compose_worker.ts`) that calls the
shared wiring in `src/wire/`. The net, storage, audio
and host-hidden ports and the userdata and music drivers are installed there
(`wireHostPorts` in `src/wire/host.ts`, then each port's `*Install`), the
ports of `web_input` and `touch` by `wireInput` (`src/wire/client.ts`, on the page
and the headless host), and the room server's `-condebug` log by
`composeRoomConsoleLog`. A realm with a server calls `wireServerPorts`
(`src/wire/server.ts`); the page and the headless host call `wirePagePorts`
(`src/wire/page.ts`), which puts `host/page_server.ts` where the server half
goes and leaves the records' `sv` and `svs` null. `wireHostCalls`, in both,
gives the model cache its loaders. `wireServerPorts` also fills the records
(`progsDeps`, `edictDeps` and the like, each owned by the module that reads it)
for the calls the VM and server modules make up into the host and the
builtins. The same records hold the server's `sv` and `svs` for the code that
may not import `server/state.ts` or must stay stubbable: `progsDeps` (the
VM and the builtins, through `svServer`), `netPort`, `localServerDeps` and
`bspExternalDeps`. Tests write all of them through
`tests/support/server_state.ts`. The server's game is `svInit`'s argument, and
the current skill is `serverSkill` (`src/vm/progs_state.ts`). `wireClient` registers
the client program's context-restored hook, and `wireClientCalls`
(`src/wire/client_calls.ts`) fills the calls `client/` makes up into the host
(`clientHostCalls`), the alias loader's model assets (`aliasDeps`,
`src/sim/model/alias.ts`), `ui/`'s drawing and
screen (`csqcDraw`, `clientScreen`) and `fx/`'s scripted particles
(`clientEffects`); tests that run client code import
`tests/support/client_calls.ts`. Both `wireHostCalls` and `wireClientCalls`
call `wireWorldCalls` (`src/wire/world.ts`), which fills `worldDeps`: what
the world queries (`src/sim/world.ts`) and `svCheckVelocity` call in the VM that owns the world. CSQC's entities call the queries in
`sim/` directly. The browser's other drivers (input,
video, context loss, WebXR, the client programs' cache, fetch and shell) each
export a bundle that a `compose.ts` installs: the page all of them, the headless
host those of `web_input`, `touch`, `video` and `webxr`. The page's `compose.ts`
also registers the renderer's context-restored hooks, the XR HUD, the menu
pages behind `?cfg.` and `r_showbboxes`' view of the local server (which
`engine_start.ts` replaces with the Worker's when the server runs in one). The fatal error display is still installed at import, by
`apps/web/src/error_display_install.ts`, which `main.ts` imports first.

The page installs the ports and drivers as the engine chunk loads
(`composePagePorts`, called at the top of `engine_start.ts`), before
`udMountPaks` reads them. A test or tool that needs a port or driver installs
it, or calls `wirePagePorts`, `wireServerPorts` or `wireInput`. A game's HUD gives `touch` its
footprint as it starts (`touchSetFootprint`). `headlessInit` requires
`menuPorts`: `joinMenuPorts` (`src/ui/menu/join.ts`) for a game that has the
join menu, else `null`.

After a change to wiring, this must print no difference:

```sh
deno run --allow-read --allow-env --allow-run=deno tools/wiring_snapshot.ts | diff tools/wiring_snapshot.txt -
```

It loads each root's imports, calls its compose and prints what the port and
hook records then hold. It doesn't see state outside them, such as the net
transports or the renderer.

## Separate realms

Stage 4 of the [migration plan](../design/structure-migration-plan.md) is done:
single player's server runs in a Worker, as a hosted room's does, and there is
no in-thread server. The page and the headless host load no `server/` file
(`apps/web/tests/page_graph_test.js`), and `client/`, `ui/`, `fx/`, `render/` and
`host/` may not import it, nor `host/` its types (`tools/layer_graph.js`). The games' server modules
import it; only the Worker and the room server load them. See
[stage 4](../design/stage-4-separate-realms.md), whose PRs this follows.

The renderer's halves are kept apart the same way: `render/frontend/` may not
import three.js or the backend, and the backend may not import `sim/model/`,
`client/` or the front-end, type imports included. See
[stage 6](../design/stage-6-contracts.md#layers).

## Split modules

Stage 3 of the [migration plan](../design/structure-migration-plan.md) split the
god modules by job and gave the provisionally named files their final names, as
[stage 3](../design/stage-3-split-modules.md) sets out. It is complete: #1161 to
#1166, #1168, #1170, #1171, #1173, #1174, #1176, #1178, #1179, #1181, #1182,
#1184 and #1185 (the code), #1169, #1172, #1177, #1180 and #1183 (tests moved to
mirror files) and #1175 (the send loop reads the candidate list through locals).

`sv_main`, `host_cmd`, `host_frame`, `cl_parse`, `net_main`, `ui/draw`,
`ui/gl_screen` and `host/server_defs` are gone: their code is in `server/`,
`host/` (the host commands in `host/commands/`), `client/net/parse/`, `net/`,
`ui/`, `ui/screen/` and `sim/`. `deno task layers` now rejects `sim/`, `vm/`,
`game-api/` and `server/` importing `host/`, and two of the three static import
cycles are gone; the one left is between `render/gamma.ts` and
`render/screen_warp.ts`.

Left for later:

- The nav files are renamed apart, not merged: one shared query changes
  behaviour (B1 in the note).
- `content/base/qc/defs.qc` still names `pr_cmds.ts`, now `server_builtins.ts`.
  Change it with the next QuakeC change, which rebuilds `progs.dat`.
- After the `sv_main` split, #1176 measured the send cost on `lq_e1m3` 3.7%
  higher, inside that map's A/A noise (about 6%). No cause was found.

## TypeScript refactor

Every area of `src/` has had its refactor wave, and its C names have moved to
TypeScript names, one area per PR. Areas are named as before the freeze.

| Area | Status | PR |
| --- | --- | --- |
| `core/` console, keys, common, sound and progs | done | #895, #803, #899, #897, #907 |
| `core/` server, client, host and net | done | #925, #933, #942, #946 |
| `render/` | done | #952 |
| `platform/browser/` | done | #961 |
| the rest of `platform/` (`net/`, `ports/`, `sys.ts`, `vid_state.ts`) | done | #975 |
| `app/` | done | #978 |
| `core/pak/` | done | #982 |
| `core/model/` | done | #986 |
| `core/draw/` | done | #988 |
| `core/agent/` | done | #989 |
| C names left over in done areas (`gameClientState`, error and worklet classes, a few functions) | done | #990, #994 |
| `games/shared/` | done | #991 |
| `games/quake/` | done | #992 |
| `games/icaro/` | done | #993 |

`cd_audio.ts` keeps its file name.

## Freeze

Stage 1 of the [migration plan](../design/structure-migration-plan.md) is done:
the tree above replaced `src/core/`, `src/app/`, `server/`, `lobby/`, `web/`,
`gamedata/` and `base/`. After pulling it, move untracked files by hand:
`server/*.pem` to `apps/room-server/`, game data under `web/static/` to
`apps/web/static/`, and delete `web/dist/`.

## Rules for a refactor

- A new check is a behaviour change. One that rejects content `dev` accepts
  needs a reference that rejects it too, or a reason in a comment and the PR
  body. Damaged content raises `comHostError`, not `sysError`, unless the
  reference's own check is fatal.
- Keep `declare` fields on hot structs (`Cvar`, `Edict`, `Entity`, BSP and
  model structs), so TypeScript emits no initializers that change V8's hidden
  classes or overwrite descriptor fields.
- Use `const` values with union types, not `enum`, and assert `never` in the
  `default` (`_exhaustive`) of a switch over a closed union.
- To retire a global that callers across modules use, first add the explicit
  parameter with a thin wrapper or default, move the callers, then remove it.
- A `Map` or `Set` that replaces a list keeps the order players, configs or
  tests see (`cvarWriteVariables`, `cmdlist`, command registration).
- Prefer `init(deps)` or a typed port set once over a mutable bag of callbacks.
  Where boot or tests still need partial registration, check each field with
  `!== undefined`, and delete dead ones.
- Group module-private state into typed objects. Add a class only when the game
  needs more than one instance or it replaces the old code; easier testing
  isn't enough. Keep zero-import `*_state.ts` cycle breakers, and no
  static-only singleton classes. The first refactor wave predates this:
  simplify its classes when they get in the way, not in a sweep.
- A refactored file has a `/** ... @module */` header with a short synopsis.
  JSDoc says what the name and type don't (behaviour, units, reference,
  deviation), with no `{T}` tags. `deno doc --lint` finds missing types.
- Annotate the return type of an exported function.
- Test through what the game calls. Don't add an export or a class only for a
  test, or test a state the game can't reach.

## Verification gates

Every PR runs `deno task layers` and `deno task ci`. By area, also:

| Area | Gate |
| --- | --- |
| Net and server | `deno task test-net`; `deno task netplay <script>` when transport, rate or prediction logic moves |
| Model, QuakeC, server physics, prediction, renderer | `deno task bench-ab` against `origin/dev`: no checksum drift or slower frames |
| Console drawing, sound, client UI, renderer, browser platform | `deno task smoke`, `deno task dev-compare`, the `icaro-browser-check` skill; list a skipped one under Not verified |

For netplay, use a script with `runs: 8` and compare the medians in `stable`
([Comparing two builds](../../tools/netplay/README.md#comparing-two-builds)).

## Three.js

`three` 0.187.0 from npm, through the root `deno.json` import map (`npm:three`).
Vite and Playwright run under Deno the same way. `apps/room-server/deno.json` sets
compiler options only and inherits that map. `src/render/` and the browser's video and WebXR
drivers import it. `batched_mesh.ts` is the only code that touches
`BatchedMesh`'s private members: it replaces `_updateDrawParameters` so
`world_batch.ts` can merge neighbouring world surfaces into one draw. `rInit`
probes those members once; if a version changed them, it prints one console
warning and the batches draw unmerged (correct, with more draw calls).
`tests/render/batched_mesh_test.ts` fails on such a version, so a bump
updates the adapter first. The deeper pass on Three.js is a
[renderer](renderer.md) project.

## Open issues

- The renderer still hangs its Three.js objects on underscore fields of
  entities, where [engine-interfaces](../design/engine-interfaces.md) planned
  one `rdata` slot for them.
- `sv`, `cl` and the active `qcvm` are module globals: one world per process.
- The browser, headless host and dedicated server each build their own pak
  mount list.
- No test fails when a frame allocates, so the rule rests on review.
- `qc_sprintf.ts` has no direct test, and no test hashes a rendered frame.
- There is no coverage task or report, and CI runs no benchmarks, licence scan
  or dependency scan.
- `deno task check` names only some of the JavaScript in `tools/` and `content/base/`.
- Some files are very large (`particle_script.ts` is about 2,800 lines).
- The README says GPL version 2 and not whether "or later" applies.

## Projects

| Project | Status | Notes |
| --- | --- | --- |
| Rename the remaining areas to TypeScript names | done | see the table above; the progs accessors and entity alpha/scale helpers (`G_FLOAT`, `EDICT_NUM`, `ENTALPHA_ENCODE`) are `prGlobalFloat`, `prEdictNum`, `entAlphaEncode`; protocol constants keep their capitals (last area: #993) |

## Decisions

- `strict`, `noFallthroughCasesInSwitch` and `noImplicitReturns` are on.
  `exactOptionalPropertyTypes` waits: structs copy optional properties across.
- `noUncheckedIndexedAccess` stays off: vectors and typed arrays are indexed
  everywhere, and `!` on each read catches nothing.
- The re-export surfaces of `api.ts`, `constants.ts`, `common.ts` and
  `games/shared/protocol.ts` stay.
- `host_client` and `cmd_source` are the command context's `client` and
  `source` (`cmd_state.ts`), passed to each handler. `sv_player` and `qcvm`
  stay globals, as the C code reads them.
- Tools for building the engine are not a goal of their own.
- The engine is GPL-2.0 and takes GPL-compatible libraries; game data may be
  proprietary ([README](../../README.md#license)).

## Design notes

- Module globals: an `export let` is assigned only by the module that declares it. Other modules change it by calling a function that module exports, or get what they need in a record compose fills. Add no registration at import time: compose wires it (`src/wire/`, each app's `compose.ts`). `deno task layers --check` (and its test) fails on a top-level name declared in two `src/` files when either exports it or it is SCREAMING_CASE; `DUPLICATE_GLOBALS` (`tools/layer_graph.js`) lists the deliberate copies. Import a constant from the file that stands for its C header (`bspfile.ts`, `types.ts`, `protocol_defs.ts`, `server/state.ts`, `sim/edict_constants.ts`, `sim/rules_cvars.ts`, `sim/trace.ts`; `SOLID_*` are in `limits.ts`, because the client needs them too).
- Import cycles: a top-level `new Class()` across a cycle throws a TDZ error. Use hoisted functions or lazy init.
- Mission packs: `rogue`, `hipnotic` and `standardQuake` are `quakeArgsState` fields (`src/games/quake/content.ts`), written only through `comInitArgv` (`src/console/args.ts`). The engine reads `comArgsState.missionPack`. The packs' names and the registered check's picture are a `GameContent` (`game_module.ts`): an entry point, or a test that uses them, calls `comSetContent` before `comInitArgv`.
- State objects: when module globals move into an owned state object, its fields take TypeScript names, each citing its C global or field with `@see`.
- Engine-side dev functions are in `apps/headless/dev/`; nothing the game or the servers run imports them, and their writes go through `apps/headless/dev/guard.ts`. Nothing they run imports `tools/netplay/` either.
- `src/` modules reached by `apps/room-server/` or `tests/` must not touch `window` or `document` at import time.


[architecture-plan](../architecture-plan.md) (the layer target and phase
decisions); [ts-refactor-plan](../archive/ts-refactor-plan.md) (the finished waves);
[engine-interfaces](../design/engine-interfaces.md);
[`tools/dev`](../../tools/dev/README.md).
