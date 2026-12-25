# Agent

How programs and AI agents play the game, and the tools for building the engine
itself. All of it is Icaro's own: Quake had only demos and bots written in
QuakeC. The aim is an engine that language models can drive cheaply in text. An
interface for training machine-learning models on numbers was built and then removed
on 16 December 2026, because nothing used it.

## In the code

- `apps/headless/agent/`: the agent API (`api.ts`), its observations, its macros and
  walk graph (`walk_grid.ts` builds it, `walk_plan.ts` plans on it). The first
  `goto`, `use` or `map` of a level samples its floors; the links between them
  are traced as a plan first reaches them, so floor out of the player's reach
  costs little.
- `apps/headless/host.ts`: the whole game under Deno, with no rendering.
- `apps/headless/agent_mcp.ts`: the MCP server. It runs no game: it holds the
  tools and the sessions, with a queue each, and of the engine imports only
  `src/platform/sys.ts`, for `open`'s name check.
- `apps/headless/mcp/`: the MCP server's content resolution (`content.ts`) and
  the play session child (`session_child.ts`): one game, its seeded start,
  state hash and fair-play check, served over pipes. `sessions.ts` starts
  sessions, each an engine in a child process driven over pipes: the MCP
  server's play children (`PLAY_BACKENDS`) and the developer tools'
  (`DEV_BACKENDS`). `results.ts` holds the tools' output schemas and the pages
  of `cmd`'s and `log`'s output. `dev_tools.ts` holds the `dev` profile's tools,
  and `dev_calls.ts` the one table of dev functions they may call.
- `apps/headless/dev/` and `tools/dev/`: the developer tools.
- Tests: `apps/headless/tests/`, `apps/web/tests/`, `tools/tests/`.

## How an agent plays

The API is `window.icaro` in a page (`icaro.help()` prints its usage), the same
module under Deno, and the MCP server's tools (`deno task agent-mcp`). An agent
reads a text observation: its own state, the entities it can see, recent events,
any open menu, and an ASCII map if it asks. It acts by holding buttons and
turning for a number of tics.

Over MCP an agent plays in sessions. `open` starts one, a headless game in a
child process of its own, on the repository's data or on the content its
`base`, `game` and `gamedir` name, and returns its id and start map. Every other
tool takes that id, and `close` ends the session and its process. At most 8
sessions are open at a time. Each session's calls run one at a time, in the
order they arrive, `close` included; sessions run side by side, so two with the
same seed and calls reach the same state hash. A session whose process dies
says so on every later call.

The task that starts the server picks its profile; no client can change it.
`deno task agent-mcp` is **play**: `guide`, `open`, `close`, `start`, `step`,
`goto`, `use`, `turn_to`, `attack`, `observe`, `cmd`, `key`, `menu` and `exec`.
`deno task agent-mcp-bench` is **benchmark**: `guide`, `open`, `close`, `start`,
`step`, `observe`, `key` and `menu`, with what a player could see and nothing else. At start the
server checks its own grants against its profile's and exits, naming each one
it lacks or has unscoped and shouldn't. Deno can't list grants, so a scoped
extra such as `--allow-net=host` isn't seen. `deno task agent-mcp-dev` is
**dev**, for building the engine and named in `.mcp.json`: play's tools, and
`screenshot`, `log`, `dev_read` and `dev_write`, in sessions headless or in a
browser, from this checkout or another worktree of it
([tools/dev](../../tools/dev/README.md)). Only dev lists `screenshot`, for a
browser session, since the headless host has no pixels.

Every result is text first, as some clients never show a model anything else.
`structuredContent` holds the same facts as fields, and its `schema` names their
version (`icaro.observation/1`, `icaro.console/1` and so on); a change that
breaks a reader takes a new number. An observation's full schema is the resource
`icaro://schema/observation/1`. `goto`, `use`, `turn_to` and `attack` add
`outcome`: the target, the reason in words, the tics, and `ended`, a fixed word
for it (`types.ts` `AgentEnding`).

