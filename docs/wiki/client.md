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

- `src/client/`: `connection.ts`, `input.ts`, `view/` (the view and the chase
  camera), `predict/prediction.ts` and `demo/readers.ts` (old demos).
- `src/client/net/`: recording and playing demos, downloads, and `parse/`, which
  reads the server's messages.
- `src/sim/pmove/pmove.ts`: QuakeWorld's movement, which the server runs too.
- `src/console/keys/` (keys and bindings) and `src/ui/` (the screen and menus).
- `src/games/quake/`: Quake's status bars and HUD. Icaro's base draws its own in
  client QuakeC ([quakec](quakec.md#making-a-hud)).

The movement code keeps no state between calls. The client and the server each
own a `PlayerMove` and a `Movevars` (the speeds and frictions) and pass them in.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Prediction of your own movement | QW | done | see Decisions and [netplay](netplay.md) |
| Drawing every frame on fast displays (`host_maxfps` 250) | QS, IW | done | id stops at 72 frames a second |
| Modern HUD (`hudstyle` 1 and 2) | IW | done | |
| Zoom (`+zoom`, on `z`) and `freelook` | IW | done | |
| Chase camera that stops at walls | IW | done | |
| Gun offsets (`cl_gun_x`, `_y`, `_z`) and `tracepos` | IW | done | |
| 20 save slots in the menus | QS, IW | done | |
| Pausing a demo, and `record` while connected | QS, IW | done | |
| The same key names, D-pad keys and Alt bindings | QS, IW | done | |
| Menu cvars | IW | partial | only `ui_mouse`; no `ui_live_preview`, `ui_mouse_sound`, `ui_sound_throttle` or `ui_search_timeout` |
| Demo speed and rewind (`demospeed`) | IW | missing | demos play forward at normal speed |
| `fov_adapt` | QS, IW | missing | the view always widens with the screen |
| Reduced motion, captions and colour-blind aids in the game | Icaro | missing | only the intro page follows the reduced-motion setting |
| Spectators, and their cameras (`cl_cam.c`) | QW | planned | the movement for flying through a level is there, and QuakeC can use it, but the client never asks for it |

## Open issues

- `ctfscores`, which CTF maps send, is an unknown command. FTEQW has it and
  Ironwail doesn't. Whether to ignore it or show a scoreboard is undecided.
- In VR, the cost of uploading the HUD is unmeasured, and the gun hasn't been
  looked at without a tracked controller. (unchecked)
- Playing a demo recorded in a browser hasn't been tried. (unchecked)
- No one has compared these with their C source: the mission packs' HUDs, most of
  `cl_pred.c` and `menu.c`, gamma, pitch drift, and the view angles at
  intermission.

## Decisions

Different from QuakeSpasm or Ironwail, to keep id's behaviour:

- Looking up and down stops at 70 and 80 degrees (`cl_minpitch`,
  `cl_maxpitch`); both references allow 90.
- `r_viewmodel_quake` is 1 (both have 0) and `v_gunkick` 1 (Ironwail has 2), so
  the gun looks as it did.
- `cl_alwaysrun` is 0, as in QuakeSpasm; Ironwail has 1.

Different from id:

- `cl_bobcycle 0` turns bobbing off, sky brushes don't tint the view, and stair
  steps aren't smoothed in noclip.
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
- `cl_crossx` and `cl_crossy` exist and do nothing, as in GLQuake.

Prediction:

- It follows the local player, not the view entity, so a camera that a mod sets
  with `svc_setview` shows its own position, as in WinQuake.
- It cuts a long move into the same steps as the server (`moveSteps`), halving
  above 100 ms and keeping fractions. QuakeWorld halves above 50 ms into whole
  milliseconds, on both sides; here that would differ from the server's steps.
