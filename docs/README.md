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

## Content

- [base-content.md](base-content.md): Icaro's own base content (`?base=icaro`)
  and engine pak.
- [librequake-content.md](librequake-content.md): LibreQuake as the browser's
  standard content: download, quota, hosting and CSP.

## Designs

Code cites these.

- [protocol-design.md](design/protocol-design.md): the versioned Icaro
  protocol.
- [browser-hosted-rooms.md](design/browser-hosted-rooms.md): rooms hosted in a
  browser tab, joined over WebRTC through a lobby.
- [agent-interface.md](design/agent-interface.md): the engine as played by LLM
  agents.
- [shipping-a-game.md](design/shipping-a-game.md): how someone else builds and
  ships a game on Icaro. Accepted, not built.
- [horde-game.md](design/horde-game.md): the proof game, a multiplayer horde party
  game. Waits for the owner's approval; moves to the game's own repository.

## Reviews and measurements

- [multiplayer-security.md](audit/multiplayer-security.md): the threat model of
  netcode, rooms and the lobby, and the URL parameter rules.
- [netplay-baseline](netplay-baseline-2026-12.md): netplay measurements and the
  thresholds later fixes were held to.

## Deleted documents

Finished plans, audits, browser checks and measurement reports are deleted, not
archived. The wiki and code comments name some of them, and number their items
(mobile items, "step 6.6", findings such as F8). Read one, or list them, at the
last commit that had them:

```sh
git ls-tree -r --name-only 46d38db docs
git show 46d38db:docs/mobile-roadmap.md
```

The designs the 2026-12 restructuring followed (`docs/design/`:
`structure-review-2026-12.md`, `structure-migration-plan.md`,
`engine-interfaces.md`, `server-worker.md` and the three `stage-` files) are at
9a5b32e. What they left open is on the wiki.

The guide for game makers (`GAMEDEV.md`) and its starter game (`templates/game/`)
are at 6892366; they were deleted until the engine settles.

"step N" is from `docs/archive/architecture-plan-2026-11.md`, "step 2.M" to "8.M"
from `docs/archive/architecture-phases-2026-12.md`, and "step 9.M" and "10.M"
from `docs/architecture-plan.md`. The branch `archive/desktop-electron` keeps the
Electron app.
