# Codebase

How the source is organised, how its parts are put together, and how to change
it safely. [AGENTS.md](../../AGENTS.md) has the rules that every change follows;
this page doesn't repeat them.

Quake is about 100 C files in one folder that share their global variables
through a few headers. `quakedef.h` includes nearly everything, so any file can
call any other, and the program is put together by the linker. three-quake kept
that shape: one JavaScript file for each C file.

Icaro needs parts of the engine in different places. The server runs without a
page, a page runs without the server's code, and a game module must not depend on
how things are drawn. So in December 2026 the code was moved into a folder for
each job, with rules about which may import which:

1. one layout for the whole repository (`apps/`, `src/`, `content/`, `tools/`,
   `tests/`);
2. parts handed to each other by explicit calls, not as a side effect of being
   imported;
3. the biggest files, such as `sv_main.c`'s and `host_cmd.c`'s, split by job;
4. the server in a realm of its own, always;
5. one protocol, and one copy of the movement code for both sides;
6. ports that hide Three.js and Web Audio.

All six are done. The last stage, a game API in TypeScript, was partly built and
then removed on 16 December 2026: it was work for game makers that Icaro doesn't
have yet. QuakeC stays the way to make a game.

## In the code

- `apps/`: the programs. `web/` (the client), `room-server/` (the game server),
  `lobby/` and `edge/` (Cloudflare Workers) and `headless/` (the engine without a
  screen, for tests, agents and developer tools).
- `src/`: the engine, one folder for each job.
- `content/base/`: Icaro's own game data. `vendor/`: code from others.
- `tools/` and `tests/`. `tests/` has the same folders as `src/`.

## Layers

`tools/layer_graph.ts` gives every file a layer, and `deno task layers` refuses an
import that goes up:

| Layer | Folders |
| --- | --- |
| Platform | `src/platform/`; its `browser/` and `deno/` parts are only for apps |
| Core | the rest of `src/` |
| Render and game, side by side | `src/render/` (but not its `frontend/` and `shared/`, which are core); `src/games/` and `src/ui/menu/` |
| App | `apps/` and `src/wire/` |

Inside the core there are finer rules: `sim/`, `vm/`, `game-api/` and `server/`
may not import `host/`, and nothing that a page loads may import `server/`. The
tool's errors name the rule and the fix. It also refuses Quake's own names, such
as a mission pack's, in engine code, and a module global declared in two files.

## Wiring

Each app that runs the engine has a `compose.ts` that builds the engine from parts, with the shared
steps in `src/wire/`. The page has a second one for its Worker, which runs the
server.

A module that must call something above it doesn't import it. It owns a record of
functions, and the wiring fills it in. `worldDeps` (`src/wire/world.ts`) is one:
collision calls QuakeC through it, so the same code works for the server's virtual
machine and the client's. Add nothing that registers itself on import.

- A realm with a server calls `wireServerPorts`. A page, or the headless host,
  calls `wirePagePorts`, which has no server.
- `wireInput` adds mouse, keys, gamepad and touch. `wireClient` adds the client.
- A test that needs these calls them too, or uses `tests/support/`
  (`server_state.ts` and `client_calls.ts`).

Only the Worker and the game server load `src/server/` (`apps/web/tests/` checks
it), and only `apps/` give the engine a renderer.

## Names

Files are `snake_case.ts`. Functions, variables and fields are camelCase, types and
classes PascalCase, and constants UPPER_CASE. A function ported from C keeps its words,
with the prefix joined on: `SV_PushMove` is `svPushMove`, and its `@see` line gives the
C name. Some names that a module keeps to itself start with `_`.

Quake's own spelling stays where a player, a map, a mod or a file uses the name, or
where it is the name to search for in the C source:

- cvars and console commands, and the constant that holds a cvar (`sv_antilag`);
- QuakeC's builtins and fields (`ent.v.ideal_yaw`). The function behind a builtin is
  camelCase with `pf` (`pfWalkmove`);
- C's constants: message numbers (`svc_sound`), file formats (`LUMP_FACES`),
  `MOVETYPE_STEP`;
- keys of saved settings.

`apps/`, `tools/` and a few files of `src/` (`src/platform/deno/`,
`src/games/shared/room_config.ts`) still have functions with an underscore, such as
`DataDir_Get`. New code doesn't copy them.

## Rules for changing code

