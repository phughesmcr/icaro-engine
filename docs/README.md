# docs

Design notes, reviews and research. Most are snapshots taken at a past revision:
check their claims against the code before relying on them. Their status
sections are updated from the notes in `changes/` (see its README). Their `src/`
paths were moved to the layered layout (#341, #352–#370) at `a04d782`; line
numbers quoted with them weren't rechecked, except where a doc says so.

- `vision.md`: the project's goals and direction. Kept current, not a snapshot.
- `changes/`: change notes, one per PR branch, waiting to be folded into the
  status sections below; its README says what counts as a status section.
- `audit/`: the November 2026 audit against `vision.md`: runtime and standard
  compatibility, rendering, multiplayer security and architecture.
  `audit/README.md` has the decisions, the roadmap and a status section saying
  what has been done since; the five track files are snapshots, each noting
  which of its findings have been addressed. Findings and roadmap items that are
  fully done are cut to one line with the PRs that did them.
- `perf-bundle-2026-12.md`: what the production client loads before the intro
  page and the first frame, what three.js tree-shaking drops, and the chunk
  split that followed (Phase 6, step 6.9). A snapshot.
- `port-review.md`: a fidelity review of the port against the C source. A
  snapshot.
- `rerelease-gaps.md`: what blocked the 2021 rerelease content and how each item
  was done; every item is now done or not needed. A snapshot.
- `always-on-hosting.md`: hosting multiplayer without the home Mac (Containers,
  Durable Objects, VMs), with room memory/CPU/bandwidth measurements and the
  plan. Supersedes the recommendation in `archive/cloudflare-multiplayer.md`,
  but its own recommendation (Containers) was not built, though some steps of
  its plan were: the project went with browser-hosted rooms instead. A snapshot.
- `browser-hosted-rooms.md`: design for rooms hosted in a player's browser tab
  and joined over WebRTC, with a Durable Object lobby for signalling. Built
  through PR 5 (the menus), with reconnect to a browser-hosted room since, and a
  hidden host tab that keeps its room running (measured in desktop Chrome; no
  phone tried), and the same for a shown tab short of animation frames (tried
  with synthetic throttling only); its status line says what has been checked in
  a browser.
- `mobile-roadmap.md`: mobile-friendliness review (controls, rendering, offline,
  lifecycle, networking, competitive landscape) with confirmed bugs and a ranked
  roadmap; its status section lists the items built since (all three tiers but
  the store wrappers, item 23). A snapshot; the review itself was not tested on
  a device, the status section records a later test on one phone, and tier 3 was
  checked only in emulation.
- `agent-interface.md`: research and plan for making the engine playable by LLM
  agents and RL (lockstep clock, text observations, macro actions, MCP/Gymnasium
  adapters). Phase 1 (`src/games/quake/agent.js`) is built, and so are headless
  play, the stdio MCP server, seeded randomness, the navigation graph
  (`src/games/quake/nav.js`, built offline by `tools/nav/nav_build.js` and at
  map load in agent games), the `goto`, `turn_to` and `attack` macros (which
  stop on damage or a new enemy), the ASCII `map` tier, the numeric `rl` tier,
  the browser-only `screen` tier and a Gymnasium env (`tools/gym/icaro_env.py`);
  its status section says what isn't. A snapshot.
- `librequake-content.md`: LibreQuake as the browser's standard content: the
  intro page and its gate, full or lite, resumable download and hash check,
  quota, hosting the zips, and the CSP. Its status line says what is built.
- `base-content.md`: design for a small basedir of Icaro's own (`?base=icaro`, a
  pak built from sources in the repository), so the engine boots, shows its
  console, menus and HUD, loads a map and runs most tests with no LibreQuake or
  id data: what the engine loads and which missing files are fatal, the source
  and licence of each item, the build, the pak rule, the size budget, which
  tests could move, PR-sized steps, the maintainer's decisions of 2026-12-02
  (deploying the pak, LibreQuake's palette, no `pop.lmp`, a 2 MiB budget) and of
  2026-12-03 (`progs.dat`, name, intro default, engine pak, art). Steps 1 to 10
  are built (the base ships with the client, intro design step 1), and the intro
  design's step 4 replaces step 11.
- `intro-design-2026-12.md`: the intro page and first run as measured before
  step 1, a recommended HTML launcher that starts in Icaro's base, the engine
  pak below `id1`, the options, ordered steps and the maintainer's answers
  (2026-12-03) to its questions. Steps 1 to 7 and 10 are built; the others are
  design.
- `style-cleanup-plan.md`: the decision to adopt `deno fmt` (two-space indent,
  80 columns) and collapse the C-style comment banners, and the status of each
  tier: 0 to 3 done, tier 4 fixed file by file. The trial results and the
  catch-up recipe for open PRs are in git history.
- `fidelity-baseline-2026-12.md`: single-player Quake and mod compatibility
  measured on `dev` `0f2f05b`: which maps and demos run, the gaps found with
  their references, and what wasn't checked. A snapshot; Phase 7's steps are in
  `architecture-plan.md`.
- `agent-tools-design-2026-12.md`: Phase 8 (8.1 to 8.7 approved), the tools an
  agent uses to inspect, drive and verify the engine: the evidence from Phase
  7's PRs, a scripted headless or browser session, capture and compare,
  introspection, security rules, and the maintainer's decisions. Steps 8.1, 8.2,
  8.6 and 8.7 are built (`tools/dev/README.md`).
- `multiplayer-design-2026-12.md`: the evidence for Phase 9 (proposed): how the
  transports, `PROTOCOL_ICARO`, the server, prediction and rooms work; gaps
  against QW, QuakeSpasm and Ironwail; open audit findings; a baseline and what
  wasn't checked. Found by reading on `dev` `d40509a`; nothing is built.
- `csqc-design-2026-12.md`: design for a HUD-only CSQC (Phase 7, step 7.9): a
  second progs beside the server's, the builtins, what a remote server can reach
  through it, custom stats, and the cut of step 7.10. All of 7.10 is built:
  shared builtins, the second VM, custom stats, the 2D draw functions, the HUD
  (a to e), loose files (f) and Arcane Dimensions' extras (g).
- `perf-baseline-2026-12.md`: low-end performance measured on `dev` `d92d4b9`
  (frame time on `lq_e1m1`, `lqdm2` and `lqdm4`, both backends, both profiles;
  where the time goes; bench checksums; the harness's limits) and the raw data
  paths. A snapshot; Phase 6's steps are in `architecture-plan.md`.
- `perf-device-2026-12.md`: step 6.D's pass on a real phone (Galaxy S25 Ultra):
  frame, GPU and load times, heap, draws, five minutes of thermals, the
  `vid_dynres` estimate fault (since fixed, #456) and which Phase 6 estimates
  now have device numbers. A snapshot.
- `perf-memory-load-2026-12.md`: step 6.8's heap snapshot of `lq_e1m1` (what
  holds the JS heap and the native memory), the load-phase timeline at 4× and
  its `icaro:*` marks, the two fixes (alias vertices as typed arrays, a lazy nav
  graph) with before/after numbers, and what is left.
- `perf-world-batches-2026-12.md`: step 6.6a's prototype of fewer, larger world
  batches (texture arrays and a lightmap array) and its measurements on
  `lq_e1m1` and `lqdm4` (objects, draw calls, GPU and frame time, a pixel check
  against the base), the go/no-go and the 6.6b design. A snapshot on `dev`
  `9530f25`; the prototype is on a branch, not merged.
- `architecture-plan.md`: a staged plan to split `src/` into platform, core and
  game layers with downward imports only: the file-by-file assignment, the edges
  that break the rule, the cut that keeps the renderer out of the dedicated
  server, duplicated state, TypeScript and bundling, and PR-sized steps.
  Measured on `dev` at 694b2cc; a snapshot. Since then the `gl_model.js` split
  it raises (open question 10) has been done (PR #280), and so have step 1, the
  layer checker and its ratchet (PR #295), and step 2, deleting unused
  duplicates (PR #312). The libraries are vendored (PRs #332 and #334), and it
  records what a `deno bundle` trial found. Since then the client is bundled
  (`deno bundle` in #338, Vite in #341), #341 built the layers (`src/platform/`,
  `src/core/`, `src/games/quake/`, `src/app/`), and its "Target, 2026-12"
  section sets the phases that followed: the renderer behind a port in
  `src/render/` (#353, #355), owned state objects (#357–#363), and the game
  module and engine moves (#365–#370). Phase 4E wasn't merged at `a04d782`.
- `protocol-design.md`: design for a versioned Icaro network protocol: the hello
  with a revision, a game profile and capability words, a reserved svc range for
  Icaro's own messages, room for games that aren't Quake (Hexen II as the worked
  example), readers for 15/666/999 demos, and a migration plan. Compares FTEQW,
  Quakespasm-Spiked, DarkPlaces and Ironwail. Migration steps 1 to 3 are built;
  steps 4 to 6 are design only.
- `desktop-spike.md`: why the desktop build isn't Deno Desktop: a one-day spike
  with Deno Desktop 2.9.8 on macOS found a blocker in each backend, and its
  verdict was not to ship on 2.9.8. The desktop host was then built on Electron
  (`desktop/`, #341). The full report is in git history.
- `engine-interfaces.md`: the interfaces Phase 2 of the architecture work
  implements: `RenderFrame`, `RenderSession`, the `Renderer` port, the sound
  listener and `GameModule`, in TypeScript. Starts from a count of what the
  renderer reads from client state (`r_scene`) and of every hook setter, and
  ends with block ownership for the two Phase 2 steps, risks, and the user's
  decisions on its open questions (2026-12-01). Measured on `dev` at `791098b`;
  a snapshot. Since then the `Renderer` port, `RenderFrame`, `RenderSession` and
  the `SoundListener` interface are in `src/core/render_port.ts` (#353), and
  `GameModule` and `GameClient` in `src/core/game_module.ts` (#365, #366).
- `archive/`: dated snapshots that are no longer updated, kept because other
  docs and code cite them:
  - `browser-check-2026-11-27.md`: a browser check of `dev` at `bf3915f` after
    the LibreQuake and protocol merges, with an in-game console audit of all 54
    LibreQuake maps and a manual Safari checklist. A snapshot; its status line
    lists the fixes merged since.
  - `browser-check-content-2026-11-27.md`: a browser check of `dev` at `3603119`
    across content sets (id1, hipnotic, rogue, quoth, the rerelease and its
    add-on mg1, LibreQuake): play, save and load, bundled demos, a map sweep
    with a console audit, and the HUD styles. A snapshot; its status line says
    which of its follow-ups have been fixed or addressed since.
  - `browser-check-2026-11-28.md`: a browser check of `dev` at `3c2e5e0` after
    #293–#312: rendering, the HUD, the shader warm-up, music formats, a
    browser-hosted room between two tabs of one pane, save and load, and demos.
    A snapshot; several results rest on injected, generated or faked inputs,
    which it marks. Its status line says which of its follow-ups have been fixed
    or addressed since.
  - `live-test-2026-11-29.md`: the maintainer's hand test of the live site after
    redeploying both Workers from `dev` at `62e731c`: the bundled client,
    offline start, and a room between a desktop and a phone on mobile data
    through the Cloudflare lobby. A snapshot; whether TURN was used is unknown.
  - `port-inventory.md`: every C function, cvar and command in the GLQuake
    build's files checked for a counterpart in the port, with the ranked list of
    gaps. `tools/port_inventory.py` regenerates its raw tables; the analysis
    around them is only spot-updated.
  - `threejs-review.md`: a review of the Three.js rendering code against r183,
    with the status of each finding. A snapshot: since #341 the renderer is
    Three.js 0.187's `WebGPURenderer` with a WebGL2 fallback, and the findings
    weren't rechecked against it.
  - `cloudflare-multiplayer.md`: research notes on hosting multiplayer behind
    Cloudflare; its status note says how `quake.anglezarke.games` is served now.
    Its claims about this repository were rechecked on 2026-11-26; the
    Cloudflare facts were not, and can change. Superseded by
    `always-on-hosting.md`.
