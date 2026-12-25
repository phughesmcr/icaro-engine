# docs

What the engine does, what is missing and what is planned is in the
[engine wiki](wiki/README.md), one page per area. Status lives only there. The
other documents say why things are as they are.

## Wiki

- Quake areas: [console](wiki/console.md), [cvars](wiki/cvars.md),
  [client](wiki/client.md), [server](wiki/server.md), [quakec](wiki/quakec.md),
  [net](wiki/net.md), [renderer](wiki/renderer.md), [sound](wiki/sound.md),
  [model](wiki/model.md), [platform](wiki/platform.md).
- Icaro areas: [netplay](wiki/netplay.md), [web](wiki/web.md),
  [mobile](wiki/mobile.md), [agent](wiki/agent.md), [games](wiki/games.md),
  [base-content](wiki/base-content.md), [trenchbroom](wiki/trenchbroom.md),
  [perf](wiki/perf.md), [codebase](wiki/codebase.md).
- [parity](wiki/parity.md): what separates Icaro from FTEQW, and so from 0.1.0.

## Designs

Code cites these.

- [rerelease-bots-nav.md](design/rerelease-bots-nav.md): the rerelease's bots
  and `.nav` monster pathing.
- [demo-recording.md](design/demo-recording.md): recording demos that other
  engines play. Step 1 is built.
- [shipping-a-game.md](design/shipping-a-game.md): how someone else builds and
  ships a game on Icaro. Accepted, not built.

## Deleted documents

Finished plans, audits, browser checks and measurement reports are deleted, not
archived. The wiki and some tests still name a few of them, or number their items
("step 6.6", findings such as F8). Read one, or list them, at the
last commit that had them:

```sh
git ls-tree -r --name-only 46d38db docs
git show 46d38db:docs/mobile-roadmap.md
```

The designs the 2026-12 restructuring followed (`docs/design/`:
`structure-review-2026-12.md`, `structure-migration-plan.md`,
`engine-interfaces.md`, `server-worker.md` and the three `stage-` files) are at
9a5b32e. What they left open is on the wiki.

The multiplayer and security audit (`docs/audit/multiplayer-security.md`, its
findings S1 to S10 and the URL parameter rules) and the Phase 9 netplay baseline
(`docs/netplay-baseline-2026-12.md`, gaps G1 to G11) are at 4a0d01a.

The guide for game makers (`GAMEDEV.md`) and its starter game (`templates/game/`)
are at 6892366; they were deleted until the engine settles.

The finished designs for Icaro's base content (`docs/base-content.md`), LibreQuake
as the standard content (`docs/librequake-content.md`), the agent interface and
browser-hosted rooms (`docs/design/agent-interface.md`,
`docs/design/browser-hosted-rooms.md`), and the built parts of
`docs/design/protocol-design.md`, are at 309e0a6, and their longer texts, with
history, at fe7b366. What they left open is on the
wiki. `docs/design/protocol-design.md` ended with its migration, and its wire
rules are on [net](wiki/net.md#the-wire-format).

The design of revision 21's player and client data deltas
(`docs/design/player-deltas.md`) is at ba095f2; what it built is on
[net](wiki/net.md#snapshot-deltas).

"step N" is from `docs/archive/architecture-plan-2026-11.md`, "step 2.M" to "8.M"
from `docs/archive/architecture-phases-2026-12.md`, and "step 9.M" and "10.M"
from `docs/architecture-plan.md`. The branch `archive/desktop-electron` keeps the
Electron app.