- A new check is a change in behaviour. One that refuses content that loads today
  needs FTEQW, the [reference](README.md#the-reference-and-010), to refuse it too,
  or a reason in a comment and the PR. Damaged content is a `comHostError`, which
  the player can recover from, unless the reference quits.
- What uses a file fetched during play and can fail, such as loading a model, goes
  through `comFetchThen` (`src/fs/late_files.ts`), not a promise's `then`: it runs
  in the next frame, which catches a `Host_Error`.
- Keep `declare` on the fields of hot structs (`Cvar`, `Edict`, `Entity`, the BSP
  and model ones). Without it TypeScript writes initialisers that change how V8
  lays the object out.
- Use `const` values with union types, not `enum`, and assert `never` in the
  `default` of a switch over a closed union.
- To retire a global, first add the parameter with a default, then move the
  callers, then remove it.
- A `Map` or `Set` that replaces a list keeps the order that players, configs or
  tests see.
- Put a module's state in a typed object whose fields have TypeScript names and
  cite their C name with `@see`. Add a class only when the game needs more than
  one, not for easier tests. Keep the object in its module. It goes in a
  `*_state.ts` of its own, importing nothing or close to it, only when helpers
  the module imports also read it (`cmd_state.ts`, read by `cmd.ts`,
  `cmd_system.ts` and `cmd_cmds.ts`), when modules in several folders write
  it (`host_state.ts`), or when other folders import it as a header of types and
  constants (`world_state.ts`).
- An `export let` is assigned only by its own module; others call a function.
- Take a constant from the file that stands for its C header: `bspfile.ts`,
  `types.ts`, `protocol_defs.ts`, `src/server/state.ts`,
  `src/sim/edict_constants.ts`, `src/sim/limits.ts`.
- In an import cycle, a top-level `new Class()` throws. Use a function, or create
  it later.
- A module that the game server or a test reaches must not touch `window` or
  `document` when imported.
- JSDoc says what the name and type don't: behaviour, units, the reference, a
  deviation. `deno doc --lint` finds missing types.
- Don't export something only for a test, or test a state the game can't reach.
- Mission packs are settings in `quakeArgsState` (`src/games/quake/content.ts`),
  written only by `comInitArgv`. An entry point calls `comSetContent` first.

## What to run

Every PR runs `deno task ci`, which includes the layer check. By area, also:

| Area | Run |
| --- | --- |
| Network and server | `deno task test-net`, and `deno task netplay <script>` when sending, rates or prediction change |
| Models, QuakeC, physics, prediction, renderer | `deno task bench-ab` against `origin/dev`: the same checksums, and no slower |
| Anything seen or heard | `deno task smoke`, `deno task dev-compare` and the `icaro-browser-check` skill |

For netplay, use a script with `runs: 8` and compare the medians in `stable`
([Comparing two builds](../../tools/netplay/README.md#comparing-two-builds)).

## Three.js

`three` 0.188.0 comes from npm through the root `deno.json`. The world's walls
and liquids are plain meshes (`WorldBatch`), not `BatchedMesh`es, whose private
members change between releases.

Swapping a node that the whole scene uses, such as fog's, makes Three.js rebuild
every render pipeline, which stalls the game. So the scene keeps one fog node, with
density 0 when fog is off, and only its values change. The warm-up before a map's
first frame must be given that frame's fog for the same reason.

What is left from the upgrade to r188 is in [renderer](renderer.md#threejs-r188).

## In flight and planned

- Planned: `exactOptionalPropertyTypes`. Structs that copy optional fields across
  have to change first.

## Open issues

- `sv`, `cl` and the active `qcvm` are globals of their modules, so each realm
  holds one world.
- The browser, the headless host and the game server each build their own list of
  paks.
- Finding the nearest node of a navigation graph is written twice, in
  `src/server/nav_graph.ts` and `apps/headless/agent/walk_plan.ts`. They answer
  differently, so sharing one would change behaviour.
- No test fails when a frame allocates, so that rule rests on review, and none
  checks a drawn frame's pixels.
- CI measures no coverage, runs no benchmarks and scans no licences or
  dependencies. `deno task check` type-checks no JavaScript: it only resolves
  the imports of the `.js` files it reaches.
- `src/fx/particle_script.ts` is about 2,800 lines.
- Splitting `sv_main.c`'s port made sending 3.7% slower on `lq_e1m3`. That is within
  the map's noise of about 6%, and no cause was found.
- The README says GPL version 2, and not whether "or later" applies.

## Decisions

- `noUncheckedIndexedAccess` stays off. With it on, `deno task check` reports 14,828
  errors, 10,499 of them in `src/` (25 December 2026). Most of a sample were arithmetic
  on vectors, matrices and flat arrays (`a[0] * b[0]`), whose length the type doesn't
  know. The fix for those is a `!` on each read, which checks nothing when it runs.
  Where an index can miss, give the result the type `T | undefined`, as
  `netConnectionDead` does.
- `sv_player` and `qcvm` stay globals, as the C code reads them. `host_client` and
  `cmd_source` are passed to each command instead.
- Tools for building the engine are not a goal of their own.
- The engine is GPL-2.0 and takes libraries that are compatible with it. Game data
  may be proprietary ([README](../../README.md#license)).

## Design notes

[`tools/dev`](../../tools/dev/README.md), the developer tools.
