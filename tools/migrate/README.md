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
  `src/server/`.
- **`apps/web/src/`**: the page's own TypeScript, apart from its tests, static
  files and service worker, so the client build's allowlist can take the folder.
- **`apps/headless/agent/`**: the agent harness. The page imports it, so the
  client build takes this folder too. `kex_nav` stays in `src/fs/nav/`.
- **`src/games/`** holds both game registries, which the server imports.
- **`vendor/`**: the vendored libraries, which were under `web/static/vendor/`.
  Third-party builds stay out of `src/`, so the Origin rule does not cover them
  and the room image does not copy them. Core may import `vendor/`;
  `apps/web/static/` keeps only static files.

## Import check

The generator reads the import graph with `deno info` and fails if, at the new
paths, a runtime import:

- makes the room server load `render/`, `ui/` or another app
- goes from `src/` into `apps/`, or from one app into another
- goes from `vm/`, `sim/` or `fs/` into `server/` or `client/`
- goes from `server/` into `render/` or `ui/`

One edge is allowed: the web app imports the agent.

The check reads imports, not URLs. Two `src/` files still start an app's entry
point with `new URL()`: `host/server_worker_link.ts`
(`apps/web/src/server_worker.ts`) and `platform/deno/room_process_manager.ts`
(`apps/room-server/game_server.ts`). These stay URL strings, since a worker and
a child process are started by URL or path; each row says so.

Type-only imports are printed, not refused. Two remain, and both go away with
the first two splits below:

| Edge                                                 | Why it is there            |
| ---------------------------------------------------- | -------------------------- |
| `game-api/game_module.ts` → `ui/draw.ts`             | `ClientPic` names `GLPic`  |
| `platform/ports/render_port.ts` → `ui/draw2d.ts`     | The port takes `D2DTexture` |

## Splits

The map moves whole files and so does the codemod. These cuts are manual, after
the apply step. Paths on the left are today's.

| From                       | Symbols                                                  | To                                                              |
| -------------------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| `src/core/draw/gl_draw.ts` | `GLPic`                                                  | `src/platform/ports/render_port.ts`                             |
| `src/core/draw/draw2d.ts`  | `D2DTexture`                                             | `src/platform/ports/render_port.ts`                             |
| `lobby/lobby_protocol.ts`  | `MAX_FRAME_PAYLOAD`, `Lobby_EncodeFrame`, `Lobby_DecodeFrame` | `src/net/protocol/lobby.ts`                                |
| `lobby/lobby_protocol.ts`  | the `LOBBY_*` constants                                  | deleted; `net/protocol/lobby.ts` already declares them          |
| `src/core/common/common.ts` | `comParse`                                              | `src/util/tokenize.ts`                                          |
| `src/core/common/common.ts` | its `export … from` lines (the barrel)                  | deleted; importers take each symbol from the declaring module   |

`SPLITS` in `graph.ts` is the same list, and a split file's row says so.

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
- formats what it changed

It leaves `docs/`, `*.md`, `web/static/`, `base/qc/`, fixtures and
`tools/layer_baseline.txt` as they are, apart from the links `patches.ts` fixes
in `THIRD_PARTY.md` and the vendored libraries' README. In `deno.lock` it renames only the
workspace member.

`patches.ts` also widens two rules in `tools/layer_graph.js`, so that what
moved from `src/` keeps them: `apps/web/src/` and `apps/headless/dev/` may
import `render/`, and the duplicate-global and Origin checks read
`apps/web/src/` and `apps/headless/`.

The build's service worker precaches site URLs (`src/main.ts`), not repository
paths. In a browser dev session, `load()` of a file under `apps/web/src/` gets
a second copy of the module.

Dev tools from after the apply can't drive a ref from before it: they load the
new paths, and the older tree has its files at the old ones.

## Left to do by hand

In the apply PR:

1. The splits above.
2. Paths in Markdown: `AGENTS.md`, `CLAUDE.md`, `GAMEDEV.md`, the READMEs,
   `docs/wiki/` and `.claude/skills/`.
3. Old paths in comments.
4. `tools/check_container_image.sh` needs Docker, which the dry run does not
   use: check the room image in CI.

On each machine, after merging:

1. Move untracked files: `server/cert.pem` and `server/key.pem` to
   `apps/room-server/`, and game data under `web/static/` to
   `apps/web/static/`. Delete `web/dist/`.
2. Deploy the Workers from `apps/edge/client/` and `apps/edge/librequake/`.
