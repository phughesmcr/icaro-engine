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

`progs.dat` is compiled from this folder every time the base pak is built
(`deno task base-build`) and by the tests that need it; no compiled file is
committed. `tools/base/qc.js` runs whatever QuakeC compiler is at hand:
`$FTEQCC`, else `<data folder>/fteqcc` (`~/.quake/fteqcc`). Nothing pins its
version or checks its hash, so the pak's bytes depend on the compiler.

- **Written with**: `FTEQCC: Mar 28 2022` (its own banner), the macOS universal
  build in the maintainer's data folder. It is not executable as found; the
  tools run a copy that is. On the maintainer's Mac a fresh copy's run
  occasionally stalls for about 13 s and is killed (status 137), and works on
  the next try. The binary carries a macOS quarantine flag, which is the likely
  cause (a copy without it never failed in three runs);
  `xattr -d
  com.apple.quarantine <path>` on your own copy clears it, and the
  tools try up to three times regardless.
- **Command line**, run inside a folder holding `progs.src` and the `.qc` files:

  ```
  fteqcc -Tid -O1
  ```

  `-Tid` writes id's format (version 6, the CRC the Quake module wants); `-O1`
  is the optimisation level.
- FTEQCC writes `progs.lno` and other files beside the sources, so
  `tools/base/qc.js` compiles in a temporary copy and never in `base/qc/`.
- Licence: FTEQCC is GPL-2.0 (the `LICENSE` file of `fte-team/fteqw`). No part
  of it is in the repository, so `THIRD_PARTY.md` has no entry for it. FTEQCC's
  site (fteqcc.org) offers a Linux x86_64 build,
  `https://fastdl.idtech.space/bin/fteqcc-linux-x86_64-2026-07-13.zip`, with no
  published SHA-256; the QuakeC was not compiled with it.

## Building and testing

```bash
deno task base-build                         # compiles base/qc/, writes the pak
FTEQCC=/path/to/fteqcc deno task base-test   # compiles it and plays map start
```

Without a compiler `base-build` fails with a message, and `base-test` (and
`deno task test`, which has no `--allow-run`) ignores the tests that need one,
printing a `SKIPPED` line.
