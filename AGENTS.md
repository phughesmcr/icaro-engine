# AGENTS.md

Icaro Engine is a web-native, general-purpose indie game engine based on modern
Quake engines; Quake, its mods and the rerelease are its first game and its test
suite (`docs/vision.md`). It began as a JS ES module port of id Software's
WinQuake/GLQuake (forked from mrdoob's `three-quake`) and is becoming a modern
source port. It targets V8 and Three.js 0.187 (npm; `WebGPURenderer` with a
WebGL2 fallback) and must run well on low-end devices as well as high-end ones.
Multiplayer uses WebTransport, WebSocket, or WebRTC (browser-hosted rooms) with
QuakeWorld-style client prediction.

## Layout

- `src/`: layered engine shared by browser and Deno server (`src/platform/`
  neutral ports, `src/platform/browser/` browser drivers, `src/core/` engine
  core (no `three`; the host files at its root, the client in `client/`, the
  server in `server/`), `src/render/` the three.js renderer behind the
  `Renderer` port (`src/core/render_port.ts`), `src/games/quake/` Quake game
  modules, `src/app/` composition helpers; names mirror C files plus web/modern
  additions, and Ironwail/QuakeSpasm ports cite their reference in file
  headers). Only `src/app/` imports `src/render/`; `core/`, `games/` and
  `server/` never do. See "Target, 2026-12" in `docs/architecture-plan.md`.
- `main.js`, `index.html`, `sw.js`, `manifest.webmanifest`, `static/`: browser
  entry, service worker, and assets. `main.js` is only the intro-page half
  (desktop bridge, URL parameters, `Intro_Gate`, service worker registration);
  the engine starts in `src/app/engine_start.js`, which `main.js` imports
  dynamically so the intro draws before the engine and three.js have loaded
  (`docs/perf-bundle-2026-12.md`). Vite bundles the client; `three` comes from
  npm (`package.json`, pinned in `package-lock.json`). `index.html` keeps a dev
  import map with SRI hashes for the libraries vendored in `static/vendor/`
  (nipplejs, zip.js, chiptune3), which `vite.config.ts` strips and aliases. Keep
  `deno.json` and `server/deno.json` import maps in step (both map `three` to
  `npm:three`).
- `desktop/`: the Electron desktop host (`docs/desktop-spike.md` explains why
  not Deno Desktop).
- `server/`: `lobby_server.js`, `game_server.js`, WebTransport/WebSocket
  drivers, `headless_host.js`, `agent_mcp.ts`, `game_data.js` (canonical
  test/server content config), `data_dir.js` (the data folder resolver), and
  `Dockerfile` (allowlist + `.dockerignore`: never widen to `.pak` or registered
  data). `game_server.js` and `lobby_server.js` do not import `three`; under
  Deno, `three` maps to `npm:three` for renderer tests and headless client runs.
- `cloudflare/{client,lobby,librequake}/`: Cloudflare Workers (each has its own
  README). Run `wrangler` only from inside the target Worker folder — from repo
  root it offers to publish the whole repo.
- `docs/`: design notes and snapshots (`docs/README.md` indexes them; verify
  claims against current code).
- `base/` and `tools/base/`: Icaro's own base content (`docs/base-content.md`):
  the committed sources, and the pak builder (`deno task base-build`).
  `src/core/pak.ts` exempts the built pak from `com_modified` by the marker file
  `icaro-base.txt` in it (`BASE_PAK_MARKER`, checked against
  `tools/base/build.js` by `tests/base_build_test.js`); the pak's hash is not
  pinned. `tools/base/engine_pak.js` builds Icaro's other pak, the engine pak
  (`icaro/engine.pak`, from `base/engine/`; today the main menu's Continue row,
  a text bitmap), which the client mounts below every game's paks
  (`COM_AddEnginePak`; `docs/intro-design-2026-12.md`). Its names are all under
  `icaro/`. The art is generated: `base/fonts/small.glyphs` holds Icaro's own
  8x8 glyphs as `#`/`.` text bitmaps (`tools/base/glyphs.js`), and
  `tools/base/gfx.js` builds `gfx.wad` (with the HUD lumps) and the loose
  `gfx/*.lmp` pics (conback, menus, screens, help pages) from them. The maps are
  JSON descriptions in `base/maps/` that `tools/base/room.js` builds into closed
  BSP29 rooms through `tools/base/synthetic_bsp.js` (the lump writer that
  `tests/{bsp2,bspx,lit,lit_water,external_textures}_test.js` also use). The
  game is Icaro's own QuakeC in `base/qc/` (a player who walks, jumps and
  changes map). Its compiled `progs.dat` is committed beside the sources, with
  their hash in `base/qc/progs.sha256`: building the pak, the dev server, the
  tests and CI need no QuakeC compiler, and whoever changes the QuakeC runs
  `deno task base-qc` and commits both files (`tests/base_qc_test.js` fails on a
  stale hash). `base/qc/README.md` records the compiler it was built with. The
  model is `tools/base/player_mdl.js` (`progs/player.mdl`, a winged pilot;
  `mdlview.js` reads it back for tests and `base-render`). Its generators use
  only `+ - * /`, comparisons and integer hashing (no `sin`, `pow`, `sqrt`; see
  `raster.js`), so they give the same bytes on every platform.
