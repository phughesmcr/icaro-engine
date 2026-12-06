# AGENTS.md

Icaro Engine is a web-native, general-purpose indie game engine based on modern Quake engines; Quake, its mods and the rerelease are its first game and its test suite (`docs/vision.md`). It began as a JS ES module port of id Software's WinQuake/GLQuake (forked from mrdoob's `three-quake`) and is becoming a modern source port. It targets V8 and Three.js 0.187 (npm; `WebGPURenderer` with a WebGL2 fallback) and must run well on low-end devices as well as high-end ones. Multiplayer uses WebTransport, WebSocket, or WebRTC (browser-hosted rooms) with QuakeWorld-style client prediction.

These rules are for work on the engine. Helping someone make their own game in a fork? Read `GAMEDEV.md` first: it says which of them still apply.

## Compatibility and fidelity

- Follow the reference for the layer you touch:
  - **Vanilla Quake**: [id-Software/Quake](https://github.com/id-Software/Quake) (`WinQuake/`, `QW/`).
  - **Community standard** (protocols 666/999, BSP2, `.lit`, fog, skyboxes, alpha, raised limits, QC extensions): [QuakeSpasm](https://github.com/sezero/quakespasm) and [Ironwail](https://github.com/andrei-drexler/ironwail) (fallback: Quakespasm-Spiked, FTEQW, DarkPlaces).
  - **2021 rerelease (KEX)**: Ironwail.
  - **Icaro features** (web platform, netplay, input, agent API): no reference; don't alter how Quake content plays.
- Preserve player-visible and content-visible behaviour, cvar/console names, and QuakeC builtins/fields. Note deliberate deviations in a comment and PR body. Code that still mirrors C keeps its reference names; where it comes from is the file's Origin line. Before deleting odd/dead code, verify it isn't C-parity.
- Server runs NetQuake physics (`sv_phys.ts`, `sv_user.ts`); client predicts with QW `pmove` (`pmove.ts`, `cl_pred.ts`). Fix prediction mismatches on the client side.
- Compatibility targets: protocols 15, 666, 999 (for demos). `PROTOCOL_ICARO` (`protocol.ts`) is Icaro-to-Icaro only; update client and server together.
- URL parameters and remote `stuffcmd` are untrusted: URL params use an explicit safe allowlist; remote `stuffcmd` is filtered and never saved.

## Code style & engine gotchas

- **Layers**: only `src/app/` imports `src/render/`; `src/core/` has no `three`, and `server/game_server.ts` and `lobby/lobby_server.ts` never load it (`deno task layers`; a new `server/`, `lobby/` or `gamedata/` file needs a row in `LAYERS`, `tools/layer_graph.js`). `--update` rewrites `tools/layer_baseline.txt` (rerun it after merging `dev`). It also fails on a new Quake name (a content file, a mission pack, an item bit) in the code of `src/core/` or `src/render/`: the game module supplies those (`src/games/quake/`), and `ENGINE_NAMES` lists the ones every game needs, each with its reason. `--origins` lists `src/` files by their Origin line and does not change the check.
- Keep the `deno.json` and `server/deno.json` import maps in step. `server/` is a workspace member, so its `compilerOptions` apply to server files (`lib` is `deno.window`) and both configs share the root `deno.lock`.
- Base content generators (`base/gen/`, and the writers they use in `tools/formats/`) use only `+ - * /`, comparisons and integer hashing (no `sin`, `pow`, `sqrt`), so they give the same bytes on every platform.
- Comments: `/** */` for declarations; `//` for notes/deviations. No `====` banners or blank `//` padding lines. Every `src/` file has one header line, `// Origin: Icaro` or `// Origin:` and the sources it ports, separated by `; `. Write a source as its engine and its path in that engine's repository: `WinQuake/sv_phys.c` (GLQuake too), `QW/client/pmove.c`, `QuakeSpasm Quake/image.c`, `Ironwail Quake/gl_fog.c`, `Quakespasm-Spiked Quake/cvar.c`; Icaro's own code with ported parts starts with `Icaro;`. List a source only if code in the file is ported from it, not one mentioned for comparison. That line is the header citation. Inline deviation notes stay in the body. `deno task layers --origins` prints totals (Icaro only, and per engine), unrecognised sources, then files and lines by origin and folder, and any file without the line. It is a report, not a check.
- `deno fmt` is 80 columns and double quotes; Markdown is excluded. Prefix unused C-parity params with `_`. A line-level `// deno-lint-ignore` needs a reason, and only for C-parity state.
- **Golden Rule #2**: explicit null checks (`x !== null`), not falsy checks.
- **Golden Rule #4**: no allocations in per-frame/per-call hot paths; pre-allocate module-level scratch buffers.
- Prefer established GPL-2.0-compatible libraries (pinned in `deno.lock` or versioned CDN URL or `web/static/vendor/` copy with SRI, listed in `THIRD_PARTY.md`). Relative imports with `.js`/`.ts`. npm installs wait 7 days (`minimumDependencyAge`) and refuse a version published with weaker trust than an older one (`.npmrc`). CI and the room image pass `--frozen-lockfile`.
- **Tests**: `Deno.test` with the asserts in `tests/support/assert.js` (plain `Error`s, no framework); shared helpers and fakes go in `tests/support/`, data in a `fixtures/` folder beside its test; restore cvars in `finally`. A test goes in the test file of the module it covers (`tests/<module>_test.js` for `src/`, or the `tests/` folder of `base/`, `cloudflare/librequake/`, `desktop/`, `gamedata/`, `lobby/`, `server/`, `tools/` or `web/` for a module there), not a new file per fix or PR. Start a file only for a module that has none, or when the test needs module state set up unlike the rest of that file (each file gets fresh modules). Name tests by behaviour, without review IDs. One file: `deno test --no-check --preload=tests/support/preload.js --allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE tests/<name>_test.js` (`--filter` narrows; `dev_edicts_test.js` and `dev_view_test.js`, and `dev_run_test.js`, `dev_tour_test.js`, `dev_mcp_test.js` and `pak_folder_test.js` in `tools/tests/`, also need `--allow-run=deno`). `deno task test` skips type-checking and prints a dot per test; `deno task check` does the type-checking. `deno task test-changed` runs the tests affected since `origin/dev`, also a dot per test. Network tests (real sockets) are the exception to one file per module: they live in `tests/net/`, which `test`, `test-changed` and so `ci` skip, and run with `deno task test-net`, which grants only `--allow-net=127.0.0.1`; nothing they start may listen on another address. The preload gives each file an empty in-memory `localStorage`; Deno's own persists to disk and is shared by all test files. Tests cover logic only; rendering, audio and touch need the `icaro-browser-check` skill. Say if you didn't run one.
- **Module-export globals**: write via owning `set_*` setters; check for duplicated copies across files (e.g. `view.ts` has its own `CONTENTS_*`). Import a constant from the file that stands for its C header (`bspfile.ts`, `mod_types.ts`, `protocol_defs.ts`, `server.ts`, `world.ts`; `server.h`'s `SOLID_*` are in `engine_defs.ts`, because the client needs them too) rather than defining it again.
- **Import cycles**: top-level `new Class()` across cycles throws TDZ errors; use hoisted functions or lazy init.
- Engine-side dev functions are files in `src/app/dev/`. Nothing the game or the servers run may import them; their writes go through `src/app/dev/guard.ts`.
- `deno task netplay <script>` runs one room on `127.0.0.1` and headless clients with injected latency and loss, and prints what each measured (`tools/netplay/README.md`). Nothing the game or the servers run may import `tools/netplay/`.
- Benchmark checksums in `tools/bench/` change only when behaviour does.
- **No DOM at import time**: `src/` modules reached by `server/` or `tests/` must not touch `window`/`document` at import time.
- **Mission-pack flags** (`rogue`, `hipnotic`, `standard_quake`) are `com_args_state` fields (`com_args_state.ts`), written only by `COM_InitArgv` (`com_args.ts`).
- **State objects**: when module globals (`export let` + `set_*`) move into an owned state object, keep the C reference names as its fields (`cl.time`, `sv.paused`), so the code still reads against the reference.

## Game data

- The data folder is `$ICARO_DATA`, else `~/.quake` (`gamedata/data_dir.ts`; under WSL, point it at Windows' copy). It is laid out as a Quake install (`id1/`, `librequake/id1/`, `rogue/`, `rerelease/...`), with Icaro's paks in `icaro/`. Code takes paths from `gamedata/game_data.ts` (`GD_*`) and needs `--allow-env=ICARO_DATA,HOME,USERPROFILE`.
- Loose files are searched after every pak, except `progs.dat` and `csprogs.dat`: a game directory's paks, then its loose file, then the directory below, as in C (`src/core/pak.ts`).
- Browser URLs are `/static/<game>/...`. The Vite servers answer them from the data folder (`icaroGameDataPlugin`); the dev server builds `/static/icaro/id1/pak0.pak` and `/static/icaro/engine.pak` from `base/` in memory. `.claude/launch.json` has `static`, `client-worker` (`8788`) and `lobby` (`4433`, needs `server/{cert,key}.pem`).
- The launcher's backdrops, the PNG icons and the iOS launch images are drawn by `base/gen/launcher_art.js` and never committed: the dev server builds them in memory (restart it after changing their sources) and `client-build` writes them into `dist/`.
- Tests and servers use LibreQuake (`deno task fetch-data`); a first browser visit plays Icaro's base. Tests mount the base with `TD_MountBase`.
- Icaro's base pak is exempt from `com_modified` by its marker file (`BASE_PAK_MARKER`, `src/core/pak.ts`), a deliberate deviation from id's `common.c`. `icaro` is a reserved game directory.
- Never commit a `.pak` (CI fails); deploy only Icaro's two built paks and, in a fork, its own game directory's (`deno task client-build-game`). Never commit or publicly deploy id or commercial data (`id1`, `hipnotic`, `rogue`, `rerelease`, `mg1`, `dopa`, `ctf`) or `web/static/music/`, and never widen the `server/Dockerfile` allowlist to them. Pin the same Deno version in `.tool-versions` and `server/Dockerfile`.
- Never commit `base-render` previews. After a QuakeC change, commit `progs.dat` and `progs.sha256` together.
- Flags: client `?base=librequake|id1|rerelease|icaro`, `?game=<dir>`; desktop `-base`; server `-hipnotic`, `-rogue`, `-quoth`, `-game <dir>`.

## Git workflow

- Branch from up-to-date `dev` (`git fetch origin`). Never branch from or target `main`. Branch names: `agent/<topic>`, `fix/<topic>`, `refactor/<topic>`, `feat/<topic>`.
- Short imperative commit subjects (no prefix, no trailing period). Commits are signed; never disable signing.
- Never rebase a pushed branch: force pushes are blocked. To catch up with `dev`, merge `origin/dev` into the branch and push normally.
- One PR per concern (`--base dev`), then stop. Merge only the PRs the user names in chat (or all open ones, if they say so), with the `land` skill: `gh pr merge <n> --merge` once CI has passed, adding `--auto` while it still runs (GitHub merges when `dev`'s required checks pass). Always merge commits; never squash or rebase, and never enable auto-merge on a PR the user didn't name.
- Docs ship with the change: a PR fixes every statement it makes wrong (how a command, cvar, file or feature works, in AGENTS.md, READMEs and `docs/`). Status sections (what has been done, **Done (#n)** notes) aren't edited in the PR: it adds a note at `docs/changes/<branch>.md` instead, and `land` folds the notes in after merging (`docs/changes/README.md`). If an older PR's status edits conflict with `dev`, merge `origin/dev` in and keep both sides' notes.
- Before opening a PR:
  - `git fetch origin dev`; if `origin/dev` isn't an ancestor of `HEAD`, merge it in.
  - `git diff --stat origin/dev...HEAD` and `git status`: no paks, `*.pem`, `.claude/` scratch, or files another session owns.
  - `NO_COLOR=1 deno task ci` passes; note the test count.
- Open it with `gh pr create --base dev --body-file <unique file in $TMPDIR>`. The body covers **Why** (the problem, and the reference file and function restored: id's C, QuakeSpasm or Ironwail), **Changes** (each finding fixed or not, with the reason), **Verification** (test count, lint/check, browser or manual checks), **Not verified** (browser rendering, real phone/headset, live QUIC, registered data, whichever apply) and **Left out** (files you don't own, follow-ups). Report the URL and stop.
- File renames (`.js` to `.ts`) and directory moves rewrite every importer, so they go in their own mechanical PR, opened only while no other agent's PR touches `src/`.
- Do not add unsolicited guardrails, hooks, CI checks, or agent tooling. The approved exceptions are a browser smoke job in CI (2026-12-01) and `dev`'s required checks, for auto-merge (2026-12-02).
