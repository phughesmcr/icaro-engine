# docs

What the engine does, what is missing and what is planned is in the
[engine wiki](wiki/README.md), one page per area. Status lives only there. The
other documents say why things are as they are.

## Wiki

- Quake areas: [console](wiki/console.md), [client](wiki/client.md),
  [server](wiki/server.md), [quakec](wiki/quakec.md), [net](wiki/net.md),
  [renderer](wiki/renderer.md), [sound](wiki/sound.md),
  [model](wiki/model.md), [platform](wiki/platform.md).
- Icaro areas: [netplay](wiki/netplay.md), [web](wiki/web.md),
  [mobile](wiki/mobile.md), [agent](wiki/agent.md), [games](wiki/games.md),
  [base-content](wiki/base-content.md), [perf](wiki/perf.md),
  [codebase](wiki/codebase.md).

## Content

- [base-content.md](base-content.md): Icaro's own base content (`?base=icaro`)
  and engine pak.
- [librequake-content.md](librequake-content.md): LibreQuake as the browser's
  standard content: download, quota, hosting and CSP.

## Designs

Code cites these.

- [engine-interfaces.md](design/engine-interfaces.md): `RenderFrame`,
  `RenderSession`, the `Renderer` port, `SoundListener`, `GameModule`.
- [server-worker.md](design/server-worker.md): the server in a Web Worker.
- [protocol-design.md](design/protocol-design.md): the versioned Icaro
  protocol.
- [browser-hosted-rooms.md](design/browser-hosted-rooms.md): rooms hosted in a
  browser tab, joined over WebRTC through a lobby.
- [agent-interface.md](design/agent-interface.md): the engine as played by LLM
  agents and RL.
- [stage-5-pmove-protocol](design/stage-5-pmove-protocol.md): QuakeWorld
  movement for players, and playback-only readers for old demos.
- [stage-6-contracts](design/stage-6-contracts.md): the scene, game
  registration, UI and audio ports.
- [stage-7-entity-store](design/stage-7-entity-store.md): one edict word
  block for QuakeC and a TypeScript game API.

## Reviews and measurements

- [structure-review-2026-12.md](design/structure-review-2026-12.md): what is
  where and why, the root causes of the structure's problems, the decisions of
  2026-12-12 and the target layout.
- [structure-migration-plan.md](design/structure-migration-plan.md): the
  staged migration to that layout, with a gate for each PR.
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

The guide for game makers (`GAMEDEV.md`) and its starter game (`templates/game/`)
are at 6892366; they were deleted until the engine settles.

"step N" is from `docs/archive/architecture-plan-2026-11.md`, "step 2.M" to "8.M"
from `docs/archive/architecture-phases-2026-12.md`, and "step 9.M" and "10.M"
from `docs/architecture-plan.md`. The branch `archive/desktop-electron` keeps the
Electron app.