- `tools/`: offline helpers, `tools/dev/` (scripted engine sessions, below) and
  `tools/bench/` headless Deno benchmarks (only `tools/base/`, `tools/dev/`,
  `tools/fetch_data.js`, `tools/layer_graph.js` and `tools/worktree_setup.js`
  are linted/type-checked in CI). `tools/layer_graph.js` enforces the
  platform/core/render/game layer plan (`docs/architecture-plan.md`), deriving
  `src/` layers from directory paths (a new `server/` file needs a row in
  `LAYERS`). Benchmark checksums in `server_bench.js`, `build_bench.js`,
  `model_bench.js`, and `net_bench.js` must not change unless behaviour
  intentionally changes.

## Commands

- `deno task ci`: runs `deno fmt --check`, `deno task test`, `deno task lint`,
  `deno task check`. Run before calling work done.
- `deno task test`: full suite (~30 s, scoped permissions). Single file:
  `deno test --allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE tests/<file>_test.js`
  (add `--filter` to narrow; `dev_run_test.js` also needs `--allow-run=deno`).
- `deno task check` / `deno task lint` / `deno fmt`: type-check, lint (must pass
  with zero problems), and format (2 spaces, 80 cols, double quotes; includes
  Markdown). Use `_` prefix for unused C-parity params; line-level
  `// deno-lint-ignore` with a reason only for C-parity state.
- `deno task layers`: reports imports that break the layer plan. The ratchet
  test fails on a new violation or one gone from `tools/layer_baseline.txt`;
  `deno task layers --update` rewrites the baseline (rerun it after a rebase).
- `deno task fetch-data`: downloads pinned LibreQuake release (SHA-256 checked)
  into `<data folder>/librequake/` (see "Game data").
- `deno task base-build`: builds Icaro's own base pak from `base/` into
  `<data folder>/icaro/id1/pak0.pak`, and its engine pak into
  `<data folder>/icaro/engine.pak` (no network, no compiler; prints their
  sizes). The base pak packs the committed `base/qc/progs.dat`.
- `deno task base-qc`: recompiles `base/qc/` into the committed `progs.dat` and
  `progs.sha256`, with `$FTEQCC`, else `<data folder>/fteqcc`, and fails with a
  message when there is neither. Run it after any QuakeC change. It is the only
  task that needs a compiler.
