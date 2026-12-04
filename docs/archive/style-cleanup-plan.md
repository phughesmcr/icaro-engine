# Style cleanup plan

Status: tier 0 done (#217); tier 1 done (#218); tier 2 done (#219); tier 3 done
(#220); tier 4 piloted on one file (#225), not swept. Measured on `dev` at
b8f46e7 (2026-11-26), after #205–#215 merged. This file keeps the decisions and
the tier status; the measurements, trial results, per-tier verification steps
and the recipe open PRs used to catch up are in git history:
`git show 3ab989a:docs/archive/style-cleanup-plan.md`.

## Decisions

- Adopt `deno fmt`, including `tests/`: two-space indent, 80 columns, double
  quotes, `proseWrap: "always"`. The settings are the `fmt` block in root
  `deno.json`; `server/deno.json` has none, so they apply under `server/` too.
  One formatter covers the whole repository (`server/` no longer keeps its own
  formatting).
- Comment banners go: `/** */` documents a declaration, and every other comment
  is `//` (this replaced the first decision, which made every banner `//`
  lines).
- Each tier is a separate PR. A sweep commit holds only the tool's output, and
  any hand edits go in an earlier commit. Sweep commits (not their merge
  commits) are listed in `.git-blame-ignore-revs`; locally, run
  `git config blame.ignoreRevsFile .git-blame-ignore-revs`.

The noise being removed was mostly mrdoob's three.js house style inherited from
three-quake (blank lines after `{` and before `}`, `foo( a, b )` spacing); the
C-derived parts were the comment banners and the `//` / `// Section` / `//`
boxes.

## Tiers

- **Tier 0, preparation (#217).** The two tests that read source as text
  (`tests/pr_exec_ops_test.js`, `tests/menu_advanced_test.js`) accept either
  layout and quote style, as did the port-inventory script. Six tables keep
  their rows under `// deno-fmt-ignore`. A syntax-tree check compared each
  changed file with its base version and accepted only the changes `deno fmt`
  makes with these settings. Both scripts were removed after the sweeps.
- **Tier 1, `deno fmt` sweep (#218; sweep commit `21dc0a3`).** 307 files; every
  changed `.js`/`.ts` file passed that check, the benchmark checksums were
  identical, and a browser smoke test of e1m1, the menus and the console
  passed. `deno fmt --check` runs in `deno task ci`.
- **Tier 2, banners and comment boxes (#219; sweep commit `e7ca7ef`).**
  A syntax-tree script, removed after the sweep, rewrote the banners, so
  strings and code were never touched. Name-only banners were deleted
  (the declaration below carries the same C name), banners with notes became
  `/** */` with the notes kept word for word, and banners naming something else
  became `//` lines. The script's `--verify` pass confirmed every file kept its comment text.
- **Tier 3, Markdown (#220; sweep commit `a4843f9`).** Every Markdown file
  rewrapped to 80 columns; `.claude/` stays excluded. dprint pads every table
  row to its widest cell, with no option to turn that off.
- **Tier 4, C idioms in code: not a sweep.** `!x` checks, hoisted `let`
  declarations and outer loop variables change behaviour or mirror the C on
  purpose (`!x` is not `x === null` when `x` can be `0`, `''` or `undefined`).
  Fix them file by file, only when a PR is already editing that file and its
  tests cover the change. The pilot on `src/core/pr_edict.js` (#225) found no
  bug and doesn't justify a wider pass.

`src/x.js:123` line references in the snapshot docs went stale with the sweeps;
#228 updated them after tier 3.
