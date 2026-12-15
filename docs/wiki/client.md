# Client

Client state, server message parsing, input and key bindings, the view, the
screen, the HUD, menus and demos. Drawing the world is the renderer's, and
client QuakeC is on [quakec](quakec.md).

## In the code

- `src/client/`: `connection.ts`, `input.ts`, `view/` (the view and chase camera)
  and `predict/prediction.ts`; QuakeWorld's `src/sim/pmove/pmove.ts`.
- `src/client/net/`: demos, downloads and `parse/` (the server's messages).
- `src/console/keys/`, `src/host/client_port.ts`, `src/ui/screen/`.
- `src/games/quake/` (status bars, HUD), `src/games/shared/`
  (`temp_entities.ts`), `src/ui/menu/`.
- Tests: `tests/client/`, `tests/host/`, `tests/games/`.

## References

`WinQuake/cl_*.c`, `view.c`, `keys.c`, `menu.c` and `sbar.c`, with
QuakeSpasm's and Ironwail's additions; the modern HUD and menus are
Ironwail's. Prediction is `QW/client/pmove.c` and `cl_pred.c`.

`src/sim/pmove/pmove.ts` keeps no move state between calls: each caller owns a
`PlayerMove` (`createPlayerMove`) and passes it to each call, which binds it
for its length. `playerMove` also takes the caller's `Movevars`
(`createMovevars`); the trace and contents entry points read none and keep
the module's idle ones bound. The client's are `clientMove` and
`clientMovevars` in `predict/prediction.ts`; the server gets its own with
[stage 5](../design/stage-5-pmove-protocol.md)'s pmove driver.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| Draw every frame on fast displays (`host_maxfps` 250) | QS, IW | done | #279 |
| Zoom and `freelook` | IW | done | #476; `z` is `+zoom` (#505) |
| Modern HUD (`hudstyle` 1 and 2) | IW | done | |
| Chase camera that stops at walls | IW | done | |
| Gun offsets (`cl_gun_x`, `_y`, `_z`) and `tracepos` | IW | done | #866 |
| 20 save slots in the menus | QS, IW | done | #819 |
| Demo pause, and `record` while connected | QS, IW | done | #863 |
| The references' key names | QS, IW | done | #869 |
| D-pad keys and the Alt modifier row | IW | done | #906, #911 |
| Demo speed and rewind (`demospeed`, its keys and on-screen controls) | IW | missing | demos play forward at 1x |
| Menu cvars | IW | partial | `ui_mouse` only; no `ui_live_preview`, `ui_mouse_sound`, `ui_sound_throttle` or `ui_search_timeout` |
| `fov_adapt` | QS, IW | missing | Hor+ always applies |
| Spectator cameras (`cl_cam.c`) and spectator movement | id | later | `pmove.ts` has `spectatorMove`; no caller asks for it |
| In-game reduced motion, captions and colour-blind aids | Icaro | missing | only the intro page honours reduced motion |

## Open issues

- `ctfscores`, which CTF maps send, is an unknown command. FTEQW has it and
  Ironwail doesn't; whether to make it a no-op or a scoreboard is undecided.
- In XR the HUD upload cost is unmeasured, and the view model without a tracked
  controller was left as it is. (unchecked)
- Playback of demos recorded in a browser hasn't been tried. (unchecked)
- The fidelity audit didn't cover the mission-pack HUDs, most of `cl_pred.c`
  and `menu.c`, gamma, pitch drift or `V_RestoreAngles` at intermission.

## Decisions

- Pitch is held to 80 and -70 by default (`cl_maxpitch`, `cl_minpitch`), as in
  id; QuakeSpasm and Ironwail default to 90 and -90.
- `cl_alwaysrun` defaults to 0, as in QuakeSpasm; Ironwail has 1.
- `r_viewmodel_quake` defaults to 1 (QuakeSpasm and Ironwail: 0) and
  `v_gunkick` to 1 (Ironwail: 2), which keep id's view.
- Unlike id: `cl_bobcycle 0` turns bob off, sky brushes don't tint the view,
  and stair steps aren't smoothed in noclip.
- A positive `chase_right` moves the chase camera right, as in QuakeSpasm and
  Ironwail; id's moves it left (#959).
- `svc_cdtrack 0` stops the music (D5).
- `clc_move` always sends 16-bit angles, where id sends 8-bit ones.
- A bad server message is a `hostError` where C calls `Sys_Error`, and
  `svc_setview` is bounds-checked.
- Prediction follows the local player (`cl.playerentity`, from the first
  `svc_setview`), not `cl.viewentity`: a camera a mod sets with a later
  `svc_setview` shows its own entity's origin, as in WinQuake.
- Prediction cuts a move into the steps the server runs it in
  (`src/sim/pmove/move_steps.ts` `moveSteps`: fractional halves above
  100 ms), in both modes. QW's `CL_PredictUsercmd` halves above 50 ms in
  whole msec, so 255 ms ran as 8 x 31 ms; here it is 4 x 63.75 ms (stage 5
  PR 4).
- The quit prompt is YES / NO, for gamepads and touch, without id's messages.
- The Setup menu has no Hostname row: a room takes `cl_name` as its host
  name.
- `cl_crossx` and `cl_crossy` are registered and do nothing, as in GLQuake;
  the software renderer's screen code is not ported.

## Design notes

[engine-interfaces](../design/engine-interfaces.md) §2.1, §2.2 and §2.6 (what
the client hands the renderer, and fog state).
