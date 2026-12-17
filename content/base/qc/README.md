# Icaro's base QuakeC

The source of the base game's `progs.dat`, and the compiled file itself
(`docs/base-content.md`, step 6): a player who can walk, jump and change map,
alone or with others, and the general entities of a map (doors, buttons, lifts,
trains, triggers, teleporters, lights), with checkpoints, a clock and a finish,
and no weapons and no monsters. `defs.qc` follows the order of id's `defs.qc` for
the system globals and fields, because the engine reads them by offset
(`src/vm/progdefs.ts`, header CRC 5927).

`world.qc`, `run.qc`, `pads.qc` and `sky.qc` are CC0-1.0 OR GPL-2.0-or-later.
`defs.qc`, `client.qc`, `targets.qc`, `movers.qc` and `triggers.qc` share or
follow parts of id's QuakeC, so they, and `progs.dat`, stay GPL-2.0-or-later
([content/LICENSE.md](../../LICENSE.md)). Code taken from them or from id's into
one of the first four moves that file to the GPL.

The client's program, the HUD, is in `../csqc/` and is compiled, committed and
checked in the same way, as `csprogs.dat` and `csprogs.sha256`, by the same compiler;
`docs/wiki/quakec.md` ("Making a HUD") says how to write one.

| File           | What it holds                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `progs.src`    | The compile order: `progs.dat`, then the `.qc` files                                               |
| `defs.qc`      | System globals and fields, constants, the builtins the base calls, the map entities' keys          |
| `world.qc`    | `main`, `StartFrame`, `worldspawn` (precaches `progs/player.mdl` and `misc/talk.wav`; the light styles), `SUB_Remove` |
| `targets.qc`   | What the map entities share: `FireTargets`, `SetMoveDir`, `MoveTo`, `MoverSounds` |
| `client.qc`   | Connect, disconnect, parms, spawn points and telefrag, `ClientKill`, `PlayerPreThink` (jump)       |
| `triggers.qc`  | The `info_player_*` spawn points, `light`, `ambient_*`, `trigger_*`, `info_teleport_destination` |
| `sky.qc`       | The day and the weather: `env_day`, `env_weather` |
| `run.qc`       | Runs: `trigger_checkpoint`, `trigger_respawn`, `trigger_timer`, `trigger_finish`, `trigger_invite`, `item_pickup`, `info_intermission`, the results |
| `movers.qc`    | `func_door`, `func_button`, `func_plat`, `func_wall`, `func_illusionary`, `func_train`, `path_corner` |
| `pads.qc`      | `func_pad`, the pads that players open a way with together |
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

Two players who use a teleporter together don't send each other away: the newest
arrival removes the trigger of one who arrived there less than 0.2 s before.

## The map entities

They take the names, keys, spawnflags and defaults of Quake's entities, and
`content/trenchbroom/Icaro/Icaro.fgd` lists the ones that work here. What
differs from id's QuakeC:

- There is no damage, so a door or lift that meets a player turns back without
  hurting them, and one with `wait` -1 stays pressed against them until they
  move. `dmg` does nothing, and what has `health` is touched, not shot.
- There are no keys, so a gold or silver key door opens to anyone.
- A train that a player is in the way of waits until they move: one it presses
  against a wall or a ceiling, or, while it rises, one who stands on another
  player's head. One whose path ends stays there (id's removes it), and one goes
  straight on at a `path_corner` without `wait` (id's rests for 0.1 s).
- Movers share one set of sounds, in `content/base/sound/movers/`, whatever number
  `sounds` has. As in Quake, a door or train without that key is silent. The
  sounds don't loop, so a long move is silent after its first 1.4 s. A mover that
  turns back on its way isn't heard again.
- Triggers are silent (their `sounds` does nothing); a message plays
  `misc/talk.wav`.
- The animated light styles 1 to 11 are the kinds Quake has, with strings of
  their own. The switchable lights are `light` only: the base has no torches or
  lamps.
- `trigger_push` moves players only, and an `angle` of 0 is east. It is silent.
- `ambient_water1` and `ambient_wind2` aren't Quake's. They are named as its
  `ambient_` entities are, after the two such sounds the base has.
- An entity with both `killtarget` and `target` does both, as in the 2021
  rerelease; in the original the `target` is ignored.
- A group of doors fires once for each event, so a toggled pair that shares a
  `targetname` opens instead of opening and shutting.
- A trigger rests before it fires its targets, so two that fire each other stop.
  So do two relays.
- A `trigger_relay` with a `delay` fires once a tic at most, so such relays that
  fire each other go on at a steady rate. Two things that fire one in the same tic
  therefore count as one. A relay without a `delay` passes on every fire.
- A player at a teleporter's destination is moved to a spawn point, as above.

## Runs

`run.qc` has the entities of a course: `docs/wiki/trenchbroom.md` ("A course with
checkpoints and a finish") says how a map uses them.

- A player comes back at a checkpoint, or within 96 units of it when others stand
  there: `walkmove` with no distance says whether there is room and a floor. With no
  room, `spawn_tdeath` moves whoever is in the way, as at a teleporter, and
  `run_moved` keeps a `trigger_timer` there from ending their run.
- The HUD's program gets its numbers as custom stats (`clientstat`, `globalstat`, 32
  to 55; the list is at the top of the file). Only a map with a clock or a pickup sends
  them. A game of your own can use the others.
- The results are Quake's intermission (`svc_intermission`), and `results_at` is set
  while they are up. Each player is told from their `PlayerPreThink`, since the engine
  drops what `PutClientInServer` writes to one who joins.

## The sky

`sky.qc` has `env_day` and `env_weather`: `docs/wiki/trenchbroom.md` ("Day, night and
weather") says how a map uses them.

- All of it is the server's, so every player sees the same hour and the same rain. The suns
  are light styles, which the engine sends to who joins. The sky is the `fog` command, sent
  every two seconds with a fade as long, and to who joins from `PlayerPreThink`.
- A map without an `env_day` sends who joins its own `fog` key. Without that, a sky sent
  just before a level change could stay on in the next map.
- The rain is `te_particlerain`, ten times a second and unreliably. It looks as
  `../particles/weather.cfg` says.
- Lightning is one flash, at least 10 seconds after the last, and dimmer than the day,
  for players who can't bear flicker.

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