- `deno task base-render <folder>`: renders the base's `conchars`, `conback`,
  menu, HUD and help pictures and its maps' textures (`maptex.png`) to PNG
  sheets in `<folder>` through its palette, with a top-down sketch of each map
  (`map-<name>.png`) and the player model's skin and views (`player-skin.png`,
  `player-views.png`), to look at, and its sounds to `.wav` files
  (`misc_menu1.wav`, ...) to play with `afplay`. Never commit them.
- `deno task serve`: Vite dev server on `http://127.0.0.1:8137/` (supports HTTP
  Range; run `npm ci` once first). `deno task dev` is the same on Vite's own
  port, `5173`. `.claude/launch.json` defines `static` (Vite on `8137`, or a
  free port if it is taken), `client-worker` (`8788`), and `lobby` (`4433`,
  needs gitignored `server/{cert,key}.pem`).
- `deno task worktree-setup`: run once in a new worktree. Links the main
  checkout's gitignored certificates (`server/*.pem`) and gives the worktree its
  own `node_modules`. Game data needs no setup: every worktree reads the shared
  data folder. Does nothing in the main checkout.
- `deno task client-build`: builds gitignored `cloudflare/client/dist/`, with
  Icaro's base pak built from `base/` at `static/icaro/id1/pak0.pak` and its
  engine pak at `static/icaro/engine.pak`.
- `deno task agent-mcp`: stdio MCP server over `server/headless_host.js`.
- `deno task dev-run <script>`: to inspect or drive the engine, write a few
  lines of script instead of a driver (`tools/dev/README.md`). The default
  export gets `open`; a session (`map`, `cmd`, `step`, `eval`, `dev`, `log`) is
  a headless engine in its own process. Engine-side functions are files in
  `src/app/dev/`, which nothing the game or servers run may import; their writes
  go through `src/app/dev/guard.ts`.
- `deno task image-check`: Docker image allowlist/smoke check (CI,
  `runtime.yml`). Keep Deno version pinned identically in `.tool-versions` and
  `server/Dockerfile` (`tests/deno_version_pin_test.js`).
- Tests cover logic only; rendering, audio, and touch need a browser check (the
  `icaro-browser-check` skill). Say explicitly if you didn't run one.

## Compatibility and fidelity

