# docs

Design notes, reviews and research. Most are snapshots taken at a past revision:
check their claims against the code before relying on them. Status sections are
updated from the notes in `changes/` (see its README). Their `src/` paths were
moved to the layered layout (#341, #352–#370) at `a04d782`; line numbers quoted
with them weren't rechecked, except where a doc says so.

## Current

- `vision.md`: the project's goals and direction. Kept current.
- `architecture-plan.md`: the current plan: the five layers of `src/`
  (`platform/`, `core/`, `render/`, `games/`, `app/`), what is left of
  Phases 2 to 8, how steps are run, Phase 9 (multiplayer, done) and Phase 10
  (Icaro apart from Quake, done).
- `engine-map.md`: where the Quake subsystems live under `src/`, and the
  December 2026 census of WinQuake, GLQuake, QuakeWorld, the software
  renderer, Ironwail, QuakeSpasm, QuakeSpasm-Spiked and FTEQW.
- `engine-by-area.md`: that same map grouped by engine area (console, client,
  server, QuakeC, net, renderer, sound, platform, model).
- `ts-refactor-plan.md`: idiomatic TypeScript conventions, compiler settings,
  area-by-area refactor roadmap and per-area verification gates for `src/`.
- `audit/`: the November 2026 audit against `vision.md` (runtime and standard
  compatibility, rendering, multiplayer security, architecture).
  `audit/README.md` has the decisions, roadmap and status; the track files are
  snapshots. `audit/fteqw-review-2026-12.md` is a December 2026 review of
  `src/` against FTEQW: ranked robustness and security findings.
  `audit/fidelity-2026-12.md` checks `engine-by-area.md` and ported behaviour
  against id, QuakeSpasm and Ironwail: ranked fidelity fixes, none made yet.
- `base-content.md`: Icaro's own base content (`?base=icaro`) and engine pak.
  Steps 1 to 10 are built; the intro design's step 4 replaces step 11.
- `librequake-content.md`: LibreQuake as the browser's standard content (intro
  gate, download, quota, hosting, CSP). Its status line says what is built.
- `mobile-roadmap.md`: mobile review and ranked roadmap. All three tiers are
  built but the store wrappers (item 23); tested on one phone, tier 3 only in
  emulation.

- `browser-check-2026-12-09.md`: a browser check of `dev` at `adc758a`, after
  the TypeScript refactor: both renderers, menus, HUD, audio and touch. A
  snapshot; it found nothing to fix.

- `netplay-baseline-2026-12.md`: step 9.5's measurements of netplay before the
  Phase 9 fixes (inputs, prediction error, remote players, cost), the gaps
  ranked, and the thresholds for 9.8 to 9.13.

## design/

Design notes for a phase or a feature, with the evidence and the maintainer's
decisions. Code cites them.

- `design/multiplayer-design-2026-12.md`: the evidence for Phase 9: transports,
  `PROTOCOL_ICARO`, server, prediction and rooms; gaps against QW, QuakeSpasm
  and Ironwail. Read on `dev` `d40509a`; nothing is built.
- `design/protocol-design.md`: the versioned Icaro protocol (hello, game
  profile, capability words, reserved svc range, non-Quake games, 15/666/999
  demo readers). Migration steps 1 to 3 are built; 4 to 6 are design only.
- `design/browser-hosted-rooms.md`: rooms hosted in a browser tab, joined over
  WebRTC through a Durable Object lobby. Built through PR 5 (the menus), with
  reconnect since, and a hidden host tab that keeps its room running (measured
  in desktop Chrome; no phone tried), and the same for a shown tab short of
  animation frames (synthetic throttling only); its status line says what was
  checked in a browser.
- `design/agent-interface.md`: making the engine playable by LLM agents and RL:
  lockstep clock, observation tiers, macros, MCP and Gymnasium adapters. Built:
  Phase 1 (`src/core/agent/agent.ts`), headless play, the MCP server
  (stdio and HTTP), seeded randomness, the navigation graph
  (`src/core/agent/nav.ts`, built offline by `tools/agent/nav_build.js`
  and at map load in agent games), the `goto`, `turn_to` and `attack` macros,
  the `map`, `rl` and browser-only `screen` tiers, and a Gymnasium env
  (`tools/agent/icaro_env.py`). Its status section says what isn't.
