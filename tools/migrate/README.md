# Path map

The one-time "freeze" restructure into `apps/`, `src/`, `content/`, `tools/`
and `tests/`
([structure review](../../docs/design/structure-review-2026-12.md),
[migration plan](../../docs/design/structure-migration-plan.md)). It is not
applied yet. The apply step deletes this folder and its two tests.

| File            | What it is                                                  |
| --------------- | ----------------------------------------------------------- |
| `path_map.json` | One row per tracked file that moves or could                |
| `path_map.ts`   | The rules that write it                                     |
| `graph.ts`      | The import check on the new layout, and the files to split  |
| `codemod.ts`    | Applies the map; `--dry-run` proves it in a temporary tree  |
| `rewrite.ts`    | Rewrites specifiers and path strings                        |
| `barrel.ts`     | Points `common.ts`'s importers at the declaring modules     |
| `patches.ts`    | Exact edits the rewrite cannot infer                        |

Regenerate the map after any change under `src/`, `server/`, `lobby/`, `web/`,
`gamedata/` or `base/`:

```bash
deno run --allow-read --allow-run=git,deno --allow-write tools/migrate/path_map.ts
```

## Map

Each row is `{ from, to, reason }`; `reason` says why a file goes where it
does. `"provisional": true` marks a file that does more than one job and keeps
its name until stage 3 splits it. The list comes from `git ls-files`, so
untracked files have no row. `tests/` and `tools/` have no rows either: they
stay, and their references are rewritten.

Homes that need saying:

- **`src/host/`**: the engine-wide ports and wiring from `core/host/`, which the
  client, the server and the room server all use. Only server-realm code is in
  `src/server/`. It also holds the installed client half of the game module
  (`game_client.ts`, `agent_game.ts`), which model loading in `sim/` reads.
- **`src/server/world.ts`** is the whole of today's `world.ts`: it runs QuakeC
  `touch` and reads QuakeC owners, and `sim/` is below `vm/`. `world_state.ts`
  stays in `sim/`.
- **`apps/web/src/`**: the page's own TypeScript, apart from its tests, static
  files and service worker, so the client build's allowlist can take the folder.
- **`apps/headless/agent/`**: the agent harness. The page imports it, so the
  client build takes this folder too. `kex_nav` stays in `src/fs/nav/`.
- **`src/games/`** holds both game registries, which the server imports.
- **`vendor/`**: the vendored libraries, which were under `web/static/vendor/`.
  Third-party builds stay out of `src/`, so the Origin rule does not cover them
  and the room image does not copy them. Core may import `vendor/`;
  `apps/web/static/` keeps only static files.
- **`src/util/`**: the shared-utility layer: CRC, digests, MD4 and the
  tokenizer. They import nothing outside it. In `LAYERS` it is a `core` row.
- **`src/platform/deno/`** holds Deno drivers. What both the lobby and the room
  server read but is no driver sits lower: `games/shared/room_config.ts`,
  `net/protocol/room_status.ts` (the status line, split out of the room process
  manager) and `platform/session_slots.ts`. The manager itself is only the lobby's, in
  `apps/lobby/`.
- **`src/platform/`**'s own files are what both drivers, or the engine and a
  driver, share. Each row says why.

Files may share a basename where the folder tells them apart: the two games'
folders, `client/csqc/` beside the client's own files, and `ui/menu/`.

## Import check

The generator reads the import graph with `deno info` and fails if, at the new
paths, a runtime import:

- makes the room server load `render/`, `ui/` or another app
- goes from `src/` into `apps/`, or from one app into another
- goes from `vm/`, `sim/` or `fs/` into `server/` or `client/`
- goes from `sim/` into `vm/` or `game-api/` (`tools/layer_graph.js` keeps this
  rule after the apply step)
- goes from `server/` into `render/` or `ui/`

One edge is allowed: the web app imports the agent.

The check reads imports, not URLs. Two `src/` files still start an app's entry
point with `new URL()`: `src/host/server_worker_link.ts`
(`apps/web/src/server_worker.ts`) does, and so does the lobby's
`room_process_manager.ts` (`apps/room-server/game_server.ts`). These stay URL
strings, since a worker and a child process are started by URL or path; each row
says so.

Type-only imports are printed, not refused. Three remain. The first two go away
with the first two splits below:

| Edge                                                 | Why it is there            |
| ---------------------------------------------------- | -------------------------- |
| `game-api/game_module.ts` → `ui/draw.ts`             | `ClientPic` names `GLPic`  |
| `platform/ports/render_port.ts` → `ui/draw2d.ts`     | The port takes `D2DTexture` |
| `sim/world_state.ts` → `vm/progs.ts`                 | `WorldSource` names `Edict` |

## Splits

The map moves whole files. The codemod makes the two cuts of `common.ts`; the
other four rows are manual, after the apply step. Paths on the left are today's.