- Follow the reference for the layer you touch:
  - **Vanilla Quake**: [id-Software/Quake](https://github.com/id-Software/Quake)
    (`WinQuake/`, `QW/`).
  - **Community standard** (protocols 666/999, BSP2, `.lit`, fog, skyboxes,
    alpha, raised limits, QC extensions):
    [QuakeSpasm](https://github.com/sezero/quakespasm) and
    [Ironwail](https://github.com/andrei-drexler/ironwail) (fallback:
    Quakespasm-Spiked, FTEQW, DarkPlaces).
  - **2021 rerelease (KEX)**: Ironwail.
  - **Icaro features** (web platform, netplay, input, agent API): no reference;
    don't alter how Quake content plays.
- Preserve player-visible and content-visible behaviour, cvar/console names, and
  QuakeC builtins/fields. Note deliberate deviations in a comment and PR body.
  Code that still mirrors C keeps its reference names and cites the file in its
  header; before deleting odd/dead code, verify it isn't C-parity.
- Server runs NetQuake physics (`sv_phys.ts`, `sv_user.ts`); client predicts
  with QW `pmove` (`pmove.ts`, `cl_pred.ts`). Fix prediction mismatches on the
  client side.
- Compatibility targets: protocols 15, 666, 999 (for demos). `PROTOCOL_ICARO`
  (`protocol.ts`) is Icaro-to-Icaro only; update client and server together.
- URL parameters and remote `stuffcmd` are untrusted: URL params use an explicit
  safe allowlist; remote `stuffcmd` is filtered and never saved.

## Code style & engine gotchas

- Comments: `/** */` for declarations; `//` for notes/deviations. No `====`
  banners or blank `//` padding lines.
- **Golden Rule #2**: explicit null checks (`x !== null`), not falsy checks.
- **Golden Rule #4**: no allocations in per-frame/per-call hot paths;
  pre-allocate module-level scratch buffers.
- Prefer established GPL-2.0-compatible libraries (pinned in `deno.lock` or
  versioned CDN URL or `static/vendor/` copy with SRI, listed in
  `THIRD_PARTY.md`). Relative imports with `.js`/`.ts`. Tests use `Deno.test`,
  throw `Error` directly, and restore cvars in `finally`.
- **Module-export globals**: write via owning `set_*` setters; check for
  duplicated copies across files (e.g. `host_frametime` in `host.ts` and
  `sv_phys.ts`) and duplicated state (`glquake.ts` vs `gl_rmain.ts`).
- **Import cycles**: top-level `new Class()` across cycles throws TDZ errors;
  use hoisted functions or lazy init.
- **No DOM at import time**: `src/` modules reached by `server/` or `tests/`
  must not touch `window`/`document` at import time.
- **Mission-pack flags** (`rogue`, `hipnotic`, `standard_quake`) are
  `com_args_state` fields (`com_args_state.ts`), written only by `COM_InitArgv`
  (`com_args.ts`).
- **State objects**: when module globals (`export let` + `set_*`) move into an
  owned state object, keep the C reference names as its fields (`cl.time`,
  `sv.paused`), so the code still reads against the reference.

## Game data

- Local game data lives outside the repo, in the data folder: `$ICARO_DATA`,
  else `~/.quake/` (`%USERPROFILE%\.quake` on Windows; under WSL set
  `ICARO_DATA=/mnt/c/Users/<you>/.quake` to share Windows' copy). It is laid out
  as a Quake install: `librequake/id1/`, `id1/` (id's paks, any case),
  `hipnotic/`, `rogue/`, `quoth/`, `ad/`, `rerelease/{id1,mg1,...}/`, and
  `icaro/id1/pak0.pak`, Icaro's own base pak (`deno task base-build`;
  `GD_BASE_PAK` in `server/game_data.js`). `server/data_dir.js` resolves it (the
  one module servers, tools, tests and benches import, via `GD_DATA_DIR` in
  `server/game_data.js`; no `three`); there is no fallback to `static/`. It
  needs `--allow-env=ICARO_DATA,HOME,
  USERPROFILE` and read access to the
  folder (the tasks in `deno.json` have both; `deno task` can't expand
  `${VAR:-default}`, so they use unscoped `--allow-read`). Rooms get
  `ICARO_DATA` from `room_process_manager.ts`; CI sets it to
  `$RUNNER_TEMP/icaro-data` and the Docker image to `/app/data`.
- Browser URLs stay `/static/<game>/...` (`pak.ts`, `sw.js` and the Workers
  don't change). `vite.config.ts` (`icaroGameDataPlugin`, dev and preview
  servers only) answers them from the data folder with Range support:
  `pak<N>.pak` and loose files from `id1/`, `<game>/...` from `<game>/`. Repo
  assets in `static/` (icons, splash, vendor) are served as before. The two
  exceptions are `/static/icaro/id1/pak0.pak` and `/static/icaro/engine.pak`,
  which the dev server builds from `base/` in memory (rebuilt when `base/`
  changes, with the committed `progs.dat`); the preview server serves the data
  folder's copies, or `dist/`'s.
- LibreQuake is the default content (fetched via `deno task fetch-data` for
  tests/servers; in the browser, downloaded when its button on the launcher,
  `src/platform/browser/intro.ts`, is pressed). A first visit's plain Play
  starts Icaro's base.
- Icaro's own base pak is built from the sources in `base/` (its name `icaro` is
  `BASE_PAK_PATH` in `tools/base/build.js`; `icaro` is reserved as a game
  directory). `COM_LoadPackDirectory` recognises it by its marker file
  `icaro-base.txt` (`BASE_PAK_MARKER`), not by its name or a hash, and does not
  set `com_modified` for it: a deliberate deviation from id's `common.c`, which
  has no pop.lmp to ship. Any pak without the marker is still checked as id
  does. `base/gfx/palette.lmp` is a binary file copied from LibreQuake (BSD
  3-clause, `THIRD_PARTY.md`).
- Never commit a `.pak`; never deploy one, except Icaro's base pak and engine
  pak built by `deno task base-build` from `base/` (`client-build` runs the same
  code and `cloudflare/client/build.js` allows exactly those two paths:
  `static/icaro/id1/pak0.pak` and `static/icaro/engine.pak`). Never commit or
  publicly deploy id/commercial data (`pak0.pak`, `pak1.pak`, `hipnotic`,
  `rogue`, `rerelease`, `id1`, `mg1`, `mg3`, `dopa`, `ctf`) or `static/music/`.
  CI fails if any `.pak` is tracked. `.gitignore` keeps the `static/<game>`
  entries so a stray copy can't be committed.
- Client flags: `?base=librequake|id1|rerelease|icaro`, `?game=<dir>` (`rogue`,
  `hipnotic`, `quoth` or any name `COM_GameDirIsValid` accepts). `?base=icaro`
  works from a dev or preview server and from the built client, which `sw.js`
  lets replay offline; the desktop app takes `-base icaro`. Tests mount the base
  with `TD_MountBase` (`tests/test_data.js`). Server flags: `-hipnotic`,
  `-rogue`, `-quoth`, `-game <dir>`.

## Git workflow

- Branch from up-to-date `dev` (`git fetch origin`). Never branch from or target
  `main`. Branch names: `agent/<topic>`, `fix/<topic>`, `refactor/<topic>`,
  `feat/<topic>`.
- Short imperative commit subjects (no prefix, no trailing period). Commits are
  signed; never disable signing.
- Never rebase a pushed branch: force pushes are blocked. To catch up with
  `dev`, merge `origin/dev` into the branch and push normally.
- One PR per concern (`--base dev`), then stop. Merge only the PRs the user
  names in chat (or all open ones, if they say so), with the `land` skill:
  `gh pr merge <n> --merge` once CI has passed, adding `--auto` while it still
  runs (GitHub merges when `dev`'s required checks pass). Always merge commits;
  never squash or rebase, and never enable auto-merge on a PR the user didn't
  name.
- Docs ship with the change: a PR fixes every statement it makes wrong (how a
  command, cvar, file or feature works, in AGENTS.md, READMEs and `docs/`).
  Status sections (what has been done, **Done (#n)** notes) aren't edited in the
  PR: it adds a note at `docs/changes/<branch>.md` instead, and `land` folds the
  notes in after merging (`docs/changes/README.md`). If an older PR's status
  edits conflict with `dev`, merge `origin/dev` in and keep both sides' notes.
- Before opening a PR:
  - `git fetch origin dev`; if `origin/dev` isn't an ancestor of `HEAD`, merge
    it in.
  - `git diff --stat origin/dev...HEAD` and `git status`: no paks, `*.pem`,
    `.claude/` scratch, or files another session owns.
  - `NO_COLOR=1 deno task ci` passes; note the test count.
- Open it with `gh pr create --base dev --body-file <unique file in $TMPDIR>`.
  The body covers **Why** (the problem, and the reference file and function
  restored: id's C, QuakeSpasm or Ironwail), **Changes** (each finding fixed or
  not, with the reason), **Verification** (test count, lint/check, browser or
  manual checks), **Not verified** (browser rendering, real phone/headset, live
  QUIC, registered data, whichever apply) and **Left out** (files you don't own,
  follow-ups). Report the URL and stop.
- File renames (`.js` to `.ts`) and directory moves rewrite every importer, so
  they go in their own mechanical PR, opened only while no other agent's PR
  touches `src/`.
- Do not add unsolicited guardrails, hooks, CI checks, or agent tooling. The
  approved exceptions are a browser smoke job in CI (2026-12-01) and `dev`'s
  required checks, for auto-merge (2026-12-02).
