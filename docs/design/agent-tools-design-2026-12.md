# Phase 8: agent and MCP interfaces for engine development

Design note, 2026-12-03, on `dev` `9c808ac`. Nothing here was built then. Since,
**Done (#516):** step 8.1, the headless session and scenario runner
(`tools/dev/README.md`), **Done (#514):** step 8.6, inspection of cvars,
commands and files, **Done (#523):** step 8.2, the browser backend and the
base-commit checkout helper (`tools/dev/README.md`), and **Done (#522):** step
8.7, the edict tool (`src/app/dev/edicts.ts`). The steps are Phase 8 in
`../archive/architecture-phases-2026-12.md`; the maintainer's decisions are at
the end.

This is about the tools an agent uses to **build** Icaro: to inspect, drive and
verify it. `../agent-interface.md` is about agents **playing** it, and its
fair-play rule (no truth tiers on a remote server) stands.

## What exists

- **Play surface** (`src/games/quake/agent.ts`): lockstep stepping, `goto`,
  `turn_to`, `attack`, observations, RL, `cmd`, menu, screenshots.
  `window.icaro`, the MCP server (`server/agent_mcp.ts`) and WebMCP wrap it.
- **Headless engine** (`server/headless_host.js`): one engine per process, no
  renderer, no sound.
- **Browser harness** (`tools/browser/`, Node and Playwright): `smoke` and
  `perf`, with fixed scenarios, and a temporary data folder that holds only
  LibreQuake.
- **Benchmarks** (`tools/bench/`), and the `icaro-browser-check` skill, which
  drives the desktop app's browser pane through `window.icaro`.
- **Page globals** for debugging: `window.sv`, `cl`, `cls`, `scene`, `camera`,
  `renderer` and `Cbuf_AddText` (`src/app/engine_start.js`), also in production
  builds.

Coding sessions don't have the MCP server connected, and its content is fixed by
its process arguments.

## Evidence

Source: the bodies of PRs #462 to #505. Of the 44, 8 only fold change notes; the
other 36 were read (35 merged; #505 was open on 2026-12-03). A row is a place a
session built something throwaway, wrote engine state by hand, or left something
unchecked for want of a tool. "Step" is the Phase 8 step that would have served
it. 27 of the 36 PRs have a row. #488 (`curl` on a Worker's headers) and #499
(Electron) are left out because no tool here would serve them, and #493 because
what it built is committed, in `smoke`.

| PR   | What happened                                                                                                             | Step     |
| ---- | ------------------------------------------------------------------------------------------------------------------------- | -------- |
| #462 | Changed a `b_shell1.bsp` entity's surface flags to sky at runtime to make a test case                                     | 8.1      |
| #464 | `viewsize`, `gamma`, underwater and backend checked by eye; "combinations were not all crossed"                           | 8.3, 8.4 |
| #465 | Toggled liquid meshes by hand; the WebGPU water basin stayed unchecked because "viewpoints tried didn't show it"          | 8.3, 8.7 |
| #466 | Measured the underwater filter with white noise injected into the effects bus                                             | 8.1      |
| #467 | Synthetic `visibilitychange`/`pagehide` events with the agent flag cleared                                                | 8.1      |
| #468 | Scanned `progs.dat` files by script; found that a mod's loose `progs.dat` never loads (413116 bytes ran, not 591990)      | 8.6      |
| #469 | Moved the player by writing server state from the console; read client lerp state                                         | 8.7      |
| #471 | Counted surface rebuilds and mean brightness in the pane; hunted a view where the effect showed                           | 8.1, 8.3 |
| #473 | Wrote scale and origin to server edicts through page globals, without relinking, so visibility stayed unchecked           | 8.4, 8.7 |
| #475 | "Headless tour (scratch driver, not committed)" of Arcane Dimensions maps, counting `packet overflow`                     | 8.5      |
| #476 | Compared the zoomed view with `fov 30` by screenshot                                                                      | 8.4      |
| #477 | Headless check of which `.ent` loaded, its `path_id`, classnames and edict count (178 against 142)                        | 8.6      |
| #479 | Menus checked in the pane by synthetic touch at 740x360                                                                   | 8.1      |
| #480 | Removed and restored the saved config; per-cvar keys stayed, so "the browser check says nothing" about those cvars        | 8.1, 8.6 |
| #482 | Playwright measurement scripts kept outside the repo                                                                      | 8.1      |
| #483 | Intercepted a link click to check a download                                                                              | 8.1      |
| #485 | Read the music element's and blob's state by hand                                                                         | 8.1      |
| #489 | Counted WebGPU validation errors (up to 121653) on `ad_tears` across builds; smoke had passed throughout                  | 8.5      |
| #490 | `server_bench` A/B against the base by hand                                                                               | 8.9      |
| #491 | The pane check ran hidden, on one renderer                                                                                | 8.2      |
| #494 | Two batches of 10 alternating bench runs and 8 more alternating processes, by hand, to tell JIT warm-up from a regression | 8.9      |
| #496 | Headless Playwright run with the engine pak aborted or answering 404                                                      | 8.1      |
| #497 | Screenshots against the base with time frozen; its own perf script because "the harness mounts only LibreQuake"           | 8.4, 8.5 |
| #501 | Overlay pixel hashes, old against new, on both renderers                                                                  | 8.4      |
| #502 | "A before/after pixel comparison of the HUD" listed as not verified                                                       | 8.4      |
| #503 | One-off Playwright script over the launch table at three viewports                                                        | 8.1      |
| #505 | Checked what reference `default.cfg` files bind before picking a key                                                      | 8.10     |

PRs per group (a PR counts once in each group it appears in):

| Group                          | Steps    | PRs |
| ------------------------------ | -------- | --- |
| Scripted sessions              | 8.1, 8.2 | 12  |
| Deterministic capture, compare | 8.3, 8.4 | 8   |
| Inspect and edit engine state  | 8.6, 8.7 | 6   |
| Tour and perf on any content   | 8.5      | 3   |
| Bench A/B                      | 8.9      | 2   |
| Reference lookup               | 8.10     | 1   |
| Multi-client harness           | Phase 9  | 0   |

Outside the window, counted separately:

- Phase 6's shared notes folder holds 24 `.mjs` scripts (besides #482's three,
  counted above). The screenshot driver was rewritten per step (`p65_shots`,
  `p66a_shots`, `p66b_shots` with `p66b_diff`, `p67_shots`, `p67_shots2`).
  `p66b_shots` freezes time by redefining `host_timing.realtime` and `cl.time`
  with `Object.defineProperty`, after importing the modules from the dev server.
- `../archive/fidelity-baseline-2026-12.md`'s sweep of 360 maps used a scratch
  headless driver, and its command and cvar diff against Ironwail was one-off
  too.
- `../rerelease-gaps.md` (throwaway scripts) and
  `../perf/perf-device-2026-12.md` (one-off probes).

**Limits of the evidence.** No session logged time, so "time saved" below is a
judgement from counts and from how much each instance had to build. 25 of the
PRs cite reference C files, but reading a function is not something a name
lookup replaces.

**No tool here fixes:** listening (#466, #485), real phones, headsets, Safari
and Firefox, live QUIC or WebRTC, pointer lock (#476), the Electron app (#499),
the deployed Worker's headers (#488), or registered data in CI.

## Proposal

Ranked by agent time saved.

1. **One scripted session, headless or browser** (8.1, 8.2). An agent writes ten
   lines instead of a driver. Everything else builds on it.
2. **Deterministic capture and compare** (8.3, 8.4). Freeze time, exact view,
   both renderers, this branch against a base commit.
3. **Introspection** (8.6, 8.7, 8.8). Cvars, commands, which file wins, edicts
   and entities (the console since a mark comes with the session, 8.1).
4. **Any content** (8.5). Map tour and perf on any base or game. `smoke` stays
   as it is, CI's fixed check on the base and LibreQuake; the tour is how other
   content gets the same error checks, through the same `lib.js`.
5. **Bench A/B** (8.9). Small, and it removes a recurring hand procedure.
6. **Reference lookup** (8.10). Weak evidence, cheap.
7. **MCP server over the same tools** (8.11). Last: scripts and the CLI work for
   every session today.

The multi-client harness (one server, N headless clients, injected latency and
loss, prediction error) has no evidence in this window. It belongs at the start
of multiplayer.

## API shape

### A session

A scenario is a script. It runs with one command and gets one function:

```js
// $TMPDIR/door.js
export default async function ({ open }) {
  const s = await open({ backend: "browser", base: "id1", renderer: "webgpu" });
  await s.map("e1m1");
  const [door] = await s.dev("edicts", "find", { classname: "func_door" });
  await s.dev("edicts", "set", door.num, { scale: "0.5" });
  await s.dev("view", "set", { origin: [480, -352, 88], angles: [0, 90, 0] });
  await s.shot("door.png");
  return await s.log();
}
```

```bash
deno task dev-run "$TMPDIR/door.js"
```

`open` takes `backend` (`headless` or `browser`), `base`, `game`, for headless
extra engine arguments (the page has only its URL's command line), and for the
browser `renderer`, `size` and the checkout to serve. Each session is its own
child process with fresh storage, so one script can hold two (two builds, or two
contents).

| Method                      | Does                                                             |
| --------------------------- | ---------------------------------------------------------------- |
| `map(name)`, `cmd(text)`    | Load a map; run a console line                                   |
| `step(tics)`                | Lockstep tics (`Agent_Step`)                                     |
| `dev(module, fn, ...args)`  | Call `src/app/dev/<module>.ts` in the engine                     |
| `eval(fn, arg)`             | Run `fn(load, arg)` in the engine; `load(path)` imports a module |
| `mark()`, `log(since)`      | Console lines, page errors, WebGPU validation errors             |
| `shot(file)`, `stats(shot)` | Browser only: PNG of the view and overlay; mean luminance        |
| `close()`                   | End the child                                                    |

Arguments and results are JSON. `fn` is sent as source, so it takes no closures,
on either backend. Because it imports engine modules by path, it covers what no
fixed tool will (#462, #466, #485).

### Where the code lives

- `tools/dev/` (Deno): the runner, the session protocol (one JSON object per
  line on the child's pipes), the headless child, and the commands. Add it to
  the linted and type-checked paths.
- `tools/dev/browser_backend.js` (Node): the browser child, on
  `tools/browser/`'s `lib.js`. Deno owns the surface; Playwright stays on Node,
  as today.
- `src/app/dev/<module>.ts`: the engine-side functions, one file per tool, in
  the `app` layer. A new tool is a new file, with no registry to edit. Headless
  imports them; the browser imports them from the Vite dev server, which gives
  the same module instances as the running game (`p66b_shots` relied on this for
  `sv` and `host_timing`; 8.2 tests it).

### Tools

- **cvars** (`cvars.ts`): name, value, default, flags (`archive`, `server`,
  trust), registered or not. **Source**, who set it last (`cvar.ts`
  `cvar_t.source`, with the command buffer's per-byte tags in `cmd.ts`):
  - `code`: registration, or a call from the engine, the game, QuakeC, the menu
    or a dev tool;
  - `stored`: the saved setting registration read;
  - `url`: a URL parameter;
  - `stuffcmd`: a remote server;
  - `console`: a cvar command from no file (typed, a key bind, an alias there,
    the command line, `localcmd`);
  - else the file `exec` read the command from, lowercased: `default.cfg` (the
    web defaults with it), `config.cfg` (a saved config too), `autoexec.cfg` and
    so on.

  Only the cvar commands (`<cvar> <value>`, `set`, `seta`, `toggle`, `cycle`,
  `cycleback`, `inc`, `reset`, `resetall`, `resetcfg`) record a command's
  source; other commands that set a cvar, such as `name`, leave `code`.
- **commands**: commands and aliases with their trust flags.
- **files**: the search path and paks; for a name, every place that has it,
  which one wins, size and SHA-256. This would have shown #468's loose
  `progs.dat` and the shadowed `default.cfg` in #480.
- **edicts**: find by number, classname or field value; fields typed from the
  progs; set fields with `ED_ParseEpair`, then `SV_LinkEdict`. Also the client's
  entity of the same number, for lerp and render state.
- **view**: `noclip`, exact origin, angles and fov; freeze the clocks the
  renderer reads (`cl.time` and `realtime`; three's own clock only feeds nodes
  the engine doesn't use), seed the random numbers, and hide the view weapon,
  notify lines and FPS counter unless `hide` is false (the last two follow the
  wall clock).
- **compare** (`deno task dev-compare <script> --ref <commit>`): export the ref
  into a temporary folder, serve it beside the working tree, run the same
  capture script on both, on both renderers, and report per view the share of
  pixels over a threshold, the mean and maximum difference and a diff image.
  Time-frozen captures still differed by 0.2 to 1.3 levels in #497, so the
  threshold comes from capturing one build twice, not from an assumption. Each
  side loads its own tree's dev modules, so a ref older than a module can't use
  it: one from before 8.3 gets `cmd`, `map` and `shot`, with no freeze. No
  baseline images are committed.
- **tour** (`deno task dev-tour --base id1 --game ad [maps]`): load each map,
  run some frames, and report console errors and warnings, validation errors and
  load time. Headless by default, `--browser` for rendering. Registered content
  is local only; CI uses the base and LibreQuake.
- **bench A/B** (`deno task bench-ab <bench> --ref <commit>`): alternate the two
  trees, report medians, spread and whether checksums match.
- **ref** (`deno task ref <name>`): whether a function, cvar, command or builtin
  exists in id's Quake, QuakeSpasm, Ironwail and Icaro, a cvar's default and
  `file:line`. It reads pinned commits with `git grep` from the
  `quake-c-reference` skill's clones, never what they have checked out.
- **MCP** (`server/dev_mcp.ts`, 8.11): `open`, `map`, `cmd`, `step`, `log`,
  `shot` and the dev modules, not `eval`. Separate from `agent_mcp.ts`, so a
  playing agent never sees write tools. It needs a row in
  `tools/layer_graph.js`.

## Security rules

The write tools (edict writes, `view`, `eval`) are for the developer's own
machine.

1. No dev tool is a console command, cvar, QuakeC builtin or protocol message.
   So `stuffcmd`, CSQC `localcmd`, binds, configs and `icaro.cmd` can't reach
   one.
2. Nothing reachable from `main.js` or `server/game_server.js` imports
   `src/app/dev/`. It is not on `window.icaro` or WebMCP, and not in the client
   build or the desktop app. A test walks the import graph.
3. No URL parameter loads or enables a dev tool.
4. A write (checked in one place, `src/app/dev/guard.ts`) refuses unless this
   process runs the server (`sv.active`) and every client is the loopback one,
   so a browser-hosted room with guests refuses.
5. Transport is the child's pipes (and stdio for MCP). Nothing listens on the
   network except the Vite dev server on `127.0.0.1`; the browser backend
   refuses a non-loopback `ICARO_URL`.
6. The browser backend uses its own fresh Playwright profile, never the user's
   browser.
7. A script is code with the runner's permissions: it is run from a local path
   only. Screenshots of registered content go to gitignored folders and are
   never committed.

The existing page globals are not part of this. They are a convenience for
devtools and scripts already running in the page, and neither a URL parameter
nor a server can use them. See decision 6.

## Decisions, 2026-12-03

The maintainer decided:

1. Multiplayer moves to Phase 9. Its first step is the multi-client harness.
2. The MCP server comes last (8.11).
3. `../vision.md` is re-examined, in a PR of its own.
4. Steps 8.1 to 8.7 are approved. 8.8 to 8.11 are decided after a few steps have
   used them.
5. Work starts now, without waiting for Phase 7's last steps, with one session
   per step and steps that share no files run side by side.
6. The page globals stay in production builds: `perf` reads them there, and
   gating them protects nothing today.
7. Sessions learn the tools from a few lines in `AGENTS.md` (8.1) and an update
   to the `icaro-browser-check` skill (8.2). A `.mcp.json` comes with 8.11.
8. No baseline images are committed: compare against a commit.
9. The reference lookup reads pinned clones on demand. No name index is
   committed.
10. The unbuilt items of `../agent-interface.md` are folded into the plan.

### Where the unbuilt `../agent-interface.md` items go

The maintainer asked for these to be folded in. The homes below are a proposal.

| Item                          | Home    | Why there                                                          |
| ----------------------------- | ------- | ------------------------------------------------------------------ |
| `use` macro                   | 8.12    | Navigation: today an agent walks into buttons and doors by hand    |
| Labels for the options menu   | 8.12    | Scripted menu checks (#479, #503) read menu text                   |
| `llms.txt` and its link       | 8.12    | How an agent on the page learns the play surface                   |
| RL pixel buffers, render skip | 8.13    | Renderer readback, after 8.3 has settled how frames are captured   |
| Accessibility mirror          | 8.14    | Reads the same menu labels as 8.12; also for blind players         |
| MCP over HTTP                 | Phase 9 | It listens on the network, so it belongs with multiplayer security |

MCP over HTTP is for the play server (`agent_mcp.ts`) only. The dev server stays
on stdio (security rule 5).
