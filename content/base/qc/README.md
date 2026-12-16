# Icaro's base QuakeC

The source of the base game's `progs.dat`, and the compiled file itself
(`docs/base-content.md`, step 6): a player who can walk, jump and change map,
alone or with others, with no weapons and no monsters. It is GPL-2.0-or-later, written for Icaro and
not copied from id's QuakeC; `defs.qc` follows the order of id's `defs.qc` for
the system globals and fields, because the engine reads them by offset
(`src/vm/progdefs.ts`, header CRC 5927).

The client's program, the HUD, is in `../csqc/` and is compiled, committed and
checked in the same way, as `csprogs.dat` and `csprogs.sha256`, by the same compiler;
`docs/wiki/quakec.md` ("Making a HUD") says how to write one.

| File           | What it holds                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `progs.src`    | The compile order: `progs.dat`, then the four `.qc` files                                          |
| `defs.qc`      | System globals and fields, constants, the builtins the base calls, `.string map`                   |
| `world.qc`    | `main`, `StartFrame`, `worldspawn` (precaches only `progs/player.mdl`), `SUB_Remove`               |
| `client.qc`   | Connect, disconnect, parms, spawn points and telefrag, `ClientKill`, `PlayerPreThink` (jump)       |
| `triggers.qc` | The `info_player_*` spawn points, `trigger_changelevel`                                            |
| `progs.dat`    | The compiled QuakeC, committed; written by `deno task base-qc`, never by hand                      |
| `progs.sha256` | The hash of the `.qc` and `.src` files `progs.dat` was compiled from, written by the same task     |

## More than one player

`SelectSpawnPoint` follows id's `QW/progs/client.qc`: in deathmatch a random
`info_player_deathmatch` with no player within 84 units, else any. In coop (and
without either) it is `info_player_start`, else the first free
`info_player_coop`, where id hands them out in turn. Each arrival is wrapped in
`spawn_tdeath`'s trigger (`QW/progs/triggers.qc`). The base has no damage, so a
player in the way is moved to a spawn point nobody is touching instead of dying,
and stays put when there is none. A map needs as many spawn points as players:
with one, the second player is stuck in the first.

## Changing the QuakeC

`progs.dat` is committed beside its sources, so building the pak, the dev
server, the tests and CI need no QuakeC compiler. Whoever changes the QuakeC
(here or in a fork) recompiles it and commits the new `progs.dat` and
`progs.sha256` with the change:

```bash
deno task base-qc                            # compiles qc/ and csqc/ in place, where they changed
FTEQCC=/path/to/fteqcc deno task base-qc     # with a compiler elsewhere
```

`content/base/tests/qc_test.js` (`deno task test`, so CI too) fails when the `.qc` or
`.src` files no longer match `progs.sha256`. It checks the sources only: it
can't tell which compiler built `progs.dat`, or whether the file was replaced.
After a merge conflict in `progs.dat` or `progs.sha256`, run the task again.

## The compiler

`content/base/gen/qc.js` runs whatever QuakeC compiler is at hand: `$FTEQCC`, else
`<data folder>/fteqcc` (`~/.quake/fteqcc`). Nothing pins its version or checks
its hash.

- **Compiled with**: `FTEQCC: Mar 28 2022` (its own banner), the macOS universal
  build in the maintainer's data folder. Note the version here when the
  committed `progs.dat` is built with another. The compiler writes the compile
  date into `progs.dat`, so recompiling unchanged sources on another day changes
  its bytes. It is not executable as found, so the tools keep an executable copy
  of it at `<data folder>/tools/fteqcc-<size>-<mtime>` (made once; a compiler
  that is already executable runs in place). On the maintainer's Mac a freshly
  copied compiler's run occasionally stalls for about 13 s and is killed (status
  137), and works on the next try; the cause is not known, so the tools try up
  to three times.
- **Command line**, run inside a folder holding `progs.src` and the `.qc` files:

  ```
  fteqcc -Tid -O1
  ```

  `-Tid` writes id's format (version 6, the CRC the Quake module wants); `-O1`
  is the optimisation level.
- FTEQCC writes `progs.lno` and other files beside the sources, so
  `content/base/gen/qc.js` compiles in a temporary copy and never in `content/base/qc/`.
- Licence: FTEQCC is GPL-2.0 (the `LICENSE` file of `fte-team/fteqw`). No part
  of it is in the repository, so `THIRD_PARTY.md` has no entry for it. FTEQCC's
  site (fteqcc.org) offers a Linux x86_64 build,
  `https://fastdl.idtech.space/bin/fteqcc-linux-x86_64-2026-07-13.zip`, with no
  published SHA-256; the committed `progs.dat` was not compiled with it.
