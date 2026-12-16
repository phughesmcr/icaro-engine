# Structure review, 2026-12-12

Greenfield review of what is where and why, against one aim: a fully featured,
web-native modern Quake engine that is a base for custom games, with modern
multiplayer and mobile play. `docs/vision.md` and the existing docs'
justifications were deliberately ignored; the code was judged as it stands.
Four read-only surveys (core sim/server, core client/media,
render/app/platform/games/web, repo/tooling/docs) plus spot checks.

Not examined: the wire protocol and netcode design on their own merits,
`base/qc`, renderer performance, and behaviour on real phones.

## Summary

The repo already did one restructure (the 2026-11/12 layer plan): import
*direction* between `platform/ core/ render/ games/ app/` is clean, the layer
checker's baseline is zero and only 7 `export let` remain in `src/`. The
structure still feels wrong because direction was fixed but **ownership and
contracts** were not. Four root causes account for nearly every smell; the
folder layout follows from them.

1. **One-instance state wired by import side effects.** Each subsystem is a
   module singleton (`cl`/`cls` at `client.ts:398`, `sv`/`svs` at
   `server.ts:688`, `defaultPakFs`, `defaultConsole`, `defaultKeySystem`, 74
   module-scope cvars in server/host/progs/net alone, a global current QuakeC VM
   switched by `setQcvm`). Modules find each other through locators filled in at
   load time: `host/server_context.ts`, `platform/ports/input_port.ts` (600
   lines: key constants, cvar stubs, movevars, sbar footprint, touch callbacks),
   `draw/r_bind.ts`, and 35 files that call `*RegisterPort(...)` as they load.
   Load order is part of the architecture; cycles are broken with setters
   rather than removed.
2. **Contracts shaped like Quake's C, not like an engine.** The renderer port
   (`core/draw/render_port.ts`) takes `MSurface`, `AliasHdr`, `rocketTrail`,
   `lavaSplash`, `IT_INVISIBILITY`; `render/` is GLQuake's `R_*` ported, and it
   imports core internals at runtime (client particles, pak I/O). `GameModule`
   (`core/game/game_module.ts`) is "QuakeC with id's defs.qc CRC plus a HUD and
   menus", and it imports lobby functions and GL pic types. Games are a fixed
   table in `src/app/games.ts`; `gameContent = quakeContent` for every game and
   `app/main.ts:25` hardwires `productsSet(quakeProducts)`.
3. **Files named and cut after C files, not responsibilities.** `sv_main.ts`
   (3.2k: spawn, entity encoder, PVS, signon), `host_cmd.ts` (2.9k, 51 commands
   from save/load to a model viewer), `cl_parse.ts` (3.7k), `net_main.ts` (1.9k,
   transport plus lobby, rooms and captcha), `common/` (31 unrelated files),
   `draw/` (no drawing: the 2D command list, screen layout, render front-end
   state and the port). `layer_graph.js` treats `core/` as one layer, so the
   mutual imports inside it (server↔host, progs↔server, client→server,
   server→draw, common→pak/host, net→host) are invisible.
4. **Deployable and toolchain sprawl.** About six deployables (client, room
   container, Deno lobby, Durable Object lobby, LibreQuake Worker, client
   Worker; desktop is dev-only) spread over `server/`, `lobby/`, `web/`,
   `desktop/`, `gamedata/` and `src/app/`, cross-importing by relative path and
   mapped into the layers by a per-file table. Dependencies are pinned in six
   places (two `deno.json` import maps, the dev import map in `index.html`, Vite
   aliases, `package.json`/lockfile, `deno.lock`); zip.js resolves to a CDN under
   Deno and a vendored copy under Vite. The client–lobby protocol exists twice
   (`platform/browser/net/lobby_types.ts`, `lobby/lobby_protocol.ts`) because
   the protocol lives in a deployable folder.

Many AGENTS.md rules exist to compensate for these: keep the import maps in
step, add a `LAYERS` row per server file, no DOM at import time, TDZ errors
across cycles, `set_*` setters and the duplicate-globals check, renames only
while no other PR touches `src/`.

## Why it is like this

| What | Historical reason | Survives the aim? |
| --- | --- | --- |
| One file per C file, C-file names, `@see` citations | Forked from three-quake as a line-by-line JS port; diffability against id/QuakeSpasm/Ironwail | Citations yes (JSDoc `@see` works on any file layout); the file cuts no |
| Module singletons | C globals ported as module state, later wrapped in objects | Partly: one sim per Worker/process is a sound web design; singletons *inside* the client and the client reaching into `sv` are not |
| Registration by side effect, setters, locator bags | Breaking import cycles during the layer restructure without untangling them | No |
| Quake-shaped render port | The port was cut around the existing GLQuake renderer | No, if custom games need their own effects, model types or HUD rendering |
| `server/`, `lobby/`, `gamedata/` at top level | Grew as separate Deno programs before `src/` had a Deno platform | No |
| Dense process rules, hand-kept tables, 151k words of archive | ~3,800 of 4,106 commits since 2026-11-01, many parallel agents | Rules that guard the structure go once the structure stops inviting the mistake |

