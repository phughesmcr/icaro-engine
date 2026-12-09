# The companion game

Grix as a co-op companion in LibreQuake's maps: a QuakeC game made of
LibreQuake's own QuakeC plus `qc/companion.qc`. He spawns beside the first
player to enter each map, follows the player who last gave him an order (else
the nearest), opens doors and presses buttons on the way, and when he is lost
or far behind with nobody watching he reappears behind the leader. He fights
what he sees (below). With a model (`-npc <url>`, `server/npc_brain.ts`) he
also takes orders from what players say to him (Orders, below).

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
| `check/orders.js`          | The headless orders check: the real brain in the engine, with a stand-in model, obeying what a player types            |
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
beside the player. After a kill, below 50 health and on his return he barks a
canned line (`comp_bark`, no model). Where the server's NPC code runs, it words
and says it ("What he says unasked", below); elsewhere, as in a browser-hosted
or single-player game, QuakeC prints it, one every 8 seconds at most. The
server claims the barks by keeping `comp_voiced` 2 seconds ahead of the clock,
so the claim lapses by itself if it stops.

## Orders

The brain (`server/npc_brain.ts`, with `server/npc_companion.ts` for what a
companion is offered) writes an order into three fields of him and `companion.qc`
carries it out: `comp_order` (1 follow, 2 hold, 3 go to, 4 attack),
`comp_orderent` and `comp_orderpos`. His modes are FOLLOW (the default), HOLD
(he stands where he is and fights from there) and GOTO (he walks to a place,
presses a button or opens the door he is at, and then holds it). An attack
order is a target he fights before anything else he sees. When an order ends
(he is there, or gave up after a minute, or has no way) the brain is told with
`npc_arrived` and he says so. His death ends his orders: he is back following.

What a model can pick, as ids in the request: `follow_player_<n>`, `stay`,
`spot_look` (where the speaker looks), `spot_center` and `spot_corner_*` (of
the speaker's room), `door_<n>`, `button_<n>`, `item_<n>`, `exit` and
`monster_<n>`, and landmarks: `plat_<n>` (a platform or lift), `train_<n>`,
`teleport_<n>`, `push_<n>` (a jump pad), `water_<n>` (a pool) and `slime_<n>`
(a pit of slime). The 20 nearest of the last five, and every player and spot, are
offered, and up to 10 landmarks, two of a kind (four of a kind the line names); one he cannot walk to (the nearest node he can reach is used: the node
nearest a door is often on the door) is not. The request also says his health,
his mode, who he follows and what he is told to kill.

Only a line meant for him is answered: it has his name in it, or it is from a
player he answered in the last 20 seconds. This holds for the hall's NPC too.
A companion hears every player on the map; the hall's NPC, only those within
640 units. "Wait for us at the exit", "meet me at the door" and "wait in the middle of
the room" are orders to go there and hold it, not to stay: the model often says
`stay` to them, so the brain finds the place the line names (`waitPlace`) and
sends him there; "wait", "wait here" and "wait, don't move" stay. A place he
does not have ("walk to the throne room", "wait at the lighthouse") sends him
nowhere, and he says so and names up to two he knows. The hall's NPC is never
sent to a player for a place.
Each door, button, exit and landmark carries where it is from the speaker
("ahead of you", "on your left", "behind you", "above you") and whether their
eye sees it; a door says its key ("silver key door"). A pool or pit is a node
of the walk graph he can swim to, and he goes to its bottom, where his dive
works (a surface node at the edge of a pit can be one his walk stalls at). A
lift, train, teleporter or pad is somewhere he waits beside, on the floor: his
walk refuses what rides or teleports. The words a player uses for each kind
are a table in the brain (`KIND_WORDS`: lift, elevator and platform; portal,
slipgate and teleporter; pool, pond and water; slime and acid; and the
rest); a line that names a kind puts that kind first in the list, the ones the
speaker sees before the others, and keeps them from being cut off. The model
still chooses; if it picks something else, or nothing, for a line that asks
him to go to a kind he has, he goes to the first of it. A kind he has none of
("go to the platform" where there is none) is answered "I don't see a platform
here" with no goal, and lava is never a place: "I'm not going near lava". A
name no kind has ("the throne room") is the answer above. Ledges, stairs
and secret doors are not offered: a secret door has the classname of any door.
`check/landmarks.js` checks the platform and the pit on lq_e1m1.
A goal the model picks that the line does not ask for (a goal on
small talk, a monster the line does not name) is dropped and the line is
answered in words only (`supportsGoal`), as is a dead or slow model's silence:
he keeps following and fighting without one.

`deno task npc-eval` has the order cases (tags `order-*`) and
`check/orders.js` runs the brain in the engine: with the stand-in model it
asserts that he follows, holds while the player walks on, follows again,
walks to a door and holds there, kills the ogre the player names with a nearer
soldier in sight, and, with the model dead, still follows and fights. With
`build/orders_replies.json` (a model's replies to `build/orders_requests.json`,
which the check writes) it replays a real one.

## What he says unasked

`server/npc_tactics.ts` looks at the squad and the monsters four times a second
and says what a squad mate would, with no model: the server loads it for any
progs.dat with `comp_bark_id`, with or without `-npc`.

| When | He says | Kind |
| --- | --- | --- |
| a class of monster is first in sight of a player or him, once a map | "Ogre on your left! Careful." | danger |
| an awake monster is behind a player, within 700 and over 100 degrees off its view | "Behind you!" | danger |
| a player drops below 35 health, and below 15; again after 60 | "You're hurt. Find health." | danger |
| the weapon held is under a fifth of its ammo's cap, until a pickup, 90 s apart | "You're low on shells." | status |
| 3 s with nothing awake within 800, after 2 kills | "Clear." | status |
| a secret is found | "Secret!" | status |
| a player gets a key, once each | "Got the silver key. Good." | status |
| a player or he can see the way out, within 800, once a map | "Exit's here. 3 still alive." | status |
| one kill in three, his own health below 50, his return | "Got one!" | status |

Every line has three forms or more (`LINES`, `server/npc_speech.ts`), and all
he says, the model's answers too, passes one arbiter: 8 lines a minute and 2.5
s apart at most; of the unasked ones 4 a minute (one kept for a danger call;
what he says he is setting about counts only against the other three) and 6 s
apart, give or take a fifth, the highest priority first. A danger call waits
only on the last danger call, "Behind you!" not even on that, and he has said
what there is to warn of before he chooses a move. `npc_chatter` 0 leaves the
danger calls only, 1 (the default) all of it (`-npcchatter` on the server).
"Quiet" or "shut up" from any player does what 0 does for 5 minutes; "talk to
me" lifts it. Answers to a player are neither counted as unasked nor muted. A
status line waits for the budget (up to 20 to 45 s) before it is given up. A
player's line that is not to him reaches the model marked "(not to you)".

`check/proactive.js` walks lq_e1m1 and lq_e1m2 to their first monsters, hurts
the player, floods him with events and says "quiet", with a model that never
answers. `check/barks.js` sees QuakeC print a bark with no server code, leave
it to the arbiter once attached, and print it again once that stops.

## What he does unasked

He is always about something, with a reason (`server/npc_initiative.ts`;
what he sees and can reach is `server/npc_survey.ts`). In a quiet moment he
weighs what there is about every 3 s, and at once when a player is newly hurt
or short of ammo:

| He | When |
| --- | --- |
| fetches health, ammo or a key and gives it to the player | one is under 65 health, short of ammo, or nobody has the key; he or a player has seen the item |
| opens a door nobody has been through, and looks in | a touch door seen, not locked, shot or switched |
| gets the double shotgun, and uses it | he has seen one |
| presses a button | he has seen one |
| leads to the exit, waiting for a player who falls behind | 70% of the monsters are dead, or the players have stood 8 s |
| scouts a place none of them has been | the players have stood 5 s; he comes back when they move on |

In a fight a rule picks at once: take cover out of the monsters' sight (under
60 health), fall back to the player (under 40, no cover), stay on a player under
35, go round the side of a ranged monster, shoot what the player is aiming at,
or bring health to a player near death. He says what he is setting about, and
answers "what are you doing?". What he says he is setting about is ordinary
talk: a warning goes first, hushing him silences it, and it takes nothing from
the warnings' budget. In a fight, or fetching for someone hurt, he says it
straight after the warning without waiting for the usual gap.

