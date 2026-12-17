# TrenchBroom

[TrenchBroom](https://trenchbroom.github.io/) is the recommended editor for
Icaro maps, with [ericw-tools](https://github.com/ericwa/ericw-tools) to compile
them. `content/trenchbroom/Icaro/` is its game configuration: a starter room,
the base game's entities (`Icaro.fgd`) and two compile profiles.

## Set up

1. Write Icaro's paks and its textures into the data folder (`~/.quake`, or
   `$ICARO_DATA`):

   ```bash
   deno task base-build && deno task wad
   ```

2. Copy `content/trenchbroom/Icaro/` into the `games` folder of TrenchBroom's
   user data, and restart TrenchBroom:

   | System | Folder |
   | --- | --- |
   | macOS | `~/Library/Application Support/TrenchBroom/games/` |
   | Windows | `%APPDATA%\TrenchBroom\games\` |
   | Linux | `~/.TrenchBroom/games/` |

3. In TrenchBroom's preferences, under Games, choose Icaro. Set its game path to
   `<data folder>/icaro`, and the paths of `qbsp`, `vis` and `light`.

## Make a map

1. Create a map for the game Icaro and save it as
   `<data folder>/icaro/<game>/maps/<map>.map`. `<game>` is your game's folder;
   the compiled map is written beside the `.map`, where the dev server finds it.
2. Run > Compile Map: **Quick** while you work, **Full** (adds `vis` and smoother
   light) before you share it. A leak doesn't stop the compile, so look for
   `LEAK` in its output.
3. Run `deno task serve` and open
   `http://127.0.0.1:8137/?base=icaro&game=<game>&map=<map>`. After each compile,
   reload the page.

`<game>/maps/*.bsp` hides a map of the same name in the game's paks.

## Entities

The entity browser's descriptions say what each does. They are Quake's, with
Quake's keys, so a Quake mapping guide applies, but for weapons, monsters, keys
and id's items, which the base has none of (what else differs:
[the base's QuakeC](../../content/base/qc/README.md#the-map-entities)).

- `target` fires every entity whose `targetname` is the same, after `delay`
  seconds; `killtarget` removes them.
- `func_door`: build it shut; it slides along `angle` by its size less `lip`. Give it
  a `lip` smaller than its frame is thick, so that its end is inside the frame when it
  is open: two faces in one place flicker.
  Give it a `targetname` to open it with a button or a trigger instead of by
  coming near.
- `func_plat`: build it at the top, at the height of the floor it leads to. Its light
  is worked out there too, so it can look wrong at the bottom. A lamp near it with
  `delay` 3, which doesn't fade with distance, lights both alike.
- `func_pad`: Icaro's own. A brush that players stand on, such as a slab 8 high with
  the `+0icaro_button` texture on top, which then lights up. Pads with the same
  `target` count together: with 2 (`count`) players on them they fire it, and a
  `func_door` of that name stays open until they leave, and then for its `wait`. One who
  plays alone needs only themselves, so allow them the time to reach the door. Stepping
  or jumping off and on fires the `target` again, and every pad needs one. Don't
  make a door toggle, or fire it through a relay, if it has to be held open.
- `func_train`: place a `path_corner` at each stop and chain them with `target`.
  The train's lowest corner (least x, y and z) goes to each, so it can be built
  anywhere. Give the last one the first as its `target` to go round, or a `wait`
  of -1 to stay.
- A `light` with a `targetname` goes on or off when fired. All lights of one name
  switch together, and `light` allows 32 names in a map.
- Doors and trains are silent until you set `sounds` to 1.
- `trigger_push` moves a player at ten times its `speed`. With an `angle` of -1 and
  a `speed` of 50 it is a jump pad, about 150 units high, but it stops a player who was
  running. To throw them onto a ledge, tilt it with `angles`: `-60 0 0` is up and east.
  A `speed` under 19 doesn't lift a player off the floor.
- Give a trigger's brush the `trigger` texture. It isn't drawn in the game.
- `trigger_teleport`: its `target` is the `targetname` of an
  `info_teleport_destination`. Keep that clear of walls by a player's size, 32
  units wide and 56 high.

## A course with checkpoints and a finish

These are Icaro's own entities. With them a map is a race or an obstacle course,
for one player or a room of them, and needs no QuakeC. The base's start map is one:
open a copy of `content/base/maps/start.map` to see how it's made.

| Entity | What it does |
| --- | --- |
| `trigger_checkpoint` | a player who touches it comes back there after a fall, until they touch another |
| `trigger_respawn` | sends whoever touches it back to their checkpoint, or to the start. Put it under pits and in lava. The `kill` command does the same |
| `trigger_timer` | the start area. Each player's clock starts when they leave it, and one who comes back to it begins again, with their own coins (spawnflag 1) back in place. Make it cover every spawn point |
| `trigger_finish` | stops the player's clock and fires its `target` |
| `item_pickup` | a coin. Spawnflag 1 gives every player one of their own |
| `trigger_invite` | opens the invite screen, with the room's link and QR code, for the player who walks in, once each time, but not for a guest who closed it less than 5 seconds ago. Without a room it says so. Keep it off the route, as the screen covers the game |
| `info_intermission` | where the results are seen from |

- Give the map an `info_player_start`, and an `info_player_coop` and an
  `info_player_deathmatch` for each player you expect, 96 units apart. Rooms start in
  Deathmatch unless the host changes it. With too few, players get stuck in each other.
- The clock and the coins show under the health, only in a map that has them. A fall
  doesn't stop the clock, but one before the first checkpoint leads to the start area.
- After the first player finishes, the others have 30 seconds (`wait`, or -1 for no
  limit). Then, or once everyone has finished, all see the times, fastest first. Jump
  or fire goes on to `map` after 3 seconds; by itself it goes on after 20.
- Put a `trigger_checkpoint` where several players have room to stand, about 160
  units across, or make it a `target`. Those who come back together then stand side by
  side, clear of any `trigger_respawn`. Where there isn't room, the one standing there
  is sent to a spawn point, with their clock and their checkpoint.
- Players come back on the floor under the middle of the checkpoint. If that is a drop,
  it is where the first player to stand in it stood; until then, jumping through it
  doesn't count. On a door, lift or train, give it a `target` with a floor that stays:
  if there is no floor to come back to, players go to the start.
- Don't put one checkpoint inside another: a player in both keeps the first they
  touched.
- Several coins with the same `target` fire it when the last is taken: a door that
  opens once all are found. Removing the last one with a `killtarget` doesn't. With spawnflag 1 it is fired for each player who has them
  all.
- To play it with others: Rooms > New Game, with your map as the level.

## Textures

`icaro.wad` has Icaro's own, drawn by `content/base/gen/maptex.js`. They are CC0-1.0 OR
GPL-2.0-or-later ([content/LICENSE.md](../../content/LICENSE.md)), so a map compiled with
them needs no credit or licence for them:

| Texture | For |
| --- | --- |
| `icaro_floor`, `icaro_wall` | the blue look of the base's own rooms |
| `icaro_floor2`, `icaro_wall2` | brown tiles and bricks |
| `icaro_metal` | lifts, trims and frames |
| `icaro_door` | doors; it repeats every 64 units |
| `+0icaro_button` | buttons, 32 units square. The game shows `+aicaro_button` while one is pressed |
| `icaro_light` | a panel that glows in the dark. It lights nothing around it, so put a `light` in front |
| `icaro_invite` | the sign for a `trigger_invite`, 64 units square |
| `*water`, `*slime`, `*lava` | pools: give the whole brush the texture. The map's `wateralpha`, `slimealpha` and `lavaalpha` make them see-through |
| `*tele` | the surface of a teleporter, on a thin brush inside the `trigger_teleport`; `telealpha` |
| `sky_icaro` | night clouds, which fog colours. `_sunlight` shines from its brushes |
| `trigger` | triggers; not drawn |
| `clip` | a wall that only players and other moving things meet; not drawn |
| `skip` | sides of a brush that shouldn't be drawn |

- Slime and lava don't hurt: the base has no damage, and nobody drowns. A player
  swims in them as in water.
- A sky must be 256x128, and a liquid repeats every 64 units whatever its size.

## Day, night and weather

An `env_day` anywhere in the map makes the sun and the sky go round: `wait` is the seconds
a day takes and `count` the hour it starts at. An `env_weather` is a brush that fills the
open air, from the sky to the ground, and it clouds over and rains there now and then.
Either works without the other. The start map has both.

- The sun is the light tool's, so `env_day` needs suns to fade. Give the map, in place of
  its `_sunlight` keys, `light` entities with `_sun` 1 and a `mangle`, one for each
  `style`: 20 for noon, 21 for dawn and 22 for dusk. One with `_sunlight2` 1 and `style` 20
  is the light of the day's sky.
- Give them half the `light` you want to see: `env_day` plays them up to twice as bright.
- A moon is a dim `_sun` with no `style`, which the day outshines.
- A surface takes four styles, so keep flickering and switched lights out of the sun.
- The sky takes the fog's colour. In the world's keys, set `skyfog` to about 0.75, and
  `fog` to a thin one in the colour of the first hour. `env_day` sends its own fog after
  that, thicker at dawn and in rain, everywhere in the map.

## Your own textures and entities

- Textures: add your WAD to the map after `icaro.wad`. `qbsp` copies what the map
  uses into the `.bsp`. Put the WAD in `<data folder>/icaro/`, or add its folder
  to the profile's `qbsp` task with another `-wadpath`.
- Entities: `Icaro.fgd` lists what `content/base/qc/` spawns, and a test fails when
  it offers one that has no spawn function. A game with its own QuakeC loads its
  own `.fgd` in the map's entity browser.

## Open issues

- TrenchBroom's Launch button starts programs, not web pages, so the page is
  opened by hand.
- The setup is checked on macOS only, with TrenchBroom 2026.2 and ericw-tools
  2.0.0-alpha11.
