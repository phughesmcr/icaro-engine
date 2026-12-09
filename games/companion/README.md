# The companion game

Grix as a co-op companion in LibreQuake's maps: a QuakeC game made of
LibreQuake's own QuakeC plus `qc/companion.qc`. He spawns beside the first
player to enter each map, follows the player who last gave him an order (else
the nearest), opens doors and presses buttons on the way, and when he is lost
or far behind with nobody watching he reappears behind the leader. No model and
no combat yet: those are the next phases of `docs/design/ai-npc.md` and
`.cursor/plans/ai_npc_coop_companion.plan.md`.

The engine plans and QuakeC walks, as FTEQW has it (`route_calculate` in
`engine/server/sv_move.c` plans on its waypoint graph with a mask of link kinds
the walker refuses, and QuakeC walks the node list). Here the graph is
`src/core/nav.ts`'s and the builtins are `nav_next` and `nav_spot`
(`src/core/server/sv_nav.ts`).

## What is in it

| File                       | What it holds                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `qc/lq/`                   | LibreQuake's `qcsrc`, vendored (below)                                                                                 |
| `qc/progs.src`             | The compile order: LibreQuake's files, then `companion.qc`                                                             |
| `qc/companion.qc`          | `Companion_Spawn`, who he follows, the walk, the catch-up, and the doors he may open                                   |
| `check/e1m1.js`            | The headless check: a scripted player walks lq_e1m1 to its exit and the script reports how Grix did                    |
| `.gitignore`               | Keeps `build/` out of git                                                                                              |

## LibreQuake's QuakeC

`qc/lq/` is the `qcsrc/` folder of [LibreQuake](https://github.com/lavenderdotpet/LibreQuake)
at commit `d1515ca9bc01e590f2d54dc496f55c9a4ed72369` (the v0.09-beta release),
GPL-2.0 (`qc/lq/README` says so; `THIRD_PARTY.md` lists it). Our changes to it
are small and carry the word ICARO in a comment:

- `defs.qc`: `FL_COMPANION`, and the declaration of `Companion_Spawn`.
- `client.qc`: `PutClientInServer` ends with `Companion_Spawn (self)`.
- `buttons.qc`: `button_touch` accepts an entity with `FL_COMPANION` as it does
  a player. `door_touch` is left alone: it already ignores anything that is not
  a player, so key doors stay closed to him; a door's trigger field opens for
  him as it does for a monster.

To update LibreQuake, replace `qc/lq/` with the new commit's `qcsrc/`, put the
ICARO patches back (`rg -n ICARO qc/lq`), and change the commit above.

## Build and run

You need FTEQCC and LibreQuake in the data folder (`deno task fetch-data`).
From the repository root:

```bash
(cd games/companion/qc && fteqcc -D__LIBREQUAKE__ -O3)
```

```bash
deno task pak games/companion/build "$ICARO_DATA/librequake/companion/pak0.pak"
```

Play it as LibreQuake with a `companion` game directory, co-op (later arguments
override the task's `-map start`; this phase checked it headless only, not in a
live room):

```bash
deno task game -base librequake -game companion -map lq_e1m1 +coop 1
```

Compile with `-DCOMPANION_STATS` to make Grix count how long he stands still
while the player is far and how often he is brought back (`comp_still_max` and
`comp_teleports`, which `check/e1m1.js` reads).

## The headless check

```bash
ICARO_DATA=<a data folder with the built game> deno task dev-run games/companion/check/e1m1.js
```

A scripted player (god mode, not targeted) follows the nav graph's route from
the start of lq_e1m1 to its exit at player speed. The route uses every link
kind, plats and teleporters included, so Grix has to follow by his own paths
and be brought back where he cannot. On the build it was written against:
the player reached the exit in 13 s, Grix was 149 units from it at the end,
never stood still for more than 0.1 s with the player far, and was brought
back once.

## Paths and their cost

The graph is built the first time a level asks for a path: 0.3 s on lq_e1m1,
1.4 s on lq_e1m4 and lq_e2m5 (the two largest) in the server, up to 3.7 s cold
with `tools/agent/nav_build.js`. The dedicated server keeps what it builds in
`nav-cache/` of the data folder, named for the map, its BSP's hash and the
skill, and reads it back in a millisecond. It only writes when the server was
started with write permission for that folder (it never asks), so a room run as
`deno task game` or the room image reads a cache and does not make one.

## What he does not do

Jump, ride a plat or take a teleporter, swim, or open a key door or a door that
opens by shooting. Where the graph has no path for those he does not take them:
when no player sees him he is brought back, and when a player does he waits.
