# AGENTS.md

Icaro is an engine for web games you share with a link and play together on most devices. Quake and its mods prove that it works: mods and maps must still load and play. It runs on Deno and must run well on low-end and high-end devices alike.

## Rules

- **Fidelity**: FTEQW is the reference for behaviour and FTEQCC for QuakeC ([what that means](docs/wiki/README.md#the-reference-and-010)). FTEQW parity is Icaro 0.1.0; new protocols and features come after it. What Icaro already has beyond FTEQW stays if removing it would be a regression. Note a deliberate deviation from the reference in a comment and the PR body. Keep what content and players see: cvar and console command names, QuakeC builtins and fields, saved keys, and file-format constants (`LUMP_*`).
- **Null checks**: explicit (`x !== null`), not falsy checks.
- **Hot paths**: no allocations in per-frame or per-call hot paths; pre-allocate module-level scratch buffers.
- **Deno only**: npm packages come in through `npm:`. Prefer standard Web APIs, then established libraries (`jsr:@std/*` first), over our own code. One import map, in the root `deno.json`; `apps/room-server/deno.json` only sets compiler options and inherits that map.
- **Tests**: `deno task test` checks where a test file goes; how to run one and the exceptions: [tests/README.md](tests/README.md). Tests cover logic only; rendering, audio and touch need `icaro-browser-check`. Say if you didn't run one.
- **Dev tools**: `apps/headless/dev/` loads only in `agent-mcp`'s `dev` sessions (the headless child, or the page a browser session drives) and in scripts under `tools/` and tests under `apps/headless/tests/dev/`; the game a player loads, the room server, the `agent-mcp` process and its `play` and `benchmark` sessions never import it. Benchmark checksums in `tools/bench/` change only when behaviour does.
- **Pre-release**: write no compatibility code for saves, settings or demos from older Icaro builds.
- **Untrusted input**: URL parameters use an explicit allowlist; remote `stuffcmd` is filtered and never saved.
- Mission packs, state objects, module globals and import cycles: see [codebase](docs/wiki/codebase.md).

## Game data

- CI fails on a tracked `.pak` or anything in the game-data folders `.gitignore` lists. Never deploy id or commercial data or `apps/web/static/music/` publicly; deploy only Icaro's two built paks, and in a fork its own game directory's. The exception is Quake's public-domain palette (`THIRD_PARTY.md`).
- Never commit `base-render` previews. After a QuakeC change, commit `progs.dat` and `progs.sha256` together.
- Layout, search order, flags and `icaro-module.txt`: [platform](docs/wiki/platform.md), [games](docs/wiki/games.md), [web](docs/wiki/web.md).

## Git workflow

- Branch from up-to-date `dev` and target `dev`; never `main`. Branch names: `agent/`, `fix/`, `refactor/`, `feat/`.
- Commits are signed; never disable signing. Subjects are short and imperative, with no prefix or trailing period.
- Never rebase or force-push a pushed branch. To catch up with `dev`, merge `origin/dev` in.
- One PR per concern. Merge only the PRs the user names in chat, or that a standing approval from the user in chat covers ("merge what passes review") once they are reviewed and green. Use the `land` skill and merge commits; never squash or rebase, and never enable auto-merge on any other PR.
- Once the user has approved a task, push, open its PR and fix review findings without asking again. Ask about design choices, deleting unmerged work, publishing, deploys and spending.
- A PR that changes movement, prediction, the wire protocol or saves gets a separate reviewer (a session or subagent that didn't write it), and so does any fix to one. Scale other checks to the change. A brief adds no gate that isn't in this file or the user's words.
- Docs ship with the change: edit the `docs/wiki/` page of the area when the change makes it wrong or incomplete. Status lives only there; don't add **Done (#n)** notes elsewhere.
- Reports and audits go in the PR body, not in `docs/`. The PR that finishes a design deletes its document, after moving what is still open to the wiki; git keeps the rest.
- Before opening a PR: `git fetch origin dev` and merge `origin/dev` in if it isn't an ancestor of `HEAD`; check `git diff --stat origin/dev...HEAD` and `git status` for paks, `*.pem` and `.claude/` scratch; `NO_COLOR=1 deno task ci` passes, and note the net lines added (`git diff --shortstat origin/dev...HEAD`). A PR that adds more than 300 says in its body why it needs them.
- Open it with `gh pr create --base dev --body-file <unique file in $TMPDIR>`. The body has **Why** (the problem, and the source port the change traces to, if any), **Changes**, **Verification**, **Not verified** and **Left out**. Report the URL; merging follows the rule above.
- Renames and directory moves go in their own mechanical PR, opened only while no other PR touches `src/`.
- No unsolicited hooks, CI gates, allowlists/denylists, security headers, wrapper scripts, or new agent or skill files.
