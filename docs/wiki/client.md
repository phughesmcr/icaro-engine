# Client

What runs on a player's side besides drawing the world: reading the server's
messages, input and key bindings, prediction, the view, the screen, the HUD,
menus and demos. Drawing is on [renderer](renderer.md), and client QuakeC on
[quakec](quakec.md).

Quake's client is a thin one. The server runs the game; `cl_main.c` sends it the
player's keys and view angles, `cl_parse.c` reads what comes back, and
`CL_RelinkEntities` draws each entity between its last two positions. It predicts
nothing, so on a slow connection your own movement lags. QuakeWorld (1996) fixed
that: `CL_PredictMove` runs your unacknowledged commands again through the same
movement code as the server's. QuakeSpasm and Ironwail kept NetQuake's client and
added to its screen, HUD and menus.

Icaro has NetQuake's client with QuakeWorld's prediction, and QuakeSpasm's and
Ironwail's additions, including Ironwail's modern HUD and its menus.

## In the code

- A frame links entities (`clRelinkEntities`), then predicts (`clPredictMove`), then
  places your own beam and chase-camera model at that frame's prediction and
  draws the beams (`clUpdateTEnts`). Prediction reads what linking has just put
  down, so it can't go first as in QuakeWorld.
- `src/client/`: `session.ts` (Quake's `cl` and `cls`), `connection.ts`,
  `input.ts`, `view/` (the view and the chase camera), `predict/` (prediction,
  with `metrics.ts`, the netcode rings `netstats` sums up, and `movevars.ts`,
  the server's `_movevars`), `lerp.ts` (drawing others between snapshots) and
  `demo/readers.ts` (old demos).
- `src/client/net/`: recording and playing demos, downloads, and `parse/`, which
  reads the server's messages.
- `src/sim/pmove/`: QuakeWorld's movement, which the server runs too.
  `pmove.ts` is the entry (`runPlayerMove`, `playerMove`); `pmove_state.ts` has
  the move's types and the bound state, `pmove_hull.ts` and `pmove_trace.ts` the
  position tests and traces, `pmove_slide.ts`, `pmove_water.ts`,
  `pmove_ground.ts` and `pmove_position.ts` the moves, and `pmove_nq.ts`
  NetQuake's physics mode.
- `src/console/keys/` (keys and bindings) and `src/ui/` (the screen and menus).
- `src/games/quake/`: Quake's status bars and HUD. Icaro's base draws its own in
  client QuakeC ([quakec](quakec.md#making-a-hud)).

The movement code keeps no state between calls. The client and the server each
own a `PlayerMove` and a `Movevars` (the speeds and frictions) and pass them in.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Prediction of your own movement | QW | done | see Decisions and [netplay](netplay.md) |
| Drawing every frame on fast displays (`host_maxfps`) | QS, IW | done | 250, as in Ironwail; QuakeSpasm has 72, where id stops |
| Modern HUD (`hudstyle` 1 and 2) | IW | done | 2 is the default, as in Ironwail; Options > Advanced > Display & HUD has a row; 3, the QuakeWorld layout, draws id's bar |
| Zoom (`+zoom`, on `z`) and `freelook` | IW | done | |
| Chase camera that stops at walls, and `tracepos` | QS, IW | done | |
| Gun offsets (`cl_gun_x`, `_y`, `_z`) | IW | done | |
| 20 save slots in the menus | QS, IW | done | |
| Pausing a demo, and `record` while connected | QS, IW | done | |
| The same key names, and D-pad keys | QS, IW | done | |
| A gamepad button that gives the others a second binding (`+altmodifier`) | IW | done | |
| Menu cvars | IW | partial | only `ui_mouse`; no `ui_live_preview`, `ui_mouse_sound`, `ui_sound_throttle` or `ui_search_timeout` |
| Demo speed, rewind and the progress bar | IW | missing | Ironwail uses the arrow keys; there is no cvar. Icaro's recordings are protocol 999, in which each snapshot names every visible entity, so rewinding would need no saved states (a snapshot's baselines and signon come first in the file) |
| `fov_adapt` | QS, IW | missing | the view always widens with the screen |
| Crosshair shapes | IW | missing | always a `+`; Ironwail has a dot at 2, and any character |
| Level time while the scores show | IW | done | the clock shows with `scr_clock` (any non-zero value) or while the scores are up, at the bottom right where Icaro keeps it; Ironwail draws it at the top right. QuakeSpasm instead keeps a Time field in the solo scoreboard, which Icaro doesn't draw |
| Only the contents tint during intermission | QS, IW | done | a powerup or damage tint no longer stays over the intermission |
| HUD numbers capped at 999 | QS, IW | done | 1250 health shows 999; id showed the rightmost digits (250). Negatives are not capped, as there. The end-of-level numbers still show the rightmost digits, as in QuakeSpasm and Ironwail (`Sbar_IntermissionNumber`) |
| Speed meter (`scr_showspeed`) | IW | missing | |
| Choosing a skill with a map | IW | done | the Levels menu asks for it; `menu_maps` with a map only selects the map |
| Left stick and held buttons in menus | QS, IW | missing | the stick works only in VR, and a held button doesn't repeat |
| Chat lines up to 255 characters | QS, IW | done | id's limit is 31; the server keeps 254 characters of the line with the name in front, so a long line loses its end |
| More rows in the key bindings menu: quick save and load, scores, chat, screenshot, and the load, save, maps and options menus | IW | done | rows whose command the game lacks are left out (no maps menu in the base). Ironwail also has a page for gamepad buttons, a search, and three keys for an action where Icaro has two |
| A mod's own rows in that menu (`bindlist.lst`) | IW, QSS | done | read when the menu opens; a list missing a required row (Ironwail's, `+voip` too) is ignored with a warning. Icaro adds limits for an untrusted list (64 KiB, 128 rows, no quote or control character in a command), and the rows are bound directly, not through `bind`. Rows are checked for existing commands only for the mod's and the menu's own |
| `impulse` with a list, which takes the best weapon you have ammo for (`impulse 8 7 5`) | QSS | done | the weapon table is the game's (`GameClient.weaponImpulseUsable`); the base has none, so there the first number is sent |
| `bf` with a colour | QSS | missing | always id's gold flash |
| Codes at the start of a centre print (`/P`, `/W`, `/F`, `/I`) | QSS, FTE | missing | they show as text |
| Entities attached to another by the server (`setattachment`) | QSS, FTE | partial | the client places them after the parent's interpolation and prediction (`src/client/attach.ts`), and hides them with the view entity in the first person. A tag index names no bone, as in Quakespasm-Spiked: an IQM or MD5 bone would need the skeleton's pose on the CPU, which the GPU skinning does not give. Trails of an attached entity are skipped; its lights, EF_BRIGHTFIELD and emit effects are at the place it is drawn. Under `r_lerpmove` it slides with its top parent. A demo recording (protocol 999) leaves attached entities out, as it has no attachment field. A `deltalisten` mirror holds the offset as its origin. A player can't be the child. Needs the `.tag_entity` and `.tag_index` fields in the progs |
| `EF_ADDITIVE`, `EF_FULLBRIGHT`, `EF_NOSHADOW`, `EF_GREEN` and `EF_NOMODELFLAGS` on an entity | QSS | partial | effects are a long on the wire (revision 22). Fullbright lights alias models only, not brush models; `EF_ADDITIVE` (32) is the rerelease's pent light, so the server sends it only to a progs that defines `EF_ADDITIVE` as 32 (Arcane Dimensions does, for its explosion sprites), and the client draws it only from an Icaro server, on alias, sprite and brush models (Quakespasm-Spiked's sprites ignore it, its brush models don't; Icaro's sprites add light, fogged as an additive alias model is; a brush's liquid surfaces are skipped). `makestatic` sends the entity's effects in `svc_icaro_static`, so statics get them too; a demo recording drops them (protocol 999's static has no effects). A rerelease progs that also asks for `DP_EF_RED` or `DP_EF_BLUE` keeps 64 and 128 raw, and its 16 and 32 still go out as blue and red |
| Menu QuakeC (`menu.dat`) | QSS, FTE | not planned | it doesn't serve link-shared multiplayer web games (owner, 21 December 2026) |
| `in_bind` | QSS, FTE | missing | client QuakeC can set and switch sets of bindings itself |
| Reduced motion, captions and colour-blind aids in the game | Icaro | missing | only the intro page follows the reduced-motion setting |
| Spectators, and their cameras (`cl_cam.c`) | QW | planned | the movement for flying through a level is there and a server's QuakeC can use it; joining without a player, following one and being sent what they see are not |

## Open issues

- `ctfscores`, which CTF maps send, is an unknown command. FTEQW has it and
  Ironwail doesn't. Whether to ignore it or show a scoreboard is undecided.
- In VR, the cost of uploading the HUD is unmeasured, and the gun hasn't been
  looked at without a tracked controller. (unchecked)
- Drawing entities:
  - During an intermission on a remote server, with the chase camera on and a
    mod that leaves the player's modelindex set, the camera uses the frozen
    predicted origin rather than the server's.
  - Client QuakeC's `getentity` returns nothing for a missile or gib whose slot
    is at or above `cl.numEntities`, which packet parsing doesn't raise
    (`csqc/delta.ts`).
- A connection lost while you type a chat line leaves the keys going to it until
  Escape, or until a reconnect gives up and opens the menu (headless, 21 December
  2026).
- Most of the comparison with the C was read side by side, not run.

## Decisions

Different from QuakeSpasm or Ironwail, to keep id's behaviour:

- `r_viewmodel_quake` is 1; both have 0. The gun looks as it did.
- Other defaults are on [cvars](cvars.md), and the gamepad's on
  [platform](platform.md).

The same as QuakeSpasm and Ironwail, and not as id: `cl_minpitch` and `cl_maxpitch`
are -90 and 90 (id stops at -70 and 80), `cl_alwaysrun` is 1 (Ironwail's; QuakeSpasm has
0) with `cl_forwardspeed` and `cl_backspeed` at id's 200, so forward and back run and
Shift walks, `v_gunkick` is 2 (Ironwail's), and the gamepad has Ironwail's `joy_*`
defaults ([platform](platform.md)).

Different from id:

- `cl_bobcycle 0` turns bobbing off, sky brushes don't tint the view, and stair
  steps aren't smoothed in noclip, as in QuakeSpasm and Ironwail.
- A positive `chase_right` moves the chase camera right, as in QuakeSpasm and
  Ironwail; id's moves it left.
- `svc_cdtrack 0` stops the music.
- Angles are sent to the server in 16 bits; id sends 8.
- Every bad server message ends the game with an error the player can recover
  from; id quits (`Sys_Error`) for a few of them.
- The quit prompt is a YES / NO for gamepads and touch, without id's messages.
- The Setup menu has no Hostname row: a room takes its host's player name.
- A new player in a browser gets a two-word name (`player_args.ts`
  `playerNameRandom`), saved with the config; the Setup menu changes it. Dedicated
  servers, headless runs and `?agent` pages keep `player`.
- There is no `cl_crossx` or `cl_crossy`; GLQuake registers them and does nothing with them.

Prediction:

- It follows the local player, not the view entity, so a camera that a mod sets
  with `svc_setview` shows its own position, as in WinQuake.
- It cuts a long move into the same steps as the server (`moveSteps`), halving
  above 50 ms, as QuakeWorld does, but keeping fractions where QuakeWorld
  halves whole milliseconds.