An order comes before all of it: "follow me" for 60 s, "go to" and "kill" until
done, "hold" until released ("come on", "carry on"). A suggestion a player
turns down ("no", "leave it") is not made again on that map. He starts nothing
that can wait while every player is more than 800 units away, and gives it up
at that distance (400 while they are on the move, unless it is for one of
them). `npc_initiative` 0 turns it
all off.

With `-npc`, the model makes the quiet-moment choice (`NpcBrain.propose`): it
gets what is so, the offers and nothing else, and answers with one offer and a
line. An offer it was not given, an answer after 3 s or no answer leaves the
rule's pick; a line naming a monster, item or place that is not in the facts
is replaced by the stock one, and so is any line while he is hushed or has just
spoken. These requests let the model reason (`-npcbudget`, 96 tokens by
default), come at most every 10 s, and are called off when a player speaks to
him. Fights, orders and a player near death never wait for it.

`check/initiative.js` (the `-DCOMPANION_STATS` build) sees on lq_e1m1 and
lq_e1m2 that he opens a door, brings health, gets out of sight, leads the way
and holds when told, and counts how often he is brought back while a player
walks to the exit, with this on and off.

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
above them). `check/terrain.js` runs seven cases on lq_e1m1 and lq_e1m3: two
drops, into the slime pit and out of it onto the bank, down a shaft and
up it, and a swimmer with no way to a player nobody sees, whom the catch-up
brings (9 times in 20 s: the player has no walking way to him). A swimmer a
player sees is left to swim: the catch-up is for when nobody sees him.

## What he does not do

Jump, ride a plat or take a teleporter, or open a key door or a door that
opens by shooting. Of the items he takes up only what he is fetching and the
double shotgun. Where the graph has no path for those he does not take them:
when no player sees him he is brought back, and when a player does he waits.
