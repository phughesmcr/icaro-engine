# Platform

What the engine sits on: system calls, the common helpers (parsing, messages,
math, localization), the pak file system and game directories, the window, and
mouse and gamepad input.

## In the code

- `src/platform/`: `sys.ts`, `vid_state.ts`, `ports/` (what a host provides),
  `browser/vid.ts` and `browser/in_web.ts`.
- `src/core/common/` and `src/core/pak/`.
- `src/games/quake/default_cfg.ts`.
- Tests: `tests/core/common/`, `tests/core/pak/`, `tests/platform/`.

## References

`WinQuake/common.c` and `mathlib.c`. The search path is Quakespasm-Spiked's;
gamepad handling follows Ironwail's `in_sdl.c`; localization and the built-in
`default.cfg` follow Ironwail.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| `pak.lst`, and paks not named `pakN.pak` | QSS, FTE | done | #829 |
| Several game directories at once | IW, QSS | done | #846 |
| zip, pk3 and kpf mounts | QSS, FTE | missing | zip is only read to unpack the LibreQuake download |
| Localization strings and their placeholders | QS, IW | done | |
| Localization read from `QuakeEX.kpf` | QS | missing | only loose and pak files are read |
| A built-in `default.cfg` when no pak has one | QS, IW | done | |
| HTTP add-on mod list and downloads | IW | missing | |
| `vid_vsync` | QS, IW | done | |
| Raw mouse input, `in_rawmouse` | Icaro | done | where the browser allows it |
| Mouse Look menu entry | IW | missing | `freelook` is a cvar only |
| Gamepad sticks, deadzones and response curve | QS, IW | done | look speed: `gp_look_yaw`, `gp_look_pitch` |
| Bindable pad buttons, captured by the Keys menu | QS, IW | done | #263 |
| Rumble, `joy_rumble` | IW | done | |
| `joy_invert`, `joy_sensitivity_*`, `joy_swapmovelook`, `joy_deadzone_trigger` | IW | done | #1076; defaults keep Icaro's look speed (140, 150) and trigger threshold (0.5), not IW's |
| `joy_flick*`, `joy_device`, gamepad `gyro_*` | IW | missing | touch gyro aiming is separate |

## Open issues

- A dedicated server takes only one `-game`.
- Parts of `src/core/client/` still use `window` directly instead of a port
  (`cl_main.ts`, `cl_reconnect.ts`).
- No file in `src/` has an SPDX licence header.
- Fullscreen and a real controller haven't been checked. (unchecked)

## Decisions

- The JS heap replaces the C zone, hunk and cache; `flush` does nothing.
- A game directory's loose files come before its own paks, as in
  Quakespasm-Spiked (D1).
- A game directory needs no `pak0.pak` (D6).
- Pak lookups ignore case; id, QuakeSpasm and Quakespasm-Spiked don't.
- A pak entry that points outside its pak is skipped with a warning, and the
  rest still mount (#786).
- `vid_vsync` defaults to 1; QuakeSpasm and Ironwail use 0.
- Stick deadzones default to 0.15 (move) and 0.12 (look) with a linear
  response, not Ironwail's values.
- No `KP_*` key names: the numpad shares keys with the arrows and navigation
  keys, as in WinQuake.
- The built-in `default.cfg` leaves out `scr_autoscale`, `contrast 1.2` and
  `bind F11 zoom_in` (F11 is the browser's fullscreen key).

## Design notes

The search order and data folder layout: [AGENTS.md](../../AGENTS.md), Game
data.
