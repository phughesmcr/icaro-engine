# Icaro's base QuakeC

The source of `base/progs.dat`, the base game's `progs.dat`
(`docs/base-content.md`, step 6): a player who can walk, jump and change map,
with no weapons and no monsters. It is GPL-2.0-or-later, written for Icaro and
not copied from id's QuakeC; `defs.qc` follows the order of id's `defs.qc` for
the system globals and fields, because the engine reads them by offset
(`src/core/server/progdefs.ts`, header CRC 5927).

| File          | What it holds                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `progs.src`   | The compile order: `progs.dat`, then the four `.qc` files                                          |
| `defs.qc`     | System globals and fields, constants, the builtins the base calls, `.string map`                   |
| `world.qc`    | `main`, `StartFrame`, `worldspawn` (precaches only `progs/player.mdl`)                             |
| `client.qc`   | Connect, disconnect, parms, `PutClientInServer`, `ClientKill`, `PlayerPreThink` (jump), post-think |
| `triggers.qc` | `info_player_start`, `trigger_changelevel`                                                         |

## The compiler

`progs.dat` is built with FTEQCC and committed; the compiler is not in the
repository and nothing fetches it.

- **Version**: `FTEQCC: Mar 28 2022` (its own banner)
- **Binary**: the macOS universal build in the maintainer's data folder,
  `~/.quake/fteqcc` (not executable as found; the tools run a copy that is),
  SHA-256 `511c47a6ba37ac30aa9b252c2df6afe9589a75ed2a568fa949c7e15255e1aa80`
- **Command line**, run inside a folder holding `progs.src` and the `.qc` files:

  ```
  fteqcc -Tid -O1
  ```

  `-Tid` writes id's format (version 6, the CRC the Quake module wants); `-O1`
  is the optimisation level. The output is the same from any folder.
- FTEQCC writes `progs.lno` and other files beside the sources, so
  `tools/base/qc.js` compiles in a temporary copy and never in `base/qc/`.
- Licence: FTEQCC is GPL-2.0 (the `LICENSE` file of `fte-team/fteqw`). No part
  of it is in the repository, so `THIRD_PARTY.md` has no entry for it. FTEQCC's
  site (fteqcc.org) offers a Linux x86_64 build,
  `https://fastdl.idtech.space/bin/fteqcc-linux-x86_64-2026-07-13.zip`, with no
  published SHA-256; it is not the build above, and its output was not compared.

The compiler's SHA-256 is pinned in `tools/base/qc.js` (`QC_COMPILER_SHA256`):
`deno task base-qc` and the recompile test refuse a different binary, because
another build may emit different bytes.

## Changing the QuakeC

```bash
FTEQCC=/path/to/fteqcc deno task base-qc    # rewrites base/progs.dat
deno task base-build                         # prints the new pak's size and SHA-256
```

Then update `BASE_PAK_SIZE` and `BASE_PAK_SHA256` in `src/core/pak.ts` (the pak
carries `progs.dat`, so its hash changes), and run `deno task base-qc-test`,
which recompiles `base/qc/` and compares the bytes with the committed
`progs.dat`. Without `$FTEQCC` the tools look for `<data folder>/fteqcc`
(`~/.quake/fteqcc`). `tests/base_qc_test.js` also loads the committed file
through the engine's loader without a compiler, so `deno task test` checks the
CRC and the system offsets everywhere.
