# Platform

What the engine stands on: finding and reading game files, the window, mouse and
gamepad input, and small shared helpers. Touch and phones are on
[mobile](mobile.md).

Quake kept each system's code in its own files (`sys_*.c`, `vid_*.c`, `in_*.c`)
and everything common in `common.c`. Its files come from `pak` archives and loose
files in a game directory, searched newest first, which is why a mod is only a
folder of changes over `id1`. Memory was one block (the hunk, zone and cache in
`zone.c`). QuakeSpasm moved windows and input to SDL, and Quakespasm-Spiked let
paks have any name.

In Icaro the browser or Deno is the system. A host passes the engine what it has
through ports (`src/platform/ports/`), so the engine's core hardly ever calls a
browser directly. JavaScript's own heap replaces Quake's memory code, so `flush` does
nothing.

## In the code

- `src/platform/`: `sys.ts`, `ports/`, `browser/` (`video.ts`, `web_input.ts` and
  touch) and `deno/`.
- `src/fs/`: the search path, paks and game directories.
- `src/console/loc.ts` (translated text) and `src/sim/mathlib.ts`.
- `src/games/quake/default_cfg.ts`: the built-in `default.cfg`.

## Where game files come from

`src/fs/virtual_fs.ts` searches a game directory's loose files, then its paks, then
the next directory down, as Quakespasm-Spiked does. In one directory the paks go,
first to last:

1. those with any other name, in reverse order of name (none with
   `-nowildpaks`);
2. `pakN.pak`, highest number first;
3. the names in `pak.lst`.

Loose files outside a game directory come after every pak.

On a computer the game files are in `$ICARO_DATA`, or else `~/.quake`, laid out as
Quake installs them: `id1/`, `rogue/`, `rerelease/`, `librequake/id1/`, and
Icaro's own paks in `icaro/`. Under WSL, point it at the copy on Windows. Code
gets paths from `src/platform/deno/game_data.ts` and needs
`--allow-env=ICARO_DATA,HOME,USERPROFILE`. `deno task fetch-data` downloads
LibreQuake, which the tests use.

In a browser, the same folders are at `/static/<game>/`. The development server
reads them from the data folder and builds Icaro's paks in memory. A game
directory must have a `pak0.pak`, a `progs.dat`, or an `icaro-files.json`, the list
of its loose files that Icaro's servers and `deno task client-build` write.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Paks with any name, and `pak.lst` | QSS, FTE | done | |
| Several game directories at once | IW, QSS | done | the game server takes one `-game` |
| zip, pk3 and kpf archives | QSS, FTE | missing | zips are unpacked when they are added in the browser, never mounted |
| Translated text | QS, IW | partial | from loose and pak files, not the rerelease's `QuakeEX.kpf` |
| A built-in `default.cfg` when no pak has one | QS, IW | done | |
| Listing and downloading add-ons | IW | missing | |
| `vid_vsync` | QS, IW | done | |
| Raw mouse input (`in_rawmouse`) | Icaro | done | where the browser allows it |
| A Mouse Look menu entry | IW | missing | `freelook` is a cvar only |
| Gamepad sticks, deadzones and response curve | QS, IW | done | defaults are Ironwail's; `joy_sensitivity_yaw` and `_pitch` set the turning speed, `joy_invert` and `joy_swapmovelook` the sticks |
| Pad buttons bound in the Keys menu | QS, IW | done | |
| Rumble (`joy_rumble`) | IW | done | |
| `joy_flick*`, `joy_device`, aiming by a gamepad's gyro | IW | missing | touch has its own gyro aiming |

## Open issues

- The game server takes only one `-game`.
- A few files outside `src/platform/` still use the browser's `window` and
  `document` directly: `connection.ts`, `net/reconnect.ts` and `net/demo.ts` in
  `src/client/`, `pics.ts` and `screen/screen.ts` in `src/ui/`, and the `menu.ts` of
  both game modules.
- No file in `src/` has an SPDX licence header.
- Fullscreen and a real gamepad haven't been checked. (unchecked)
- Keys are known by their place on the keyboard, except punctuation, which goes by
  the character typed (`web_input.ts` `mapBrowserKeyToQuake`). With Shift held, `,`
  is `<`, which has no binding, so `default.cfg`'s strafe keys and `/` do nothing
  while Shift is down. The console and chat go by place too, so AZERTY, QWERTZ and
  Dvorak keyboards type the wrong letters.
- The mouse still turns the view while the console or a chat line is open, and mouse
  and sticks turn it in a paused game. QuakeSpasm stops all of these; Ironwail lets
  only the mouse turn it when paused.
- The left stick moves at `cl_forwardspeed` and `cl_sidespeed`, which differ, and
  ignores `+speed` and `cl_alwaysrun`, so with the default `cl_forwardspeed` of 200 it
  tops out at walking pace. QuakeSpasm and Ironwail use one speed both ways.
- `force_centerview` does nothing; id's levels the view. Neither reference has it.

## Decisions

- A game directory needs no `pak0.pak`.
- File names in paks ignore case; in id's and QuakeSpasm's they don't.
- A pak entry that points outside its pak is skipped with a warning, and the rest
  still load.
- `vid_vsync` is 1; QuakeSpasm and Ironwail use 0.
- The sticks keep Icaro's older feel, not Ironwail's: deadzones of 0.15 (move) and
  0.12 (look), a straight response, turning at 140 and 150 degrees a second, and
  triggers that fire half-way.
- There are no `KP_*` keys: the number pad shares its keys with the arrows, as in
  WinQuake.
- The built-in `default.cfg` leaves out three of Ironwail's lines:
  `scr_autoscale`, `contrast 1.2`, and `bind F11 zoom_in`, because F11 is the
  browser's fullscreen key.