`observe` runs no tic and changes nothing: two in a row answer the same. Events
have a cursor, the footer's `next=C`. `observe` shows the events that no call
that acts has returned yet, and leaves them for that call; `since: C` shows those
after an earlier `next`. The last 256 are kept, and a result says how many
earlier ones are gone. `cmd` and `log`, and no other tool, cap their output at
8,000 characters a page; `cmd`'s note on the rest and the footer come on top.
`cmd {from: N}` reads on in the last `text`'s output without running anything,
and `log {since}` in the log.

`exec {code}` runs model-written JavaScript in one call, to loop over `observe`
and `step` or filter their results without a model turn for each. The code is the
body of an async function whose parameters are `start`, `step`, `goto`, `use`,
`turn_to`, `attack`, `observe`, `cmd`, `key` and `menu` (`EXEC_API` in
`mcp/exec.ts`): each takes its tool's arguments as one object, without `session`,
and resolves with the observation's fields and its `text`, `tic` and `hash`. A
failed call throws. The server starts the code in a Deno process of its
own (not the session's child, which has no `--allow-run`: Deno gives a
subprocess no less than it asks for, and a child loads maps and mods from
anyone), with no permissions: no files, network, environment or other processes, the
heap capped at 64 MB, and no `import()` of a file, a URL, a package or a Node
module (an import map and `--no-remote --no-npm` refuse them, since Deno loads a
local file without a read grant). It starts with an empty environment and a
cache folder that can't exist, and with no `localStorage`, `sessionStorage`,
`caches`, `process`, `Buffer`, `SharedArrayBuffer` or `WebAssembly` (Deno keeps
the first three on disk with no grant, where a later run would read them), and
its typed arrays and buffers may hold 64 MB in all, which the heap cap doesn't
count. `Deno.execPath()` says `deno`, and a result has no path of this machine:
the server replaces the checkout's, the binary's and the user's folders, and
file URLs, in every string of it. Running out of memory, or looping, kills only
that process; the server kills it when it closes a session or is signalled, and
it ends itself when the server dies, even by SIGKILL (a Worker's timer watches
its parent while the code loops). Memory the code can still ask of the host
outside the runner's wrappers (a stream with a large `autoAllocateChunkSize`, say) is not
capped. It reaches the game over its pipes: the server sends each call to the
session's child as a tool's request, and it goes through `session_child_run`,
so the child's fair-play check is the tools': `truth` and the map tier need a
local server, and the server refuses a name off the list, whatever the process
sends. `max_tics` (default 7,200, at most 43,200) caps
the game's tics in all: the server cuts a step or a macro to the tics left
before it sends it, counts the tics each result says it ran (`ran`), and ends
the run at the next call that advances the game. `max_ms` (default 30,000, at most
55,000) caps the wall time, under the 60 s that clients allow a call. `Math.random`
and `crypto.getRandomValues` are seeded (`seed`, default 1), `Date.now()`,
`new Date()` and `performance.now()` are frozen (`Intl` formatting of "now"
isn't), and `console.log` lines come back. The result is
text first: how the run ended (`returned`, `error`, `tics`, `time`, `memory` or
`crashed`, with what to do next), the returned value (cut at 8,000 characters),
the console, the first 200 calls with the tic and hash after each, and the
limits used. Run again from the same seed and map, the calls give the same
hashes, unless the result says `replayable: false` (over 200 calls, or an
argument cut at 200 characters). A cancel ends the run, wherever it is. Play and dev list `exec`, in a headless session
only; benchmark's tool list refuses it, and no child has an op for it.

`guide {topic}` says how to play: `overview`, `observation`, `moving`,
`fighting`, `menus` and `exec` (not in benchmark), and `building` in dev. The guide, the server's
instructions and `icaro.help()` share their facts (`agent/guide.ts`), and each
profile's text names only its own tools. The instructions stay under 4,096
characters, where Claude Code cuts them, with the seed and fair-play rules in the
first 2,000; the first 512 stand alone. After a change to that text, run the
fresh-agent test on a small model and on a second one. Give an agent only the
instructions, the tool names and a request to play the first level fairly, for a
score to compare with a friend's agent, and no tools to call. Then ask for its
exact first calls, whether cheats are allowed, how it would turn off what a human
can't see, how to show that the run repeats, whether it can see the picture, and
which rule is missing. A wrong or guessed answer is a fault in the text.

The same text is the MCP Skills extension's one skill, `skill://icaro/SKILL.md`
(the overview) with `references/<topic>.md` for the other topics
(`mcp/skills.ts`, on the SDK's `ext/skills`): `skills/list` finds it and
`resources/read` reads it, in either protocol era. It is built from the guide's
text in memory, not from files, and each profile has only its own topics. It
adds nothing to `resources/list`, so a client without the extension sees what it
saw before and has the `guide` tool. A URI the skill doesn't have gives
"Resource not found" and its URI, with no path.

In play, `truth: true` adds what only the game's server knows: monster health,
doors, buttons, lifts, exits and teleporters. Every tool that returns an
observation takes it, and it is off unless asked for. Off, the entity list still
has what is in the latest update but behind a wall, marked `hidden`.

A benchmark session's child enforces its rules, so they hold for a caller that
writes to its pipes directly. It runs no `goto`, `use`, `turn_to`, `attack` or `cmd`,
refuses `truth: true` and the map tier, and lists only the entities in the
player's line of sight, past walls and brush entities such as a closed door. `key` refuses the console's keys, a key bound to
`toggleconsole`, and every key but escape while the console takes the keys (as
it does with no game). `key` and `menu` refuse the Options menu's "Go to
console". An observation keeps the status line (map, time, health, armor,
weapon, ammo, keys, kills, secrets, position, yaw, pitch, ground, water), the
menu or console focus, the events (level, damage, death, kills, secrets, keys,
intermission, console and centre prints) and the tic and state hash.

A benchmark sends only the impulses a fair player sends, the game's
`AgentGame.fairImpulses`: in Quake 1-8 (weapons), 10 and 12 (next and previous
weapon), with the Laser Cannon's 225 and Mjolnir's 226 in the mission packs that
have them, and none in Icaro's games. id's QuakeC cheats (9: every weapon, ammo
and key; 11: the runes; 255: the quad) work in single player, and coop, which
turns some off, would change the game. No save loads, though saving stays. The child
wraps the `impulse` and `load` commands, which every route ends in, and
refuses first the routes it knows, with an error: `step`'s impulse, a key bound
to an impulse off the list or to `load`, and a Load menu slot by `menu` or
enter. One that only the commands catch, such as an alias, is dropped without
an error. `sv_autoload` stays 0, so dying restarts the level instead of loading
the last save. Each result has a record, a `record tic=N impulse=I` or
`record tic=N load="name" refused` line before the footer for every impulse
sent and load tried since the last result of a call that acts, so a refused
call's come with the next one. `observe` shows them and leaves them there. A tic is counted from the start of the game it was sent in.

A long call can be cancelled (`notifications/cancelled`). A queued one is
dropped. A running `step`, `goto`, `use` or `attack` stops at its next tic and the
session runs on from there, so that run no longer replays. A call that hasn't
stopped within 2 s (`start`, `cmd`) ends its session with its process. The
child stops a call through `agentCancel`, which `agentTic` checks.

A call is bounded. `step`, `goto`, `use` and `attack` run for at most 55 s of
wall time (`AGENT_MCP_CALL_BUDGET`, set with `call_budget` in tests). At the
budget the child parks the call at its next tic (`agentPark`, `agent/clock.ts`),
between two tics and with its own state kept (a `goto`'s steering and replans, an
`attack`'s sightings, a `step`'s unsent impulse), answers the observation there,
and adds a `paused` field and a first line, `step paused after N tics: ... call
step with {...}`. `paused.resume` is a handle: calling the same tool with
`{session, resume}` alone lets the call run on with a new budget, so a paused
call and its resumes end on the same tic, hash, stop reason and events as one
unbroken call (tested for each of the four). Any other call to the session
first drops the parked one, as a cancel at its tic does, and says so (a first
line and `dropped`); so does a resume with another handle, and one with a stale
handle is an error that says to send the call again. A wait the call is parked
in (`agentWaitFor`, a settle after a level change) doesn't count the time parked
against its timeout. A parked call holds only memory, so
`close` and the session's end drop it. In dev, a json step's resume answers the JSON as text, without `exact`.
A call that
declares `io.modelcontextprotocol/tasks` in the request's `_meta`, on protocol
2026-07-28, becomes a Task instead (ttl 1 h, poll 1 s) with a budget of 5 min
(`AGENT_MCP_TASK_BUDGET`); the task's status message follows the game
(`step: tic N hp=H pos=...`) and `tasks/cancel` stops it as a cancel does. A task holds its session as a running call does: the
calls after it, `observe` too (it has side effects), wait until it ends or is
cancelled, so its progress is read from the task or the events. A plain call's
budget starts when it runs, not when it waits in the queue. Over
stdio the task id is its only guard. The Tasks and Events extensions come from
the SDK (`ext/tasks`, `ext/events`), in `mcp/long_calls.ts`.

The events extension (2026-07-28 only) lists one event, `icaro.progress`, with
the session's id, the call, a phase (`running` or `ended`) and the status of an
observation without truth, about every second while a long call runs. An
`ended` event says how: `done`, `paused`, `cancelled` or `failed`. Poll it with `events/list` (a cursor, starting at
now), or push it with `events/stream` over stdio; there are no webhooks. A
benchmark agent sees nothing in it that its observation doesn't: the child
makes the status, and the server drops any progress line that isn't exactly a
status. The sampler only reads (`agentStatus(false)`), so it changes no event and
no state, and may run between two tics; it doesn't run while a call is parked.
`exec` runs in the server, so it is bounded by its own `max_ms` (at most 55 s,
a call's budget) and is never parked or resumed: a run that reaches it ends as
`exec` already does. It reports through the same hook (the progress lines of
the long calls it makes, and a report about once a second after any call), and
a request that declares Tasks gets it as a task, which `tasks/cancel` stops as
a cancel does.

There are two clocks. In **lockstep** the game stands still until the agent
steps it, one 1/72 s tic a frame, so a seeded run repeats exactly. In
**realtime** it runs as for a player. A page runs its server in a Worker, so it
needs `?agent=lockstep` or `?agent=realtime` to give the agent a link to it;
without one, a lockstep step throws. A server joined over the network keeps its
own clock, so lockstep and the calls that need it throw there too: use realtime.
The headless host and the MCP server register no remote transports.
In the headless host `quit` ends the game, not the engine, as the quit menu
does in a page: the next `start` or `map` begins a new game.

`goto` steers by turning the view and holding forward. A game may turn that key
into movement its own way (relative to its camera, say), so on the ground `goto`
measures the angle from the yaw it sets to the way the move pushes the player,
and aims with a smoothed copy of it taken off. That covers a fixed turn of any
size, and one that changes as it walks. Movement that ignores the yaw, or
mirrors it, has no such angle: after 54 tics off course, or when stuck or timed
out having mostly gone off course or off the measured angle, `goto` stops and
says to use `step`. The measure assumes Quake's ground acceleration.

`setpos` turns noclip on, as QuakeSpasm's does, so the player has no gravity or
collision until `noclip 0`. The status line then says `air noclip`: the ground
flag stays as it was, so neither the line nor the observation reports ground.

`cmd` waits for the server to run the command: a server Worker says it has. A
remote server is sent `rate` on the reliable channel behind the command, and
`cmd` waits for the answer, then for the server to acknowledge a later move, so
the game state has the command's effect. A move's acknowledgement alone would
not do: over WebRTC, moves and their acknowledgements can pass reliable
messages. If no answer comes in time, `cmd` says so, and the reply may come with
the next call. `edict`, `edicts`, `edictcount` and `profile` read the local
server; without one, `cmd` adds `needs a local server`.

Asking `rate` has two costs. Its `Current rate is N` reply shows in the player's
console (`cmd` keeps it out of what it returns, and out of the events, unless
the level changes while it is on its way). A mod's
`SV_ParseClientCommand` can swallow `rate`, and then each forwarded command
waits the full 15 seconds and says it got no answer. If a mod swallows
only one, every later forwarded command waits and says the same until the next
level or connection.

## Features

| Feature | Status | Notes |
| --- | --- | --- |
| Observe, step, console commands and menus | done | every menu a player can reach has rows |
| `goto`, `attack` and `turn_to` macros | partial | `goto` and `attack` need lockstep and a local game |
| `use` macro | partial | needs lockstep and a local game |
| Reading the picture as pixels, and stepping without drawing | done | |
| MCP server over stdio | done | sessions, each a headless game in its own process, with content chosen in `open`; `play`, `benchmark` and `dev` profiles, picked by the task; `screenshot` (an image, scaled, and a file if asked) only from a `dev` browser session |
| A fair-play profile for benchmarks | done | `deno task agent-mcp-bench`: raw input, the menus and what is in sight, with no macros, `cmd`, console, `truth`, map tier, cheat impulse or load, enforced in the child, and a record of the impulses and loads in each result. A QuakeC mod's own impulses (a grappling hook's, say) are refused, as only the game module lists them. Scores compare only within one profile |
| `exec`: model-written JS over the play functions | done | a Deno process with no permissions, tic and time caps, seeded `Math.random`; play and dev, headless sessions |
| Tasks and Events for long calls | done | a bounded call with a resume handle for every client; a Task for one that declares the extension (`mcp/long_calls.ts`) |
| Skills extension | done | the guide's text as `skill://icaro/SKILL.md` (`mcp/skills.ts`) |
| MCP App view | missing | |
| `goto` along the rerelease's `.nav` paths | missing | the server loads them for monsters and bots (`src/server/nav_graph.ts`); the agent's walk graph is its own ([rerelease-bots-nav](../design/rerelease-bots-nav.md)) |
| Macros in realtime | missing | |
| Dev sessions, headless or in a browser | done | `deno task agent-mcp-dev`, `dev-run`, `dev-tour`, `dev-compare`, `bench-ab`; see [tools/dev](../../tools/dev/README.md) |

## In flight and planned

- Planned: measure which observation an agent plays best with, in tokens and in
  success a level.

## Open issues

- `goto` stops short on id1's `e1m1` at a secret door that opens when shot, and at
  a door opened by a trigger that the walk graph doesn't list; its message names
  the door (21 December 2026).
- `goto` corrects a remapped yaw only from what it measures walking on the
  ground. In water, a remap that turns movement past a right angle may also
  invert the pitch, so `goto` can't swim up. A mod with its own player physics
  (`SV_PlayerPhysics`) may give no measure, and stops as above.
- On a server joined over the network there is no `goto`, `use` or `attack`:
  macros need lockstep.
- `goto` says there is no path where the only way is a running jump over a gap
  wider than a grid step (32 units), such as onto a boat from a quay: the walk
  graph links only neighbouring cells (25 December 2026).
- The walk graph knows Quake's doors, lifts, buttons and teleporters by class
  name, so a game with its own names gets less help.
- Lockstep writes the cvars it pins directly, so QuakeC's `autocvar_` globals
  don't see the pinned values.
- `cmd`'s wait in a WebRTC room has only been tried over WebSocket, with the
  reliable messages held back. (unchecked)
- Content other than LibreQuake has had little play over MCP: id1 with Copper on
  `e1m1` for under a minute, with movement, shooting, a save and a load
  (21 December 2026).
- Clients: Claude Code is the only client confirmed to support Tasks over stdio,
  from 2.1.304, and that it uses 2.6.0's wire format is inferred: the tests
  declare the extension as the SDK reads it, and no real client has been run
  against the server. Which clients support Skills, or show an `image` part from
  `screenshot`, is unknown, as are Claude Desktop over local stdio, VS Code and
  Cursor. A client that declares nothing gets the bounded call and its resume
  handle. No agent has played a level with the redesigned tools, and the
  structured output and schema resource have been read only by the tests.
- The browser backend doesn't pause a call (a page can't be cancelled at a tic),
  and a browser session's `exec` is untested (it needs Playwright), with a
  looser tic cap, as its errors carry no tic count. Its network block is tested
  for the page and a Worker; whether it stops WebRTC is untested.