- `design/agent-tools-design-2026-12.md`: Phase 8, the tools an agent uses to
  inspect, drive and verify the engine. All of Phase 8 (steps 8.1 to
  8.14) is built (`tools/dev/README.md`).
- `design/csqc-design-2026-12.md`: the HUD-only CSQC (steps 7.9 and 7.10). All
  of 7.10 is built.
- `design/intro-design-2026-12.md`: the HTML launcher and first run. All ten
  steps are built.
- `design/engine-interfaces.md`: Phase 2's interfaces (`RenderFrame`,
  `RenderSession`, the `Renderer` port, `SoundListener`, `GameModule`), measured
  on `dev` `791098b`. Now in `src/core/draw/render_port.ts` (#353) and
  `src/core/game/game_module.ts` (#365, #366).

## perf/

Phase 6 performance measurements. Snapshots; Phase 6's steps are in
`archive/architecture-phases-2026-12.md`.

- `perf/perf-baseline-2026-12.md`: low-end frame times on `dev` `d92d4b9`, both
  backends and profiles, and where the time goes.
- `perf/perf-device-2026-12.md`: step 6.D on a Galaxy S25 Ultra: frame, GPU and
  load times, heap, draws and thermals.
- `perf/perf-bundle-2026-12.md`: what the production client loads before the
  intro page and first frame, and the chunk split that followed (step 6.9).
- `perf/perf-memory-load-2026-12.md`: step 6.8's heap snapshot and load
  timeline, with the two fixes that followed.
- `perf/perf-world-batches-2026-12.md`: step 6.6a's world-batching prototype
  (on a branch, not merged), its measurements and the 6.6b design.

## archive/

Dated snapshots, kept because other docs and code cite them. Only their
status sections and done-lists (`port-review.md`, `rerelease-gaps.md`,
`style-cleanup-plan.md`) are still updated.

- `architecture-plan-2026-11.md`: the first architecture plan at `694b2cc`.
  Code comments citing "step N" of the architecture plan mean its steps 1 to 16.
- `architecture-phases-2026-12.md`: why the target changed in 2026-12, and
  Phases 2 to 8 as decided. Code comments citing a numbered step such as 6.6
  mean this file.
- `fidelity-baseline-2026-12.md`: single-player Quake and mod compatibility
  measured on `dev` `0f2f05b`.
- `port-review.md`: a fidelity review of the port against the C source.
- `port-inventory.md`: every C function, cvar and command in the GLQuake build
  checked for a counterpart, with the ranked gaps. `deno task ref` looks up
  one name.
- `rerelease-gaps.md`: what blocked the 2021 rerelease and how each item was
  done; all are done or not needed.
- `style-cleanup-plan.md`: adopting `deno fmt` and collapsing the C banners;
  tiers 0 to 3 done, tier 4 file by file.
- `threejs-review.md`: a review of the Three.js code against r183, not
  rechecked against 0.187's `WebGPURenderer`.
- `always-on-hosting.md`: hosting multiplayer without the home Mac
  (Containers, Durable Objects, VMs), with room memory, CPU and bandwidth
  measurements. Its recommendation (Containers) wasn't built; the project went
  with browser-hosted rooms.
- `cloudflare-multiplayer.md`: earlier research on hosting behind Cloudflare,
  superseded by `always-on-hosting.md`; its status note says how
  `quake.anglezarke.games` is served.
- `desktop-spike.md`: why the desktop build is Electron, not Deno Desktop
  2.9.8.
- `browser-check-2026-11-27.md`, `browser-check-content-2026-11-27.md`,
  `browser-check-2026-11-28.md`: browser checks of `dev` at `bf3915f`,
  `3603119` and `3c2e5e0`; each status line lists the follow-ups fixed since.
- `live-test-2026-11-29.md`: the maintainer's hand test of the live site at
  `62e731c`, a desktop and a phone in one room.
