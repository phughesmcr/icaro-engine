# AGENTS.md

Icaro Engine is a fully featured, web-native, modern Quake engine and a base for custom games, with modern multiplayer and mobile play ([structure review](docs/design/structure-review-2026-12.md)). Quake, its mods and its maps are the first game and the test bed: mods and maps must still load and play. It runs on Deno and must run well on low-end and high-end devices alike.

These rules are for work on the engine. Helping someone make their own game in a fork? Read `GAMEDEV.md` first.

## Migration in progress

The engine is being restructured as decided in the [structure review](docs/design/structure-review-2026-12.md) and staged in the [migration plan](docs/design/structure-migration-plan.md). Every migration PR names its gate:

- **Mechanical** (moves, renames, splits, toolchain, wiring): test outcomes and `tools/bench` checksums don't change, and no tested behaviour loses its only test.
- **Behaviour** (one `pmove`, the Icaro protocol, the entity store, the game API, separate realms): the content sweep (`docs/wiki/games.md`), the netplay baseline (`deno task netplay` against `docs/netplay-baseline-2026-12.md`), the browser smoke test, and the tests the PR names.

The layout freeze has landed. The tree is `apps/` (`web`, `room-server`, `lobby`, `edge`, `headless`), `src/` with one folder per job (`sim`, `vm`, `game-api`, `server`, `client`, `host`, `fx`, `fs`, `console`, `ui`, `audio`, `net`, `render`, `platform`, `games`, `util`, `wire`), `vendor/`, `content/base/`, `tools/` and `tests/`. `tools/layer_graph.js` assigns each file its layer (by folder; `LAYERS` rows for the exceptions).

## Rules

- **Fidelity**: ported code may deviate from its reference; note a deliberate deviation in a comment and the PR body. Keep what content and players see: cvar and console command names, QuakeC builtins and fields, saved keys, and file-format constants (`LUMP_*`).
- **Names**: code is named by its job, in TypeScript (`camelCase`, `PascalCase`); names that players or content see keep the reference's spelling. Cite the source a port traces to with `@see` in its JSDoc, engine path then C name: `@see WinQuake/sv_phys.c SV_Physics_Toss`. Find a port with `rg "@see .*\bSV_Physics_Toss\b" src`.
- **Origin**: every `src/` file has a header line within its first 15 lines, `// Origin: Icaro` or `// Origin:` followed by the sources it ports, separated by `; `, each as engine and repository path (`WinQuake/sv_phys.c`); `deno task layers --origins` reports them.
- **Layers**: `deno task layers` enforces the import direction, and its errors name the fix; the rows live in `tools/layer_graph.js`.
- **Golden Rule #2**: explicit null checks (`x !== null`), not falsy checks. **#4**: no allocations in per-frame or per-call hot paths; pre-allocate module-level scratch buffers.
- **Deno only**: npm packages come in through `npm:`. Prefer standard Web APIs, then established libraries (`jsr:@std/*` first), over our own code. One import map, in the root `deno.json`; `apps/room-server/deno.json` only sets compiler options and inherits that map.
- **Tests**: `Deno.test` with `@std/assert` and `@std/testing`. Test behaviour, not how the code is built. A fix extends an existing test where one covers the area; add a new one only where none does. Merging or deleting duplicate tests is welcome in any PR that touches them. A test goes in the test file of the module it covers, not in a new file per fix; a new file, for a module that has none, is `tests/<folder>/<module>_test.ts` for `src/<folder>/<module>.ts`. One file: `deno test --no-check --preload=tests/support/preload.ts --allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE tests/<folder>/<name>_test.ts`. Exceptions and support rules: [tests/README.md](tests/README.md). Tests cover logic only; rendering, audio and touch need `icaro-browser-check`. Say if you didn't run one.
- **Dev tools**: `apps/headless/dev/` is engine-side only; nothing the game or the servers run imports it. Benchmark checksums in `tools/bench/` change only when behaviour does.
- **Pre-release**: write no compatibility code for saves, settings or demos from older Icaro builds.
- **Untrusted input**: URL parameters use an explicit allowlist; remote `stuffcmd` is filtered and never saved.
- Mission packs, state objects, module globals and import cycles: see [codebase](docs/wiki/codebase.md).

## Game data

- Never commit a `.pak` (CI fails). Deploy only Icaro's two built paks, and in a fork its own game directory's.
- Never commit or publicly deploy id or commercial data (`id1`, `hipnotic`, `rogue`, `rerelease`, `mg1`, `dopa`, `ctf`) or `apps/web/static/music/`. The exception is Quake's public-domain palette (`THIRD_PARTY.md`).
- Never commit `base-render` previews. After a QuakeC change, commit `progs.dat` and `progs.sha256` together.
- Layout, search order, flags and `icaro-module.txt`: [platform](docs/wiki/platform.md), [games](docs/wiki/games.md), [web](docs/wiki/web.md).

## Git workflow

- Branch from up-to-date `dev` and target `dev`; never `main`. Branch names: `agent/`, `fix/`, `refactor/`, `feat/`.
- Commits are signed; never disable signing. Subjects are short and imperative, with no prefix or trailing period.
- Never rebase or force-push a pushed branch. To catch up with `dev`, merge `origin/dev` in.
- One PR per concern. Merge only the PRs the user names in chat, or that a standing approval from the user in chat covers ("merge what passes review") once they are reviewed and green. Use the `land` skill and merge commits; never squash or rebase, and never enable auto-merge on any other PR.
- Once the user has approved a task, push, open its PR and fix review findings without asking again. Ask about design choices, deleting unmerged work, publishing, deploys and spending.
- A PR that changes movement, prediction, the wire protocol or saves gets a separate reviewer (a session or subagent that didn't write it), and so does any fix to one. Scale other checks to the change. A brief adds no gate that isn't in this file, the migration plan or the user's words.
- Docs ship with the change: edit the `docs/wiki/` page of the area when the change makes it wrong or incomplete. Status lives only there; don't add **Done (#n)** notes elsewhere.
- Reports and audits go in the PR body, not in `docs/`. The PR that finishes a design deletes its document, after moving what is still open to the wiki; git keeps the rest.
- Before opening a PR: `git fetch origin dev` and merge `origin/dev` in if it isn't an ancestor of `HEAD`; check `git diff --stat origin/dev...HEAD` and `git status` for paks, `*.pem` and `.claude/` scratch; `NO_COLOR=1 deno task ci` passes, and note the net lines added (`git diff --shortstat origin/dev...HEAD`). A PR that adds more than 300 says in its body why it needs them.
- Open it with `gh pr create --base dev --body-file <unique file in $TMPDIR>`. The body has **Why** (the problem, and the source port the change traces to, if any), **Changes**, **Verification**, **Not verified** and **Left out**. A migration PR also names its gate. Report the URL; merging follows the rule above.
- Renames and directory moves go in their own mechanical PR, opened only while no other PR touches `src/`.
- No unsolicited hooks, CI gates, allowlists/denylists, security headers, wrapper scripts, or new agent or skill files.
