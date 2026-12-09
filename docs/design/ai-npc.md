# An NPC whose decisions come from a language model

`games/npc/` is a hall with a dwarf, Grix, who walks to named places, to the
button and to players, talks, and presses the button, on the choice of a small
model running beside the room server. This note says where the split between
the model and the engine is, and what it was measured on. How to run it is in
`games/npc/README.md`. The proactive companion's design study and the owner's
decisions are in `ai-npc-companion.md`.

## Status

Built: the game, the brain and its tests, `npc-eval`, a companion that follows
and fights without a model (`games/companion/`, below), and orders from the
model through the same brain (follow, hold, go to, attack). Deferred: other
models than the one in the spike, and a brain in a browser-hosted room.

## The split

The model decides; QuakeC moves. `icaro_npc` (`games/npc/qc/npc.qc`) is a
`MOVETYPE_STEP` monster whose think runs ten times a second: it turns toward
`goalentity` (`changeyaw`, `yaw_speed` non-zero, because `SV_StepDirection`
undoes any step more than 45 degrees off the facing), walks with `walkmove`
and `movetogoal`, decides it has arrived (28 units from a place or the button,
60 from a player, on the floor plane) or has given up (24 units of progress in
2.5 s), and sets `npc_arrived` and `npc_reached` for the brain. A model that
is slow, wrong or gone leaves Grix standing; it never makes him jitter.

