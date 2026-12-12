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
  [mobile](wiki/mobile.md), [desktop](wiki/desktop.md),
  [agent](wiki/agent.md), [games](wiki/games.md),
  [base-content](wiki/base-content.md), [perf](wiki/perf.md),
  [codebase](wiki/codebase.md).

## Direction and rules

- [vision.md](vision.md): the project's goals and direction.
- [architecture-plan.md](architecture-plan.md): the five layers of `src/`, how
  steps are run, and the decisions of Phases 9 and 10.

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
- [agent-tools-design](design/agent-tools-design-2026-12.md): the tools an
  agent uses to inspect, drive and verify the engine.
- [csqc-design](design/csqc-design-2026-12.md): the HUD-only CSQC.
- [csqc-full-design](design/csqc-full-design.md): full CSQC: every client
  symbol of QSS, FTE and DarkPlaces with its PR or reason, and the PRs to get
  there.
- [intro-design](design/intro-design-2026-12.md): the HTML launcher and first
  run.

## Reviews and measurements

- [multiplayer-security.md](audit/multiplayer-security.md): the threat model of
  netcode, rooms and the lobby, and the URL parameter rules.
- [mobile-roadmap.md](mobile-roadmap.md): the mobile review that code cites by
  item and bug number.
- [netplay-baseline](netplay-baseline-2026-12.md): netplay measurements and the
  thresholds later fixes were held to.
- [perf-bundle](perf/perf-bundle-2026-12.md): what the production client loads
  before the intro page and first frame.
- [perf-world-batches](perf/perf-world-batches-2026-12.md): what the
  world-batching steps 6.6b and 6.7 rest on.
- [browser-check-2026-12-11](browser-check-2026-12-11.md): `dev` after the
  renames and the particle work, on both renderers, with AD, the mission
  packs, a QSS demo and host prediction.
- [browser-check-2026-12-11-webkit](browser-check-2026-12-11-webkit.md):
  Playwright's WebKit on both renderers and in rooms with Chromium; Firefox
  wouldn't start.
- [browser-check-2026-12-12](browser-check-2026-12-12.md): `dev` once the
  full CSQC plan had merged, on both renderers, with FTE's csqctest, AD,
  Copper and netplay through the new `multicast`.

## Step numbers in code comments

- "step N" of the architecture plan: steps 1 to 16 of
  [architecture-plan-2026-11](archive/architecture-plan-2026-11.md).
- "step N.M" such as 6.6, for Phases 2 to 8:
  [architecture-phases-2026-12](archive/architecture-phases-2026-12.md).
- "step 9.M" and "step 10.M": [architecture-plan.md](architecture-plan.md).

## archive/

[archive/](archive/) holds dated snapshots: the November and December 2026
audits (`archive/audit/`), earlier plans, the engine maps, design evidence,
performance baselines and browser checks. They are not updated; check their
claims against the code.
