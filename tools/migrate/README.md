# Path map

`path_map.json` is one row per tracked file under `src/`, `server/`, `lobby/`,
`web/`, `gamedata/` and `base/`. Each row is `{ from, to, reason }`, and
`"provisional": true` when stage 3 should split the file before anyone treats
the name as final. `tools/migrate/path_map.ts` writes the JSON. The map is not
applied: nothing under `src/` is moved.

```bash
deno run --allow-read=. --allow-run=git --allow-write=tools/migrate/path_map.json tools/migrate/path_map.ts
```

The file list is `git ls-files`, not a walk of the disk. An untracked
`server/cert.pem` is not a row, and dotfiles that git tracks are:
`lobby/worker/.gitignore` has one. `pathRows(root)` asks git in that directory
and the `from` paths stay repo-relative, so a root other than `.` matches the
same rules.

Rows are sorted by `to`. This tree has no `to: null`. The desktop archive
already deleted `src/platform/desktop/` and `desktop/`; those files are not
given new homes, and the test does not pin a src count or require the adapter
row. The count is however many files `git ls-files` lists.

`tests/` and `tools/` at the repository root are not rows. On this tree, 289
files there (260 under `tests/`, 29 under `tools/`) import a mapped file by a
relative path and have no row of their own. A test or a tool stays where it
is. The apply step rewrites its specifiers. Tests that already live under
`server/`, `lobby/`, `web/`, `gamedata/` or `base/` have their own rows and
move with that root.

## Names

Files are renamed by job, in the snake_case the tree already uses. The `@see`
citations stay in the JSDoc. A leading `cl_`, `sv_`, `pr_`, `gl_`, `snd_`,
`net_`, `con_` or `key_` is dropped when the directory already says that, and
a glued `r` prefix (`rlight`, `rsurf`) is replaced by the job. The name is
kept when the file is provisional, except `host.ts`, which becomes
`server/host_frame.ts` so it is not also `client/client_setup.ts` or
`apps/headless/host.ts`.

Provisional names: `cl_parse`, `sv_main`, `host_cmd`, `net_main`, and the
other files over about 1,500 lines that do more than one job (`cl_main`,
`cl_csqc`, `cl_pred`, `pr_cmds`, `sv_phys`, `pr_builtins`, `gl_rmain`,
`in_web`, `gl_screen`, `host`). Stage 3 splits those. `cl_parse` is
`client/net/cl_parse.ts`, `cl_pred` is `client/predict/cl_pred.ts`, `cl_csqc`
is `client/csqc/cl_csqc.ts`, `pr_cmds` is `server/builtins/pr_cmds.ts` and
`gl_screen` is `ui/gl_screen.ts`. The flag is what is provisional, not the
folder.

These are also over about 1,500 lines and are not provisional, because each
is one job: `particle_script` (the particle script interpreter), `touch`,
`pmove`, `gl_materials`, `virtual_fs`, `walk_grid`, `world`, `gl_draw`,
`webrtc`, `webtransport`. Say if one of those is actually several jobs.

## Where the review's tree needed a judgment

The reason on the row is the place to read these. The short form:

- Model loading and model data go to `src/sim/model/`. The room server
  value-imports `modForName` and `modLeafPVS`, and the world uses the model
  types. GPU upload stays in `render/` (`model_upload.ts` and the draw files).
- `pr_particles.ts` goes to `server/builtins/particles.ts`. `sv_main.ts`
  value-imports it, so it is not `fx/`.
- `r_part.ts` and `r_part_script.ts` import `three`, so they are
  `render/particles/`, not `fx/`. `r_part_cap.ts` does not, so it is
  `fx/particle_cap.ts`.
- The generator refuses a row whose file the room server's import graph
  reaches (the same edges as `server/tests/dedicated_server_graph_test.js`,
  from `server/game_server.ts`) when `to` is under `src/render/` or `src/ui/`.
- Because of that check, `loc.ts` and `con_draw.ts` stay under `console/`
  even though the review lists them with the UI. The room server imports
  `loc.ts`, and it reaches `con_draw.ts` through `console_host.ts`.
  `wordwrap.ts`, `gl_screen.ts`, `gl_draw.ts` and `draw2d.ts` are `ui/`: the
  room server does not import them.
- `image.ts` is `sim/model/image.ts` for the same reason. External texture
  decoding is on the model-load path. `r_bind.ts` is
  `platform/ports/scene_bind.ts` because `sv_main.ts` sets the debug hooks.
- Fog, efrags, texture filter, scene polygons, `render_port.ts` and the
  refresh state are `render/frontend/`. None of them import `three`, and the
  room server does not import them, so they are not the UI and not the
  Three.js backend.
- `gamedata/*.ts` is `src/platform/deno/`. `fetch_data.js` is `tools/`.
- `lobby/lobby_protocol.ts` and `platform/browser/net/lobby_types.ts` are one
  `src/net/protocol/lobby.ts`. The apply step writes the lobby file and
  rewrites importers of the browser copy onto it. `protocol_defs.ts` is
  `src/net/protocol/protocol_defs.ts`.
