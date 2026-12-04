# AGENTS.md

Icaro Engine is a web-native, general-purpose indie game engine based on modern
Quake engines; Quake, its mods and the rerelease are its first game and its test
suite (`docs/vision.md`). It began as a JS ES module port of id Software's
WinQuake/GLQuake (forked from mrdoob's `three-quake`) and is becoming a modern
source port. It targets V8 and Three.js 0.187 (npm; `WebGPURenderer` with a
WebGL2 fallback) and must run well on low-end devices as well as high-end ones.
Multiplayer uses WebTransport, WebSocket, or WebRTC (browser-hosted rooms) with
QuakeWorld-style client prediction.

## Commands

- `deno task ci`: fmt check, test, lint, check. Must pass before work is done.
- `deno task test`: full suite, files in parallel (~20 s on 12 cores). One file:
  `deno test --preload=tests/preload.js --allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE tests/<name>_test.js`
  (`--filter` narrows; `dev_run_test.js`, `dev_edicts_test.js`,
  `dev_view_test.js`, `dev_tour_test.js` and `dev_mcp_test.js` also need
  `--allow-run=deno`). The preload gives each file an empty in-memory
  `localStorage`; Deno's own persists to disk and is shared by all test files.
- `deno fmt` (80 cols, double quotes, Markdown too), `deno task lint` (zero
  problems), `deno task check`. Prefix unused C-parity params with `_`;
  line-level `// deno-lint-ignore` with a reason only for C-parity state.
- `deno task layers`: imports that break the layer plan, against
  `tools/layer_baseline.txt`; `--update` rewrites it (rerun after merging
  `dev`).
- `deno task fetch-data`: pinned LibreQuake into the data folder.
- `deno task base-build`: Icaro's base and engine paks into `<data>/icaro/`.
- `deno task base-qc`: recompiles `base/qc/` (`$FTEQCC` or `<data>/fteqcc`).
  After any QuakeC change, commit `progs.dat` and `progs.sha256` together.
- `deno task base-render <folder>`: PNG and WAV previews of the base. Never
  commit them.
- `deno task serve`: Vite on `http://127.0.0.1:8137/` (`npm ci` first);
  `deno task dev` is the same on `5173`. `.claude/launch.json` has `static`,
  `client-worker` (`8788`) and `lobby` (`4433`, needs `server/{cert,key}.pem`).
- `deno task worktree-setup`: once in each new worktree.
- `deno task client-build`: `cloudflare/client/dist/`. Run `wrangler` only from
  inside a Worker's folder.
- `deno task dev-tour [maps]`: loads each map (or every one) of `--base` and
  `--game`, headless or `--browser`, and fails on errors
  (`tools/dev/README.md`).
- `deno task dev-compare --ref <commit> <script>`: a capture script's shots on a
  commit and the working tree, both renderers (`tools/dev/README.md`).
- `deno task ref <name>`: where a function, cvar, command or builtin is defined
  in the pinned reference engines and in Icaro (`tools/dev/README.md`).
- `deno task perf [--base <name>] [--game <dir>]`: browser frame times, on
  LibreQuake by default (`tools/browser/README.md`).
- `deno task bench-ab <bench> --ref <commit>`: a `tools/bench/` benchmark run
  alternately on a commit and the working tree; fails on a checksum mismatch
  (`tools/dev/README.md`).
- `deno task agent-mcp`: stdio MCP server over `server/headless_host.ts`.
- `deno task dev-run <script>`: to inspect or drive the engine, write a few
  lines of script instead of a driver (`tools/dev/README.md`). The default
  export gets `open`; a session (`map`, `cmd`, `step`, `eval`, `dev`, `log`) is
  an engine in its own process, headless or (`--backend browser`, with `shot`
  and `stats`) in a Playwright browser. Engine-side functions are files in
  `src/app/dev/`, which nothing the game or servers run may import; their writes
  go through `src/app/dev/guard.ts`.
- `deno task dev-mcp`: stdio MCP server over `dev-run`'s sessions, without
  `eval` (`.mcp.json`; `tools/dev/README.md`).
- `deno task image-check`: Docker image check. Pin the same Deno version in
  `.tool-versions` and `server/Dockerfile`.
- Benchmark checksums in `tools/bench/` change only when behaviour does.
- Tests cover logic only; rendering, audio and touch need the
  `icaro-browser-check` skill. Say if you didn't run one.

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

- **Layers**: only `src/app/` imports `src/render/`; `src/core/` has no `three`,
  and `server/game_server.ts` and `server/lobby_server.ts` never load it
  (`deno task layers`; a new `server/` file needs a row in `LAYERS`,
  `tools/layer_graph.js`).
- Keep the `deno.json` and `server/deno.json` import maps in step.
- Base content generators (`tools/base/`) use only `+ - * /`, comparisons and
  integer hashing (no `sin`, `pow`, `sqrt`), so they give the same bytes on
  every platform.
- Comments: `/** */` for declarations; `//` for notes/deviations. No `====`
  banners or blank `//` padding lines.
- **Golden Rule #2**: explicit null checks (`x !== null`), not falsy checks.
- **Golden Rule #4**: no allocations in per-frame/per-call hot paths;
  pre-allocate module-level scratch buffers.
- Prefer established GPL-2.0-compatible libraries (pinned in `deno.lock` or
  versioned CDN URL or `static/vendor/` copy with SRI, listed in
  `THIRD_PARTY.md`). Relative imports with `.js`/`.ts`.
- **Tests**: `Deno.test` with the asserts in `tests/assert.js` (plain `Error`s,
  no framework); restore cvars in `finally`. A test goes in the test file of the
  module it covers (`tests/<module>_test.js`), not a new file per fix or PR.
  Start a file only for a module that has none, or when the test needs module
  state set up unlike the rest of that file (each file gets fresh modules). Name
  tests by behaviour, without review IDs.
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

- The data folder is `$ICARO_DATA`, else `~/.quake` (`server/data_dir.ts`; under
  WSL, point it at Windows' copy). It is laid out as a Quake install (`id1/`,
  `librequake/id1/`, `rogue/`, `rerelease/...`), with Icaro's paks in `icaro/`.
  Code takes paths from `server/game_data.ts` (`GD_*`) and needs
  `--allow-env=ICARO_DATA,HOME,USERPROFILE`.
- Loose files are searched after every pak, except `progs.dat` and
  `csprogs.dat`: a game directory's paks, then its loose file, then the
  directory below, as in C (`src/core/pak.ts`).
- Browser URLs are `/static/<game>/...`. The Vite servers answer them from the
  data folder (`icaroGameDataPlugin`); the dev server builds
  `/static/icaro/id1/pak0.pak` and `/static/icaro/engine.pak` from `base/` in
  memory.
- The launcher's backdrops, the PNG icons and the iOS launch images are drawn by
  `tools/base/launcher_art.js` and never committed: the dev server builds them
  in memory (restart it after changing their sources) and `client-build` writes
  them into `dist/`.
- Tests and servers use LibreQuake (`deno task fetch-data`); a first browser
  visit plays Icaro's base. Tests mount the base with `TD_MountBase`.
- Icaro's base pak is exempt from `com_modified` by its marker file
  (`BASE_PAK_MARKER`, `src/core/pak.ts`), a deliberate deviation from id's
  `common.c`. `icaro` is a reserved game directory.
- Never commit a `.pak` (CI fails); deploy only Icaro's two built paks. Never
  commit or publicly deploy id or commercial data (`id1`, `hipnotic`, `rogue`,
  `rerelease`, `mg1`, `dopa`, `ctf`) or `static/music/`, and never widen the
  `server/Dockerfile` allowlist to them.
- Flags: client `?base=librequake|id1|rerelease|icaro`, `?game=<dir>`; desktop
  `-base`; server `-hipnotic`, `-rogue`, `-quoth`, `-game <dir>`.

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