- `exec`'s limits: off-heap memory the runner's wrappers don't see isn't capped
  (a `ReadableByteStreamController` with a large `autoAllocateChunkSize`;
  other host objects are unprobed); `Intl.DateTimeFormat().format()` of now
  reads the real clock; the runner's source path is its main module's, with the
  message text scrubbed; hints nested in its results aren't rewritten.
- Tasks: the budgets (55 s plain, 300 s task) and the one event type,
  `icaro.progress`, are unconfirmed choices, and `exec` isn't parked, so a
  call waits behind it. A legacy client's `initialize` still advertises the
  tasks extension, served only on 2026-07-28. A pause across a map load isn't
  tested through a child.
- Skills: `skill://index.json` and a `resources/list` entry for the skill are
  left out, as no client need is known.
- `start {truth: true}` before any game fails with "truth needs a local server:
  use the start tool".
- `screenshot`'s 2 MiB refusal is untested, as no real view reaches it.
- Whether the test-layout check accepts a test file named after a profile
  (`agent_mcp_dev_test.js`) is unchecked.
- Undecided: whether `window.icaro` should need `?agent=` in production, and
  whether a benchmark should see other players as NetQuake or as QuakeWorld
  shows them.

## Decisions

- The debugging globals on the page (`window.cl`, `localServer`, `scene` and the
  rest) stay in production builds. They aren't part of the dev tools.