## What is sound

- **three.js** (WebGPU + WebGL2). The scene graph is mostly bypassed, but three
  supplies the WebGL2 fallback, WebXR and TSL; a hand-written WebGPU renderer
  would not be much smaller and would lose WebGL2. Friction is real but local
  (`three_batched_mesh.ts` patches a private r187 method, `gl_lightmap.ts`
  casts to `WebGLBackend`).
- **Room isolation by Worker/process** (`src/app/server_worker.ts`,
  `server/game_server.ts`).
- **Class-based console, keys and pak FS** (`ConsoleSystem`, `KeySystem`,
  `PakFileSystem`): the pattern the rest should follow.
- **Tests mirror `src/`** and are plentiful (137k lines against 179k).
- **`games/shared/` menu toolkit** and the HUD/menu half of the game split.
- **Pak search order** matching Quakespasm-Spiked.

## Against the four aims

- **Web-native.** Blocked mostly by sprawl: browser code lives in `src/app`,
  `src/platform/browser` (drivers mixed with product UI: the 1.4k-line launcher,
  installer, Turnstile, WebMCP), `web/` and `vite.config.ts`. The WebAudio
  device is in `core/sound/snd_dma.ts`; `core/draw/gl_screen.ts` and
  `cl_reconnect.ts` touch the DOM from core. The real build is a Deno script
  that spawns Node Vite and post-processes `dist/`.
- **Base for custom games.** The biggest gap. A new game must fork and edit two
  tables, cannot change content rules or products, must write QuakeC against
  id's field layout, and has no TypeScript hooks for entities, physics, net
  messages or rendering. Two different things are called "games"
  (`src/games/` TS modules, `games/<x>/` content).
- **Modern multiplayer.** Prediction reuses the server's `nq_move`/`nq_phys`
  kernels, but `pmove.ts` (2.5k) re-implements `SV_WalkMove`/`SV_FlyMove`
  around them on the client while the server runs `sv_user`/`sv_phys`; that
  is two movement drivers kept in step by hand. `cl_pred.ts` reads `sv` and
  `localServer` directly for listen servers. Three server tick paths
  (`game_server.ts:707`, `host.ts:735`, `host.ts:852`). The singleton client
  rules out a second predicted world (rollback, bots in-process, split screen).
- **Mobile.** Touch (`touch.ts`, 2.6k) and input (`in_web.ts`, 2.6k) talk to
  core through the `input_port` bag and ask core for HUD footprints, so HUD
  layout and touch layout are coupled through globals. Menus are Quake 2D
  only; there is no UI port for DOM/HTML menus, which phones and accessibility
  would want.

## Decisions (2026-12-12)

