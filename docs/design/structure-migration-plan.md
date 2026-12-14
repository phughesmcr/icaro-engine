# Structure migration plan

Draft, 2026-12-12. Carries out the decisions in
[structure-review-2026-12.md](structure-review-2026-12.md). Stages run in
order unless marked as a parallel track. Every stage ends with a PR to `dev`
and passes `deno task ci`.

## Gates

Quake's reference behaviour no longer decides what is correct, so every PR
names its gate:

- **Mechanical** (moves, renames, splits, toolchain, wiring): the test count
  doesn't drop except for deleted features, test outcomes don't change, and the
  `tools/bench` checksums don't change. No behaviour change goes in a mechanical
  PR; that is what keeps this gate a proof.
- **Behaviour** (one `pmove`, the Icaro-only protocol, the entity store, the
  game API): the content sweep (`docs/wiki/games.md`: mods and maps still load
  and play), the netplay baseline (`deno task netplay`, compared with
  `docs/netplay-baseline-2026-12.md`), the browser smoke test, plus the tests
  the PR names.

## Stage 0: before the freeze

0.1 **Rules first.** Rewrite AGENTS.md (and CLAUDE.md where it repeats it)
before any code moves, because every session loads it as overriding and would
otherwise keep restoring fidelity and protocol targets. Replace:

- the reference-fidelity rules with "mods must load and play, `@see` cites
  what a feature traces to";
- the protocols 15/666/999 target, and NQ physics with QW prediction, with one
  Icaro protocol and one `pmove`;
- the plain-`Error` test asserts with `@std/assert`/`@std/testing`;
- the two import maps, npm and the desktop rows with Deno only;
- `docs/vision.md`: deleted, and AGENTS.md's pointer to it replaced by the
  aim in the review.

Mark the layout rules (LAYERS rows, `set_*`, TDZ, renames while `src/` is
quiet) as "until the freeze lands".

0.2 **Archive desktop.** Push `desktop/`'s current state to an archive branch,
then a PR removes `desktop/`, `src/platform/desktop/`, Electron, the `desktop`
task, the desktop tests (6 files) and `docs/wiki/desktop.md` (moved to
`docs/archive/`).