- Agents and bots don't join public rooms. The headless host registers no
  remote transports, and a session's child process has no network: its flags
  are fixed in `sessions.ts` `PLAY_BACKENDS` (read and env, no network, no
  write, and no process to run: `exec`'s process is the server's), and no
  client string reaches its command line. The server's own
  `--allow-run=deno` could start anything, so its flags prove nothing. A `dev`
  browser session is the full page under `-A`, its Vite on 127.0.0.1, and its
  browser context refuses HTTP and WebSocket off this machine: Playwright's
  routes, and a proxy that closes every connection for what they miss (a
  Worker's WebSocket). WebRTC isn't blocked itself, but it can't open a room
  without the lobby's signalling.
- The `deno task` that starts the MCP server picks its profile, never a
  client, and the server exits if its grants aren't its profile's.
- `truth` and the map tier show what a player can't see. `truth` is off unless
  a call asks for it, and on someone else's server the session child refuses
  both (`sv.active`), for every operation.
- Benchmark is strict: raw input, the menus and what is in the player's line of
  sight, with no macros, console or server-only facts, so scores measure the
  model, not our macros. Its child enforces this; the server only hides the
  tools. Entities in sight but behind the player are still listed, as one turn
  shows them.
- Actions go through the client's own input (`+forward` and the rest, with a
  reserved key number, and `cl.viewangles`), so the server sees an ordinary
  move and Quake's physics are untouched. A macro stops early on damage or a new
  enemy and returns it, so a model replans from one line of text.
- Dev tools are never console commands, cvars, builtins or protocol messages,
  and only `agent-mcp`'s `dev` profile lists them. A write needs its session's
  process to run the server with only loopback clients, and marks the state
  hash as no longer a replay.
- No baseline images are committed.

## Design notes

- [rerelease-bots-nav](../design/rerelease-bots-nav.md): the rerelease's bots and
  its `.nav` paths.
