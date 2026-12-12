# Path map

`path_map.json` is one row per file under `src/`, `server/`, `lobby/`, `web/`,
`gamedata/` and `base/`. Each row is `{ from, to, reason }`, and
`"provisional": true` when stage 3 should split the file before anyone treats
the name as final. `tools/migrate/path_map.ts` writes the JSON. The map is not
applied.

```bash
deno run --allow-read=. --allow-write=tools/migrate/path_map.json tools/migrate/path_map.ts
```

Rows are sorted by `to`. A `to` of `null` is a file the desktop archive
deletes. `src/platform/desktop/adapter.ts` is that row. The `desktop/` tree
itself is not in this map: it is not one of the roots above, and the archive
deletes it rather than rehoming it.

`tests/` at the repository root is not in the map. A test follows its module
when the map is applied. Tests that already live under `server/`, `lobby/`,
`web/`, `gamedata/` or `base/` have their own rows and move with that root.

## How it will be applied

Not in this change. After the freeze, and only while no other change is in
`src/`:

1. `git mv` each row whose `to` is a path. Delete the row whose `to` is `null`
   if the desktop archive has not already deleted it.
2. Rewrite relative imports with [ts-morph](https://github.com/dsherret/ts-morph)
   through `npm:ts-morph` (28.0.0, resolved by Deno). For each import
   specifier, resolve it against the file's old path, look that file up in
   the map, and write the relative path from the file's new path to the
   target's new path. Specifiers that are not relative (`npm:`, `jsr:`,
   `node:`, a package name) stay as they are.

A copy of two files, outside this repository, checked the rewriter.
`src/core/pak/pak_format.ts` (which the map sends to `src/fs/format.ts`)
imported `../common/crc.ts`. ts-morph changed that specifier to
`../net/crc.ts`, which is where the map sends `src/core/common/crc.ts`.
`deno check` of the two copies passed. The copies were not a branch and not
committed: a branch that moves files under `src/` would be the start of
stage 1. The other files that import those two were not rewritten, so this
was one edge, not the whole graph.

## Names

Files are renamed by job, in the snake_case the tree already uses. The `@see`
citations stay in the JSDoc, so the C filename is not kept in the TypeScript
filename. A leading `cl_`, `sv_`, `pr_`, `gl_`, `snd_`, `net_`, `con_` or
`key_` is dropped when the directory already says that. It is kept when the
file is provisional.

Provisional names, kept on purpose: `cl_parse`, `sv_main`, `host_cmd`,
`net_main`, and the other files over about 1,500 lines that do more than one
job (`cl_main`, `cl_csqc`, `cl_pred`, `pr_cmds`, `sv_phys`, `pr_builtins`,
`gl_rmain`, `in_web`, `gl_screen`, `host`). Stage 3 splits those.

These are also over about 1,500 lines and are not provisional, because each
is one job: `part_script` (the particle script interpreter), `touch` (the
touch driver), `pmove` (the one movement module), `gl_materials`, `pak_fs`,
`nav`, `world`, `gl_draw`, `net_webrtc`, `net_webtransport`. Say if one of
those is actually several jobs.

## Rows to decide

- `src/core/agent/` goes to `src/sim/agent/`. The target tree has no agent
  folder. The alternative is `apps/headless/`, next to the harness, which is
  wrong for code the room server also runs.
- `src/core/host/host.ts` goes to `src/server/host.ts` and is provisional. The
  frame runs the client and the server. `apps/web/` would also be a candidate,
  and was not chosen because the frame is engine code.
- `src/platform/ports/` stays put. Stage 6 moves each port next to the code
  that consumes it.
- Files in `src/platform/` that are not under `browser/` or `ports/` stay
  there. The browser and the Deno hosts both use them, and the target tree
  has no third platform directory.
- `gamedata/` goes to `tools/gamedata/`. It is the data folder and the fetch
  tool, not an app.
- `web/build/` goes to `tools/client-build/`. It is the bundler, not the page.
- `web/tests/` stays beside the page (`apps/web/tests/`) rather than moving
  into the root `tests/` tree.
- BSP files are split: clip hulls in `src/sim/`, the file format in `src/fs/`,
  lightmaps in `src/render/model/`.
- `src/core/model/kex_nav.ts` goes to `src/sim/kex_nav.ts`, with the agent,
  not with the models the renderer draws.
- Localisation, word wrap and transliteration leave `src/core/common/` for
  `src/ui/` and `src/console/`. The rest of `common/` that is not protocol or
  console goes to `src/sim/`.