1. **Compatibility floor: mods still load.** Unmodified `progs.dat` mods and
   maps load and play; feel may differ. Quake mods were chosen as a broad test
   bed, not as a fidelity target. Protocols 15/666/999 and old demos can go in
   favour of one Icaro wire format. Consequence: server and client share one
   movement module (QuakeWorld's model), `cl_parse` shrinks to one protocol,
   and AGENTS.md's fidelity rules are rewritten.
2. *The TypeScript game API was removed on 2026-12-16; games are written in
   QuakeC.* **Game code: QuakeC and TypeScript, both trusted, built into a fork.** No
   sandbox, so no IcaroScript; TypeScript is the scripting language. The TS
   game API sits beside the QuakeC VM over the same entity table.
3. **Client and server stay separate.** They never share a JS realm.
   Single player also runs its server in a Worker, the client's direct `sv` /
   `localServer` reads go, and the three server tick paths collapse into one.
   Each realm still holds one instance; no `ServerInstance` refactor.
4. **Names by job, with `@see` citations** to id, QuakeSpasm, Ironwail and the
   other source ports, so features can be traced across them.
5. **Deno only.** Deno is the one runtime; established npm packages (three,
   Vite, Playwright) run under it through `npm:` specifiers and `package.json`
   goes. Standard Web APIs first, then established libraries (`jsr:@std/*`
   first) over our own code. Tests use `@std/assert` and `@std/testing`,
   replacing the "plain `Error`s, no framework" rule.
6. **Desktop: archived on a branch.** Electron leaves `dev`; Deno Desktop is
   to be explored later. The PWA covers desktop meanwhile.
7. **Migration: freeze, then big-bang.** Other `src/` work stops while the
   layout and toolchain moves land in one or two large PRs; the rest follows
   in stages.
8. *Reversed on 2026-12-16: Miski and the TypeScript game API were removed.*
   **Miski grows to be the single entity store**, with the Quake-specific
   generic gaps closed on its `1.0.0-alpha` line. The Quake-specific part (the
   word-addressed edict block, `edAlloc`-style reuse) ships as a subpath export
   (`@phughesmcr/miski/quake-compat`) in the same release, so Miski's core
   stays clean and Icaro pins a single JSR version.
9. **`docs/vision.md` is deleted** once AGENTS.md carries the new aim.

### Miski

Checked against the edict model (not benchmarked). As it stands it fits
TypeScript-side and engine components keyed by entity slot, but not the store
under QuakeC, which needs one AoS word block per entity (`progs.ts:111`,
`pr_exec.ts:641-703`). Decision 8 is to close these gaps:

1. Engine-assigned slots (`createAt`, or lowest-free allocation with reserved
   low slots and a time-based reuse veto like `edAlloc`, `pr_edict.ts:180`).
   Today `create()` takes no slot and the allocator is next-fit.
2. Iteration in ascending slot order up to a high-water mark (physics,
   `find`/`nextent` and entity send depend on it); queries go per archetype
   with swap-remove dense lists.
3. Components defined at runtime from progs `entityfields`.
4. A raw word-addressed block component with stable Int32/Float32 views and
   contiguous vec3s, or the VM can't address it.
5. Per-slot dirty bits that catch raw writes, for wire deltas.
6. A preallocated N-deep subset snapshot ring with in-place restore (today
   each rollback capture allocates per column; prediction replays only the
   player anyway).
7. SharedArrayBuffer-backed storage (`PartitionedBuffer extends ArrayBuffer`).
8. A stable 1.0 API (beta.4 renamed every `world.components` verb).

## Recommended target

Shown for the decisions above.

```text
apps/                       every composition root, each with one compose.ts (no side-effect wiring)
  web/                      index.html, sw, main, launcher/installer UI, page Workers
  room-server/              Deno room host (today's server/game_server.ts, room manager)
  lobby/                    one lobby core, Deno and Durable Object adapters
  edge/                     client and LibreQuake Workers
  headless/                 headless host, agent harness, MCP servers
src/
  sim/                      deterministic shared code: math, collision/world, ONE movement module
                            (pmove) used by server physics and client prediction, entity table
  vm/                       QuakeC VM, progdefs ABI, builtin registry; imports no server code
  game-api/                 the TypeScript game API (entities, think/touch, physics hooks,
                            messages), beside the VM over the same entity table
  server/                   session/signon, entity encoder, physics drivers, world builtins
  client/                   net/ (parse, demo, reconnect), predict/, view/, csqc/
  fx/                       particle and effect simulation (renderer only draws it)
  fs/                       pak and virtual FS
  console/                  cmd, cvar, keys (already classes)
  ui/                       screen layout, 2D command list, console draw, menu toolkit, UI port
  audio/                    mixer and spatialisation; output device behind a port
  net/                      netchan and transports; protocol/ shared by client, room server and lobby
  render/                   three.js backend consuming a scene description, not Quake structs
  platform/{browser,deno}/           drivers only: input, touch, audio out, video, storage, transports
  games/{shared,quake,icaro}/        games register at runtime and own content rules and products
content/base/               today's base/
tools/  tests/  docs/
```

Rules the layout enforces by folder rather than by table: sub-layers inside
the engine (`sim < vm < server|client < ui|fx < render`), ports defined by the
consumer and implemented only in `platform/`, nothing in `src/` touches the DOM
at import time because only `apps/` and `platform/browser/` may.

Toolchain: Deno only. One import map (`deno.json`) and one resolution per
dependency; `package.json`, `package-lock.json` and `server/deno.json`'s copy
go; Vite and Playwright run through `npm:`; Vite plugins move to `tools/vite/`
behind a thin config; tests become TS under `deno check` with `@std/assert`;
`docs/archive` leaves the live tree with code citations repointed.

AGENTS.md rules to rewrite: the reference-fidelity and "preserve
player-visible behaviour" rules (now: mods must load and play), protocols
15/666/999 as targets, NQ server physics with QW client prediction, plain
`Error` test asserts, the two import maps, the desktop rows, and every rule
the new layout makes unnecessary (LAYERS rows, TDZ across cycles, `set_*`
setters, renames only while `src/` is quiet).

## Order of work

1. Archive desktop on a branch.
2. Freeze: toolchain consolidation, `apps/` for every root, shared lobby
   protocol, `content/base`, and the folder and file renames, in one or two
   large PRs with no other `src/` PRs open (relative imports make moves
   expensive).
3. Explicit wiring: each app composes its systems in one place; remove
   `serverContext`, `input_port`, `r_bind` and import-time registration; add
   the sub-layers to the layer check.
4. Split god modules by responsibility (`sv_main`, `host_cmd`, `cl_parse`,
   `net_main`, `common/`, `draw/`).
5. Single player's server moves into a Worker; the client stops reading `sv`;
   one server tick path.
6. Contracts: render scene description, runtime game registration, UI port,
   audio output port; one `pmove` for server and client; one Icaro wire
   protocol (15/666/999 dropped).
7. Miski closes its gaps (in its own repo, Quake parts kept apart); the
   entity table moves onto it; the TypeScript game API goes beside the QuakeC
   VM over it.