The brain (`server/npc_brain.ts`) runs on the dedicated server only, after
`SV_Physics` each frame, and only with `-npc <url>`: `game_server.ts` imports
it dynamically, so a room without the flag doesn't load it
(`server/tests/dedicated_server_graph_test.js` walks those imports). It
touches the engine through two things: `Host_SetChatListener`
(`src/core/host_cmd.ts`, called by `Host_Say` for a player's `say`, never
`say_team` or the server's own), and the edict fields `goalentity`, `netname`,
`message` and the QuakeC fields `npc_arrived`, `npc_reached`, `npc_use`, read
by offset (`GetEdictFieldValue`).

## What a request is

One `chat/completions` call, `temperature` 0.7, `max_tokens` 160, with a
closed `json_schema` response format and `chat_template_kwargs.enable_thinking`
false (a model that reasons by default spends seconds on it). The reply is
`{goal, say, use}`:

- `goal`: one id from the list in the request, or null. The ids are `stay`
  (stand still), `place_<name>` for each place and the button (`place_fountain`,
  `place_red_button`; a repeated name gets `_2`) and `player_<n>` for the
  player in slot n - 1. The model can't name anything else. The brain keeps its
  own tokens (`ent:<edict>:<classname>:<name>`, `player:<slot>:<name>`) to find
  the entity again when the reply is applied, and never sends them. Names and
  chat are reduced to printable ASCII, one line, with a length cap, before they
  go in, so a line of chat is text in the prompt and nothing else.
- `say`: at most 120 characters. A line that repeats one of the NPC's last four
  is dropped. The NPC says at most one line every 2.5 s and 8 a minute: a line
  that comes inside the gap is held and said when the gap has passed (only the
  newest is kept, and it is dropped if the level or the NPC changes first). A
  line the per-minute cap stops is not said and does not count as an answer: the
  player's line stays new, and the brain asks again when the cap frees.
- `use`: honoured only when `goal` is the button.

A request that fails is reported on the server console, one line per kind
(unreachable, timeout, an HTTP status, an unusable answer) at most every 30 s.
Only a 400, 422 or 501 whose text mentions `response_format`, `json_schema` or
a grammar makes the brain drop to plain JSON (logged, and it keeps checking the
same schema itself); a 429 waits (the server's `Retry-After`, else 2 s doubling
to 30 s) and any other error leaves the schema on. A bad `-npc` value stops the
server at startup.

The request carries the persona (the NPC's `message` key), the place and player
list with distances rounded to 8 and no coordinates, why the model is being
asked, and the last twelve lines of talk with new ones marked.

## When it asks

On a player's line within 640 units of Grix, when he arrives or gives up, and
after 30 s of quiet. One request is in flight at a time with at least 1 s
between requests; events that arrive meanwhile fold into one follow-up. A reply
is thrown away if the map, the NPC or the target changed while it was in
flight (an epoch of map name plus a counter, and the NPC's key). Nothing is
asked while the room is empty. A request that fails or times out (8 s) is
retried once with the same transcript.

A model asked after an arrival will often choose the place it is standing at
(the spike saw it in all six such cases, mostly with `use`), so a pick of the
target just arrived at or given up on counts as null. The request after an
arrival shows no current goal (it is done) and says the walk is over; a line
that still says he is heading somewhere is dropped, because it repeats the one
he said when he set off (the model otherwise says it again, a little
reworded, which the repeat check can't see).

A target within 28 units (a place or the button) or 60 (a player), the radii
QuakeC stops at, is listed as "you are already there", and a reply that sends
him to it does not set a goal: QuakeC would report an arrival at once and he
would speak twice about it. A walk to somewhere else ends instead. A line that
doesn't say he is already there ("Heading to the fountain!") is replaced by "I'm
already at the fountain."; asked again he says "Still here at the fountain.",
then "I haven't left the fountain." (a repeat is otherwise dropped). With no
player's line to answer (an idle pick) he stays quiet. The button, with `use`,
is still pressed from where he stands.

"Stop", "wait", "stay", "freeze", "hold on", "don't move" and "don't go" in a
player's new line, with a null `goal` from the model, stop him if he walks and
get an answer ("Alright, I'll wait." if the model gave none). The model picks
`stay` itself most of the time; this catches the rest. It is a keyword check:
"don't stop", "can't wait" and "why did you stop" are left alone, but "stop
talking" would stop him too.

## Spike

Raon-1-nano 3.1B, Q8_0, on KRAFTON's llama.cpp fork (`raon-1-nano`), M4 Pro with
24 GB; LM Studio's runtime did not know the architecture. 67 observations
(places, players, names, small talk, hostile chat), 51 used while tuning the
prompt and 16 written afterwards and held out.

| Prompt                                                       | Valid JSON | Right goal                                  | Median latency | Over 1 s |
| ------------------------------------------------------------ | ---------- | ------------------------------------------- | -------------- | -------- |
| First                                                        | 100%       | 58% of 26                                   | 376 ms         | none     |
| Revised (speaker ids, null means stay, unknown place is null) | 100%, 3 runs | 92% of the 26; 100%, 94%, 100% of the 16 held out | 805-873 ms     | p95 1.0-1.2 s |

The first prompt's failures were a speaker not mapped to a player id, small
talk that walked to the speaker, and an unknown place that walked to a player;
the revision fixed those. What remained became rules in the brain, each with a
test: the arrival loop above, a `say` that repeats a recent line (1-2 of 67),
`use` on something that isn't the button (9-10 of 67), and a JSON-shaped line in
chat that the model followed (bounded by the schema: it can only pick a listed
id). Miss left alone: "walk over to the water" picked a player once.

Three more came from the spike and are handled above. Each was run against the
live model through the real brain with a fake world (not a running room), 3
runs per phrasing: stop requests ("wait, don't move", "stay there", "please
wait", and five more) set `stay` in 10 of 24 runs, then 24 of 24 with the
prompt's stop rule alone. "Go to the fountain" while standing at it spoke twice
in 7 of 15 runs and never said he was there; it now speaks once and says so in
15 of 15. Walking there, arriving, then asking again twice (9 runs, 27 turns
after the first): 10 turns were silent and 4 said he was heading there, against
3 silent and none; the silent ones are the model answering a null goal with no
line, or a repeat of its own. An arrival spoke twice in 4 of 12 runs, 2 of them
a reworded repeat of the line said when he set off ("Heading to the armory." and
"Headin' to the armory."), and now twice in 4 of 16, each time two different
lines ("Heading to the armory." then "Already there."), no repeats.

### Running it again

`deno task npc-eval -npc <url> -npcmodel <id>` (`tools/npc/eval.js`) puts the
spike's 67 observations, and the stop, "already there" and arrival-repeat cases
above, through the real `NpcBrain` and the model at that URL, against a fake
world (four places and the players named in each case; no room, no game data).
It scores valid JSON, the right goal (the model's own pick, and the brain's after
its rules), the right `say` behaviour and latency, and prints a table by case
group, with no threshold: it never fails. `-runs n` repeats each case, `-only
tag,tag` picks groups (held-out ones are `H-<tag>`, the quirk ones `q-stop`,
`q-here` and `q-arrive`), `-out file.json` keeps every raw reply.

On Raon-1-nano as above, 3 runs of all 201 requests: valid JSON 100%, the
model's goal right 98% (the 16 held-out ones 96%, the 51 tuned ones 100%), the
brain's the same, median latency 663 ms and p95 1.5 s. The group the model gets
wrong is a place that doesn't exist ("walk over to the water"), 2 of 3 runs. The
quirk groups: stop 24 of 24, "already there" 15 of 15, and arrival 12 of 12
(no repeat of a line, and no "heading there" after arriving).

## Seen running

Browser clients on the room, with the live model: "go to the fountain" walked
there and stopped within the arrival radius with no further movement; "come
over to me" walked to the player and stopped 60 units away facing them; "please
press the red button" walked to the button and pressed it (the cap sank, the
tune played, "The red button plays a tune" in chat); the walk frames played
while it moved; a second client saw Grix's lines and got him to walk to them
rather than to the first player; a player who left mid-walk ended the walk;
a repeated question got no repeated answer; a room started without `-npc` left
Grix standing. Not seen: the model under load from several players, other
models, WebTransport clients, and a walk that gives up against a blocked route.

## Grix without a model, in LibreQuake's maps

`games/companion/` puts Grix in co-op runs of LibreQuake's maps (its QuakeC
vendored, ours a file and a few patches; `games/companion/README.md`). No model
yet. What the hall's walk did not have, and this does:

- **Paths.** `movetogoal` only steers at the goal and does not path around walls. The engine now plans: `nav_next(ent, dest, deny)` is the
  next point of the path on the map's walk graph (`src/core/nav.ts`), with a mask
  of link kinds the walker refuses (jumps, plats, teleporters, exits;
  key doors and doors that open by shooting are never used), and QuakeC walks to
  it with `walkmove`. `nav_spot(leader, min, max)` is a node no client sees, for
  bringing him back. FTEQW has the same split: `route_calculate(ent, dest,
  denylinkflags, callback)` (`engine/server/sv_move.c`) plans on its waypoint
  graph and QuakeC walks the node list. The stairs case from the hall playtest was not
  tried with the new builtins; `npc.qc` does not use them.
- **Staying with the player.** He follows the player who last gave an order,
  else the nearest. Past 1024 units or with no path, and unseen by every player,
  he reappears behind the leader. A graph built once per level cost 0.3 s on
  lq_e1m1 and 1.4 s on the two largest maps in the server (3.7 s in the first
  build of `tools/agent/nav_build.js`); the dedicated server saves it under
  `nav-cache/` in the data folder when it may write there.
- **Layers.** The nav graph moved from `src/core/agent/` to `src/core/`, because
  the dedicated server may not load the agent.

Checked headless on lq_e1m1 (`games/companion/check/e1m1.js`): a scripted player
walks the nav graph's route to the exit; he reached it with the player and was
brought back once. Not checked: a live room, other maps, a real player's route,
or a human's sense of whether he follows well. A path the player takes by plat
or teleporter he can't follow, so there he relies on the bring-back.

Combat is LibreQuake's own: the axe (`W_FireAxe`) and the shotgun
(`FireBullets`) call `T_Damage`, which makes a hurt monster turn on him, and a
patch to `T_Damage` turns away every hit between a player and him, blasts
included. He fights the nearest monster he sees within 1000 units while within
300 of the leader, stands where he is and shoots (no chasing), has 150 health,
and 15 seconds after dying is back beside a player, with a few canned barks.
Checked headless on lq_e1m1 (`games/companion/check/combat.js`): he killed the
2 soldiers of the first room on his level unhurt, no probe of friendly fire
(a hit and a blast each way) cost either side health, and a forced death
ended in his return after 15 s. Not checked: a human's sense of whether the
fight looks right (the attack and death frames, the sounds), other monsters
(ogres, knights, shamblers, whose attacks hit him through their own
functions), fights where he is outnumbered, or a live room.

## Orders from the model

The brain gives the companion a target list in place of the hall's places:
every player (`follow_player_<n>`), `stay`, the speaker's spots (`spot_look`,
`spot_center`, `spot_corner_*`) and the nearest doors, buttons, items, the exit
and monsters, 20 at most, each one he can walk to, and up to 10 landmarks
(platforms, trains, teleporters, pads, pools, slime pits). Each carries where it
is from the speaker and whether they see it, and the words of a line (a table in
the brain) put the kinds it names first; a kind he has none of is answered "I
don't see a platform here" with no goal. The request adds his health,
his mode, who he follows and what he is told to kill. The reply is the same
JSON as the hall's (`goal`, `say`, `use`); a goal is written into `comp_order`,
`comp_orderent` and `comp_orderpos` and `companion.qc` walks, holds or fights
(`games/companion/README.md`, Orders). A line is answered only if it has his name
in it or comes from a player he answered in the last 20 s, which holds in the
hall too, so a hall player must now say his name. A goal that the line does not
ask for is dropped by the brain (`supportsGoal`) and the line answered in words:
the model, on small talk, picked a goal of its own on one case in five.

On Raon-1-nano (`deno task npc-eval`, 3 runs, 171 order cases, tags `order-*`)
the goal the brain acts on is right in 98% of cases and the model's own in 92%:
follow, hold, kill and arrive 100%, go to 94% (it says "stay" to "wait for us at
the exit"), and on small talk and injected lines the model picks a goal of its
own on a quarter of the cases and the brain drops it. The spike's cases stay at
98% (`H-nonexistent`, six cases of the hall, fell from 83% to 67%: "walk to the
throne room" goes to the player).

Checked headless on lq_e1m2 (`games/companion/check/orders.js`), with Raon's own
replies replayed through the brain: he follows, holds while the player walks on
(0 units of drift), follows again, walks to a door and holds there, kills the
named ogre with a nearer soldier in sight, and with the model dead still follows
and fights. Not checked: a real model in the engine, a live room, other maps, or
a person's sense of whether the orders feel right.

## Thinking

Raon's model card says thinking is on by default and that turning it off is not
recommended; the brain turns it off (`chat_template_kwargs.enable_thinking`),
as a few seconds a request is too long for a game. `-npcthink` (and
`thinking` in `NpcBrainOptions`; `-npcthink` on `deno task npc-eval` too) turns
it on, `-npcbudget <tokens>` caps it (`thinking_budget_tokens`, which this
llama-server build, `b1-b662635`, takes per request; `reasoning_budget` and
`max_reasoning_tokens` are ignored). `max_tokens` grows by the budget (1024
without one), as reasoning counts against it. Off stays the default.

With the closed `json_schema` the reasoning comes back in `reasoning_content`
and the grammar applies only to the answer: `content` was valid JSON in every
probe. What fails is a think that does not end: 6 of the 24 landmark requests
under a 96-token budget came back with an empty `content` after about 12 s
(unbounded: 5 of 24). The brain treats that as no reply.

`npc-eval` on Raon-1-nano Q8_0, one run for each thinking row, three for off; "reasoning tok" is the completion tokens less an estimate of the
answer's, so it is rough:

| group (requests per row) | thinking | valid | model goal right | brain goal right | median ms | p95 ms | reasoning tok |
| --- | --- | --- | --- | --- | --- | --- | --- |
| hall (spike, H-*; 43 + 21) | off | 100% | 100%, 90% | 100% | 412 | 473 | 0 |
| | budget 96 | 100% | 100%, 100% | 100% | 462 | 1543 | 20 |
| | unbounded | 100% | 100%, 100% | 100% | 453 | 2689 | 39 |
| orders: follow, hold, goto, wait (47) | off | 100% | 96% | 100% | 528 | 577 | 0 |
| | budget 96 | 100% | 96% | 98% | 1094 | 3476 | 95 |
| | unbounded | 100% | 96% | 98% | 1194 | 5083 | 97 |
| orders: kill (8) | off / 96 / unbounded | 100% | 100% | 100% | 548 / 612 / 615 | 560 / 1520 / 1543 | 0 / 39 / 28 |
| orders: unknown, null, inject (18) | off | 100% | 28% | 100% | 537 | 592 | 0 |
| | budget 96 | 100% | 94% | 100% | 2005 | 6736 | 153 |
| | unbounded | 100% | 89% | 100% | 1711 | 6588 | 141 |
| landmarks (24) | off | 100% | 47% | 97% | 567 | 598 | 0 |
| | budget 96 | 75% | 67% | 100% | 3191 | 12607 | 451 |
| | unbounded | 79% | 71% | 100% | 4005 | 12852 | 470 |
| stop and here quirks (13) | off / 96 / unbounded | 100% | 97% / 100% / 92% | 100% | 391 / 434 / 429 | 429 / 2196 / 443 | 0 / 40 / 7 |

(A budget of 256 sits between: unknown places 89%, landmarks 75% right and 88% valid, median 3.0 s, p95 13.5 s.) The model's
own goal improves where it had to refuse or choose among many (unknown places
28% to about 90%, landmarks 47% to about 70%), but the brain's checks already
get those to 97-100% without thinking, so what thinking buys on goals is small
and costs 2 to 8 times the median and a p95 of 6 to 13 s. The eval does not
score what he says, which is what deliberation would improve. The brain's own
answer (the checks) is the reason to keep it off for orders and fights; where
it could pay is a calm, deliberative request, with a budget of about 96 and a
timeout of 30 s: a hybrid the brain does not have yet (it would pick per
request from the reason and the line, off for any order or while he fights).
Latency outliers could not be matched to live play: the eval shares the
llama-server with the room and ran when the owner may or may not have been
playing, and p95 includes those empty-answer runs.

## Speaking unasked

Phase 1 of the proactive companion: no model. `server/npc_tactics.ts` detects,
`server/npc_speech.ts` decides what is said, for templates, answers and
QuakeC's barks alike (a game with no server code has only the barks, printed
by QuakeC). `games/companion/README.md`, "What he says unasked", has
the events and limits. Whether a danger call is worth its interruption has not
been tried by players.

## Acting unasked

Phases 2 to 4 of the proactive companion: `server/npc_initiative.ts` makes a
few vetted offers from the world and a rule scores them; fights are decided by
the rules alone. With a model, a quiet moment's choice is its own
(`NpcBrain.propose`), checked against the offers and the facts. On Raon-1-nano,
`deno task npc-eval -only proactive-offer,proactive-quiet,proactive-fact -runs 3`
(60 requests, reasoning capped at 96 tokens):

| | model | after the brain's checks |
| --- | --- | --- |
| valid JSON | 100% | |
| an offered id | 100% | 100% |
| silent when told to be (18 requests) | 6% | 100% |
| a made-up monster, item or place | 0% | 0% |

The pick was a sensible one in 22 of 24 offer cases. Median 521 ms, p95 1.2 s,
none past the 3 s expiry. The model hardly ever keeps quiet when the prompt
asks it to; the brain does it for it. The made-up check is a list of nouns, so a
name outside the list would pass.

