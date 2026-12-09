# The npc game

A hall with a dwarf in it, Grix, whose decisions come from a small language
model running on your machine: where to walk (a named place, the button, or
you), what to say, and whether to press the button when it gets there. The model
only chooses. QuakeC does all the walking, turning and arriving, ten times a
second, so a slow or silent model never makes Grix stutter, only slow to answer.
The design and what it was measured on are in `docs/design/ai-npc.md`.

Started from `templates/game` (`templates/game/README.md` says how the template works).
QuakeC is GPL-2.0-or-later, as `base/qc/` is.

| File               | What it holds                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `qc/progs.src`     | The compile order: the base's `base/qc/` files, then `game.qc` and `npc.qc`                                      |
| `qc/game.qc`       | The builtins the game declares, and `light` (the map compiler's, removed once the map is lit)                    |
| `qc/npc.qc`        | `icaro_npc` (walks, turns, arrives, gives up), `info_npc_place` (a named spot) and `npc_button` (a wall button)  |
| `gen/assets.js`    | Writes `progs/npc.mdl` (the dwarf, with a walk cycle), `progs/button.mdl` and `sound/npc/tune.wav`               |
| `maps/npc_hall.map` | The hall: a fountain, an armory alcove, a staircase up to a tower, and the red button on the north wall         |
| `.gitignore`       | Keeps `build/` and the map compiler's output out of git                                                          |

## Run it

You need a model server that speaks the OpenAI API (`/v1/chat/completions`
with `json_schema` responses): llama.cpp's `llama-server`, LM Studio, or any
other. The brain asks it for one JSON object per decision and turns the
model's "thinking" off with `chat_template_kwargs`, so any small instruct model
works; one that reasons by default must honour that flag or it is too slow.
Grix was tuned on KRAFTON's Raon-1-nano (3.1B, Q8_0), which runs on their
llama.cpp fork (`raon-1-nano` branch) and, at the time of writing, not on
LM Studio's own runtime:

```bash
llama-server -m raon-1-nano-Q8_0.gguf --host 127.0.0.1 --port 8080 -c 8192 -ngl 99 --alias raon-nano --jinja
```

Build the game (FTEQCC and ericw-tools as in `templates/game`; `deno task wad`
and `deno task base-build` once first, and again after updating Icaro). From
the repository root:

```bash
deno task wad
```

```bash
deno task base-build
```

```bash
mkdir -p games/npc/build/maps
```

```bash
(cd games/npc/qc && fteqcc -Tid -O1)
```

```bash
qbsp -wadpath ~/.quake/icaro games/npc/maps/npc_hall.map
```

```bash
light games/npc/maps/npc_hall.bsp
```

```bash
cp games/npc/maps/npc_hall.bsp games/npc/build/maps/
```

```bash
deno run --allow-write=games/npc/build games/npc/gen/assets.js games/npc/build
```

```bash
deno task pak games/npc/build ~/.quake/icaro/npc/pak0.pak
```

Start the room (`server/cert.pem` and `server/key.pem` as in `server/README.md`)
and the client:

```bash
deno task npc
```

```bash
deno task serve
```

Open `http://127.0.0.1:8137/?base=icaro&game=npc`, press Play, and in the
console `connect ws://127.0.0.1:4433`. Then talk with the `say` command:
"go to the fountain", "come here", "press the red button", "who are you?". The
room says "Grix: ..." in chat; nothing is shown for a decision to stay put.
If Grix never answers, the server console says why (the model server is down,
slow, or refuses the request); each kind of failure is printed at most every 30
seconds.

`deno task npc` points at `http://127.0.0.1:8080/v1`. To use another server or
model id, append `-npc <url>` and `-npcmodel <id>` (the later flag wins). `-npcthink` (with `-npcbudget <tokens>`) lets the model reason first: slower, off by default (`docs/design/ai-npc.md`, Thinking). A room
started without `-npc` runs the QuakeC alone: Grix stands where he is, and the
brain's code is not even loaded.

The brain runs in the dedicated server (`deno task npc`), not in a
browser-hosted room: a page cannot ask a model server on your machine without
CORS and CSP exceptions the engine doesn't make, and the room's host would be
the one to decide for everyone. A room hosted in a tab has no brain (`-npc` is a flag of `game_server.ts`), so
Grix would stand where he is; that case was not tried. Every player in the room sees the same Grix and the same
chat; the brain answers whoever speaks within 640 units of him and says his
name (or spoke to him in the last 20 seconds).

## What the brain sees and may do

Each request lists the places and players by id (`stay`, `place_fountain`,
`player_1`, ...) with distances rounded to 8 units, the last twelve lines of
talk, and Grix's persona (the entity's `message` key, which the map can set).
The reply must fit a closed schema: one goal id from that list or null, a `say`
of at most 120 characters or null, and `use`. Anything else is dropped. Chat is
untrusted: players' names and words are cleaned, and nothing a player types can
name a target that wasn't in the list. The brain asks when someone speaks,
when Grix arrives or gives up, and after 30 seconds of quiet; one request at a
time, with at least a second between them, and never into an empty room.

To score a model against the brain without a room or a game, run
`deno task npc-eval -npc <url> -npcmodel <id>` (`docs/design/ai-npc.md`, "Running
it again").

## Make it yours

The map's `info_npc_place` entities (`netname` is the name the model sees,
`message` says what the place is) and `icaro_npc`'s `message` (the persona) are
all the model is told. Add places, move the button, or give Grix another
character in the map; no code changes.