| From                       | Symbols                                                  | To                                                              |
| -------------------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| `src/core/draw/gl_draw.ts` | `GLPic`                                                  | `src/platform/ports/render_port.ts`                             |
| `src/core/draw/draw2d.ts`  | `D2DTexture`                                             | `src/platform/ports/render_port.ts`                             |
| `lobby/lobby_protocol.ts`  | `MAX_FRAME_PAYLOAD`, `Lobby_EncodeFrame`, `Lobby_DecodeFrame` | `src/net/protocol/lobby.ts`                                |
| `lobby/lobby_protocol.ts`  | the 12 constants in `SPLITS`                             | deleted; `net/protocol/lobby.ts` already declares them          |
| `src/core/common/common.ts` | `comParse`                                              | `src/util/tokenize.ts`                                          |
| `src/core/common/common.ts` | its `export … from` lines (the barrel)                  | deleted; importers take each symbol from the declaring module   |

`SPLITS` in `graph.ts` is the same list, and a split file's row says so.

### `comParse`

`tokenize.ts` (today's `parse.ts`) already exports `comParse`, with `state`
required. `patches.ts` gives that parameter the default `parseState`, which is
all the wrapper in `common.ts` added, and `barrel.ts` drops the wrapper. A caller
that passes `state` does not change. A caller that imported the wrapper from
`common.ts` imports `comParse` from `util/tokenize.ts` instead; its calls do not
change.

### The barrel

`barrel.ts` reads which module each `export … from` line of `common.ts` names,
and points every importer there: static imports and re-exports, namespace
imports and `await import()`. A namespace read from two modules becomes one
local per module. Where a test or bench passes an `await import()` result on
whole, it gets every module the barrel offered, merged into one object: tidy
`sv_user_test.js` and `net_bench.js` by hand. It stops on any other use it
cannot follow. `comInit` and
`comCheckRegistered` stay in `host/engine_init.ts`. The dry run prints how many
files it changed. The barrel also loaded
`msg.ts` and `com_args.ts`, which register ports as they load. The engine's own
imports load both; a test that leaned on the barrel for this imports the module
itself.

## Apply

```bash
deno run -A tools/migrate/codemod.ts --dry-run
```

The dry run adds a temporary git worktree at `HEAD`, applies the map, commits
there (signed, like any commit), runs `deno check` over `src`, `apps`,
`content`, `tests` and `tools`, then `deno task ci`, and removes the worktree.
The check leaves out the archived `tools/archive/webrtc_spike/`, which imports a
dependency nothing declares, so a clean run reads clean.

`--keep` leaves it; `deno install` there, then `deno task client-build` and
`deno task smoke` check the built site.

The codemod:

- moves every row and deletes this folder and its tests
- rewrites import specifiers with ts-morph, and path strings that name a tracked
  file or folder, including in the Dockerfile, `deno.json`, workflows and Vite
  config
- regenerates `deno task check`'s globs and the `LAYERS` rows, keeping each
  file's layer
- makes the edits in `patches.ts`, failing if one no longer matches
- deletes the `common.ts` barrel, as above
- moves the file paths in the code spans of `docs/`, except `docs/archive/`, the
  structure review and the migration plan, which record the move
- takes out its own `ts-morph` import and `git` run permission, and runs
  `deno install` to prune the lockfile
- formats what it changed

It leaves other Markdown, `web/static/`, `base/qc/`, fixtures and
`tools/layer_baseline.txt` as they are, apart from the links `patches.ts` fixes
in `THIRD_PARTY.md` and the vendored libraries' README.

`patches.ts` also widens two rules in `tools/layer_graph.js`, so that what
moved from `src/` keeps them: `apps/web/src/` and `apps/headless/dev/` may
import `render/`, and the duplicate-global and Origin checks read
`apps/web/src/` and `apps/headless/`.

The build's service worker precaches site URLs (`src/main.ts`), not repository
paths. In a browser dev session, `load()` of a file under `apps/web/src/` gets
a second copy of the module.

A dev session from after the apply can't drive a ref from before it: it loads
the new paths, and the older tree has its files at the old ones. `bench-ab`
still compares across the apply, since each tree runs its own bench script.

## Left to do by hand

In the apply PR:

1. The four manual splits above.
2. Paths in Markdown outside `docs/`: `AGENTS.md`, `CLAUDE.md`, `GAMEDEV.md`,
   the READMEs and `.claude/skills/`. In `docs/`, the paths the dry run lists in
   `docs-left.txt` (folders, globs, split and gone files), and links.
3. Old paths in comments.
4. `tools/check_container_image.sh` needs Docker, which the dry run does not
   use: check the room image in CI.

On each machine, after merging:

1. Move untracked files: `server/cert.pem` and `server/key.pem` to
   `apps/room-server/`, and game data under `web/static/` to
   `apps/web/static/`. Delete `web/dist/`.
2. Deploy the Workers from `apps/edge/client/` and `apps/edge/librequake/`.
