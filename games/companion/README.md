# The companion game

Grix as a co-op companion in LibreQuake's maps: a QuakeC game made of
LibreQuake's own QuakeC plus `qc/companion.qc`. He spawns beside the first
player to enter each map, follows the player who last gave him an order (else
the nearest), opens doors and presses buttons on the way, and when he is lost
or far behind with nobody watching he reappears behind the leader. He fights
what he sees (below). No model yet: that is the next phase of
`docs/design/ai-npc.md` and `.cursor/plans/ai_npc_coop_companion.plan.md`.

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
| `qc/companion.qc`          | `Companion_Spawn`, who he follows, the walk, the catch-up, the fight, his death and return, and his barks              |
| `check/e1m1.js`            | The headless follow check: a scripted player walks lq_e1m1 to its exit and the script reports how Grix did            |
| `check/terrain.js`         | The headless terrain check: drops and water, with the player standing still                                          |
| `check/combat.js`          | The headless combat check: the same player stops at the first monsters and the script reports the fight                |
| `.gitignore`               | Keeps `build/` out of git                                                                                              |

## LibreQuake's QuakeC

`qc/lq/` is the `qcsrc/` folder of [LibreQuake](https://github.com/lavenderdotpet/LibreQuake)
at commit `d1515ca9bc01e590f2d54dc496f55c9a4ed72369` (the v0.09-beta release),
GPL-2.0 (`qc/lq/README` says so; `THIRD_PARTY.md` lists it). Our changes to it
are small and carry the word ICARO in a comment:

- `defs.qc`: `FL_COMPANION`, `friendly_blocked`, and the declaration of
  `Companion_Spawn`.
- `client.qc`: `PutClientInServer` ends with `Companion_Spawn (self)`.
- `combat.qc`: `T_Damage` turns away a hit between a player and the companion
  in either direction (a blast included, as it comes through `T_Damage`) and
  counts it in `friendly_blocked`; the monster reaction ("get mad") and
  `Killed`'s monster count skip him, as he carries `FL_MONSTER` to move like
  one.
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

Play it as LibreQuake with a `companion` game directory, co-op, in a room (the
server's flag is `-coop 1`; later arguments override the task's):

```bash
deno task companion
```

It is `deno task npc`'s permissions with `-base librequake -game companion
-map lq_e1m1 -coop 1 -maxclients 4`, and the model's address from
`games/npc/README.md`. Another map or address goes after it
(`deno task companion -map lq_e1m3`).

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

The combat check (`check/combat.js`): the scripted player stops where the route
first passes monsters on its level. Grix killed the 2 soldiers of that room in
within 3 seconds of the player's arrival, took no damage, and the probe of every kind of
friendly fire (a hit each way, a blast each way) cost neither of them health.
He was then killed, lay there, and was back 15 seconds later 72 to 91 units
from the player with 150 health. Monsters do hurt him: earlier runs of the
same script had soldiers take 12 to 20 of his health before he killed them.

## Paths and their cost

The graph is built the first time a level asks for a path: 0.3 s on lq_e1m1,
1.4 s on lq_e1m4 and lq_e2m5 (the two largest) in the server, up to 3.7 s cold
with `tools/agent/nav_build.js`. The dedicated server keeps what it builds in
`nav-cache/` of the data folder, named for the map, its BSP's hash and the
skill, and reads it back in a millisecond. It only writes when the server was
started with write permission for that folder (it never asks), so a room run as
`deno task game` or the room image reads a cache and does not make one.

## The fight

Each tenth of a second, while he is within 300 units of the leader (and within
96 of the leader's height), he picks the nearest monster he can see within
1000 units, turns to it, and once facing it swings the axe (within 72 units,
`W_FireAxe`) or fires six pellets of LibreQuake's shotgun (`FireBullets`), a
second apart. Both go through `T_Damage`, which turns the monster on whoever
hurt it, so it fights back at him; monsters never pick him unprompted
(`FindTarget` looks only for clients). He stands and shoots: he does not chase,
so a monster out of sight or past the leash is left to the player. Past the
leash he follows again. He has 150 health. When he dies he plays the death
animation and lies there; 15 seconds later, once a player is about, he is back
beside the player. He barks a canned line at most every 8 seconds: after a
kill, below 50 health and on his return (`comp_bark`, no model).

## Drops and water

A waypoint more than 18 units below him is out of `walkmove`'s reach (it will
not step off a ledge), so he walks straight at it and goes off the edge with a
push, then carries on along the path; a sidestep would only take him along the
ledge. In water or slime he swims: his movement type is `MOVETYPE_FLY` for as
long as he is in it over his head, off the floor, or has a waypoint above him
to reach, and he flies straight at the next waypoint at 160 units a second. A
monster's `waterlevel` is only ever 1 in the engine (id's
`SV_CheckWaterTransition`), so he asks `pointcontents` instead. He wades
(walks) where the water is shallow. Up out of water he rises straight up to a
little above the waypoint and then goes across it (the graph's link from node to
node cuts the shaft's corner); down, he goes across first and then down. He
does not always find a hull-wide hole in a pool's floor (on lq_e1m1, at
160,-944,-232, he hovers over it and stays within the leader's reach, 75 units
above them). `check/terrain.js` runs six cases on lq_e1m1 and lq_e1m3: two
drops, into the slime pit and out of it onto the bank, and down a shaft and
up it.

## What he does not do

Jump, ride a plat or take a teleporter, or open a key door or a door that
opens by shooting. Where the graph has no path for those he does not take them:
when no player sees him he is brought back, and when a player does he waits.