- CSQC is `src/client/csqc/`. `cl_parse`, `cl_demo`, `cl_reconnect` and
  `cl_csdownload` are `client/net/`. `cl_pred` is `client/predict/`. `view`
  and `chase` are `client/view/`.
- `intro`, `turnstile`, `webmcp` and `pwa_launch` are product UI in
  `apps/web/`, not browser drivers. The lobby's own `turnstile.ts` stays
  `apps/lobby/turnstile.ts`.
- `src/core/agent/` and `kex_nav.ts` are `apps/headless/agent/`. The web app
  imports the agent from there. The room server's graph does not reach
  `src/core/agent/` (`dedicated_server_graph_test.js` asserts that). `kex_nav`
  is the exception noted on its row: `sv_nav.ts` and `pak_fs.ts` import it
  today, so applying the map makes the room server load that one file.
- `zone.ts` is not deleted. `memoryInit` still registers the `flush` command.
  It becomes `console/memory_init.ts`.
- CRC, the digest family and MD4 are `src/util/`, so `fs` does not import
  `net`. The tokenizer (`parse.ts`) is `src/util/tokenize.ts` for the same
  reason: it is not simulation.
- QuakeC file and search builtins are `vm/builtins/`. World builtins
  (`surfaces`, `particles`) are `server/builtins/`.

## How it will be applied

Not in this change. After the freeze, and only while no other change is in
`src/`:

1. `git mv` each row. For the lobby module, move `lobby/lobby_protocol.ts` to
   `src/net/protocol/lobby.ts` and delete
   `src/platform/browser/net/lobby_types.ts`. Do not write both onto the same
   path.
2. Rewrite module specifiers with
   [ts-morph](https://github.com/dsherret/ts-morph) 28.0.0, mapped in
   `deno.json` as `npm:ts-morph@28.0.0` (the lint rule refuses an inline
   `npm:` specifier). For each specifier, resolve it against the file's old
   path, look that file up in the map, and write the relative path from the
   file's new
   path to the target's new path. Specifiers that are not relative (`npm:`,
   `jsr:`, `node:`, a package name) stay as they are.
3. The same walk rewrites `declare module "..."`. A previous run of the
   rewriter handled import declarations only.
   `declare module "../core/draw/render_port.ts"` in `src/render/glquake.ts`
   was left pointing at the old file and the type-check then failed in a
   cascade. `import()` and `export ... from` are the same walk.
4. String literals that are a mapped repo path, or a relative path that
   resolves to one, are rewritten too. That covers the path strings inside
   tests (`"src/core/host/host.ts"` and `import(".../zone.ts")`).
5. The 289 `tests/` and `tools/` files with no rows are rewritten in place.
   They are not moved.
6. `deno.json` task commands get each mapped path substituted, longest first,
   and the workspace `"./server"` follows `server/deno.json` to
   `apps/room-server`. Globs such as `src/core/client/*.ts` are not
   substituted: that directory is split across `client/`, `client/net/`,
   `client/csqc/`, `client/predict/`, `client/view/` and `fx/`. Those task
   lines are retargeted by hand. The dry-run type-check does not use the
   task. It checks the app entries and `src/` directly.
7. `server/Dockerfile` moves to `apps/room-server/Dockerfile`. Exact file
   paths in it are substituted. `COPY src/ src/`, `COPY server/ server/` and
   `COPY gamedata/ gamedata/` are directory copies, and those directories do
   not move as a unit (`gamedata/*.ts` is `src/platform/deno/`,
   `fetch_data.js` is `tools/`, and `server/agent_mcp.ts` is `apps/headless/`).
   The apply step rewrites those `COPY` lines to the new trees. `deno check`
   does not build the image.
8. `LAYERS` in `tools/layer_graph.js` is a table of file paths. The keys are
   substituted the same way. Stage 1 then replaces the table with folder
   rules. This map does not edit `LAYERS` itself.
9. `vite.config.ts` stays. Its import specifiers and path strings are
   rewritten like any unmoved file. `tools/vite/` does not exist yet: the
   toolchain stage is what moves the Vite plugins there. This map sends
   `web/build/` to `tools/client-build/`.

`tools/migrate/codemod.ts` is that apply step, with a dry-run. It does not
touch the working tree and it does not keep the copy:

```bash
deno run --allow-read --allow-write --allow-env --allow-run=git,tar,deno --allow-net \
  tools/migrate/codemod.ts --dry-run
```

The dry-run extracts `git archive HEAD`, applies the map, and runs
`deno check` on `apps/web/main.ts`, `apps/headless/host.ts`,
`apps/room-server/game_server.ts`, `apps/lobby/lobby_server.ts`,
`apps/web/server_worker.ts` and every source file under `src/`. It prints the
number of module specifiers it changed and the number of `deno check` errors.
On this map that was 5176 specifiers and 0 errors.