0.3 **Spike: Deno-only toolchain.** Run `vite build`, the dev server with its
plugins, and the Playwright smoke test through `npm:` under Deno, with
`package.json` deleted. Vite 8.4 and Playwright 1.65 run under Deno 2.9.8 when
`nodeModulesDir` is `auto` (`deno install` materialises `node_modules`, which
the `three` alias and Vite's resolver need). The `deno bundle` plus `@std/http`
fallback is not built. zip.js stays two byte-identical copies: the vendored
file Vite bundles (the page's import map and integrity hash) and the jsDelivr
URL in the root import map, because the image's fetch stage has no `web/static/`.

0.4 **Spike: QuakeC over Miski columns.** Benchmark the opcode loop (load,
store, `OP_ADDRESS`/`STOREP`, vectors) on a demo timedemo against today's
per-edict buffers, on a low-end device profile. Fallback if it loses: one
Miski block component per edict holding the word buffer, so Miski owns
identity, order and snapshots while the VM keeps AoS words.

0.5 **The path map.** A script writes `tools/migrate/path_map.json`, one row per
file for all 384 `src/` files and every root in `server/`, `lobby/`, `web/`,
`gamedata/` and `base/`: old path, new path, and its reason. The owner reviews
it before the freeze. God modules that stage 3 will split keep provisional
names.

0.6 **Drain.** Close or merge every open branch that touches `src/` (12 agent
worktrees exist today) and announce the freeze.

## Stage 1: the freeze (two large PRs, no behaviour change)

1.1 **Toolchain PR.** Deno only:

- delete `package.json` and `package-lock.json`; Vite and Playwright go
  through `npm:` in `deno.json`;
- one import map, so `server/deno.json` loses its copy;
- zip.js stays the vendored file for Vite and the jsDelivr URL for Deno
  (see 0.3); the duplicate map in `server/deno.json` is gone;
- the Vite plugins move to `tools/vite/` behind a thin `vite.config.ts`;
- `tests/support/assert.ts` re-exports `@std/assert`, so call sites don't
  change.

1.2 **Layout PR.** Apply the path map with `git mv` and an import codemod
(ts-morph through `npm:`):

- `apps/`: web, room-server, lobby, edge, headless;
- `src/` sub-layers: `sim`, `vm`, `game-api` (empty), `server`, `client`,
  `fx`, `fs`, `console`, `ui`, `audio`, `net`, `render`, `platform`, `games`;
- `content/base`;
- the lobby protocol shared in `src/net/protocol`;
- `gamedata` into `src/platform/deno`;
- tests `.js` to `.ts` with a per-file `// @ts-nocheck` that later PRs remove
  folder by folder.

`tools/layer_graph.js` drops its per-file `LAYERS` table for folder rules,
including the sub-layers. The move commits go in `.git-blame-ignore-revs`, and
AGENTS.md's layout rules are updated in the same PR.

## Stage 2: explicit wiring (mechanical)

Complete; the status and the merged PRs are in
[codebase](../wiki/codebase.md#wiring).

Inventory and PR sequence: [stage-2-wiring.md](stage-2-wiring.md). The aim:

- Each app gets one `compose.ts` that builds its systems and passes them in.
- Remove `serverContext`, the `input_port` bag, `r_bind`, the 35
  register-on-import calls, and DOM use at import time in `src/`.
- After that, the layer check rejects back-edges inside the engine.

Stage 2 deviates from the aim in these ways:

- Shared wiring lives in `src/wire/`. `apps/web` has two compose files (page
  and Worker); `apps/lobby` and `apps/edge` have none.
- The bags become records that only compose fills, and `r_bind`'s state moves
  into `render/` without being threaded through call signatures.
- The layer check rejects `client/` importing `server/`, `ui/` or `fx/`, `ui/`
  and `fx/` importing each other, and `host/` importing `client/`, `ui/` or
  `fx/`. `ui/` and `fx/` may import `client/`. The cycles among `console/`,
  `net/`, `fs/` and `host/` are not rejected yet. (Stage 3 added the rows for
  `sim/`, `vm/` and `server/` importing `host/`.)

## Stage 3: split god modules (mechanical)

Complete; the status and the merged PRs are in
[codebase](../wiki/codebase.md#split-modules).

Inventory and PR sequence: [stage-3-split-modules.md](stage-3-split-modules.md).
It deviates from the aim below: `host_frame`, `ui/draw` and `ui/gl_screen` are
also split, `host_frame` and `host_cmd` move to `host/` (the server tick to
`server/`), and the three nav files are renamed where names clash, not merged (a
merge changes behaviour).

Split `sv_main`, `host_cmd` (per-domain command modules), `cl_parse`,
`net_main` (transport vs lobby/rooms/Turnstile), `common/` and the old `draw/`
by job. This also merges the three nav implementations and gives `STEPSIZE`
one home. Provisional names end here. Server state and the constants `sim/`
and `vm/` read leave `host/server_defs.ts` (to `server/` and `sim/`), so those
folders stop importing `host/`.

## Stage 4: separate realms (behaviour)

Inventory and PR sequence:
[stage-4-separate-realms.md](stage-4-separate-realms.md). The aim:

- Single player's server runs in a Worker, like a hosted room.
- The client stops reading `sv`/`localServer`, and there is one server tick
  path.
- The headless host, the dev sessions' lockstep and tests that run client and
  server together move to the Worker/MessagePort link (or its in-process
  MessageChannel twin for tests).
- Gate: netplay baseline, smoke, content sweep.

Stage 4 deviates from the aim in these ways
([owner's decisions](stage-4-separate-realms.md#owner-decisions)):

- There is no in-process twin of the server: its state is module globals. Tests
  use a server-only realm or the real Worker.
- `localServer()` stays as the page's status record; only the view that reads
  this thread's `sv` goes.

## Stage 5: one protocol, one `pmove` (behaviour)

- The server runs `pmove` for players and the client predicts with the same
  module. Check how FTEQW runs QW player physics for NetQuake progs (its
  `sv_nqplayerphysics` handling, `FTEQW engine/server/sv_user.c`) and cite it
  with `@see` rather than designing afresh.
- Protocols 15/666/999 go; `PROTOCOL_ICARO` becomes the one protocol, and demos
  record it.
- Gate: the content sweep (mods load and play) and the netplay baseline. Feel
  may change; record how in the PR.

## Stage 6: contracts (behaviour)

One PR per step of [the stage 6 contracts](stage-6-contracts.md#prs-and-gates):
six for the renderer, then one each for games, menus and audio.

- Renderer takes a scene description rather than Quake structs; particle
  simulation moves to `fx/`.
- Games register at runtime (`registerGame`) and own their content rules and
  products.
- A UI port: the menu state the accessibility mirror reads. In-game menus stay
  engine-drawn; only the launcher is DOM.
- An audio output port, with WebAudio in `platform/browser`.

## Parallel track: Miski (its own repo and sessions)

This track can start during the freeze. Icaro pins Miski by version from JSR.

- Generic gaps go to Miski's `1.0.0-alpha` line: engine-assigned slots, slot-order
  iteration to a high-water mark, runtime-defined components, per-slot dirty
  bits, a preallocated subset snapshot ring, SAB-backed storage.
- The Quake-specific part (a word-addressed edict block with Int32/Float32
  views and `edAlloc`'s reuse delay) stays out of the core, as a subpath
  export (`@phughesmcr/miski/quake-compat`) in the same release, so Icaro
  pins a single JSR version.

## Stage 7: entity store and TypeScript game API (behaviour)

- The entity table moves onto Miski, as the 0.4 spike decided.
- `game-api/` gives TypeScript games entities, think and touch, physics hooks
  and messages over the same table as QuakeC.
- `games/icaro` becomes the first TS game.
- Gate: content sweep, bench (`tools/bench`), netplay baseline.
- Design: [stage 7](stage-7-entity-store.md), with the
  [owner's decisions](stage-7-entity-store.md#owner-decisions) of 2026-12-14.

## Sizes, for scale

- Files with C-style names: 209 of 384 `src/` files.
- Test files that mention demos: 64 (most stay: Icaro demos remain).
- Protocol 666/999-specific test files: 4. Desktop test files: 6.
