# An NPC whose decisions come from a language model

`games/npc/` is a hall with a dwarf, Grix, who walks to named places, to the
button and to players, talks, and presses the button, on the choice of a small
model running beside the room server. This note says where the split between
the model and the engine is, and what it was measured on. How to run it is in
`games/npc/README.md`.

## Status

Built: the game, the brain and its tests. Deferred: other models than the one
in the spike, pathfinding beyond what `movetogoal` does, and a brain in a
browser-hosted room.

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
target just arrived at or given up on counts as null.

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
id). Misses left alone: "walk over to the water" picked a player once, and
"wait, don't move" gave null rather than stopping Grix.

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
