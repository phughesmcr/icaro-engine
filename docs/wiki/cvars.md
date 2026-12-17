# Cvars

Which of the other engines' console variables (cvars) Icaro has, and where its
defaults differ. How cvars work is on [console](console.md), and each area's own
cvars are on its page.

A cvar is a named setting that the player, a config file, a mod or a server can
change. Quake's `default.cfg`, mods and players' own configs all set them by
name, so Icaro keeps the reference's name for every cvar it has, and says why
when a default differs.

## In the code

- `src/console/cvar*.ts`: the registry. `cvarlist` and `apropos` print what is
  registered.
- Each cvar is declared beside the code that reads it, with a comment if its
  default is deliberately not the reference's.
- `src/platform/trust.ts`: the flags that say whether a server (`SERVER_OK`) or a
  link (`URL_SAFE`) may set one.

## What is missing

From comparing names, in December 2026, with the
[quakewiki list](https://quakewiki.org/wiki/List_of_console_variables) of 203
variables, about 150 of which Icaro has.

| Cvar | From | Status | Notes |
| --- | --- | --- | --- |
| `r_drawflat` | id, QS | missing | see [renderer](renderer.md) |
| Gyro and flick stick for gamepads (`gyro_*`, `joy_flick*`) | IW | missing | touch has its own `touch_gyro_*` |
| WinQuake's joystick (`joystick`, `joyname`, `joyadv*`, `joy*sensitivity`, `joy*threshold`, `joywwhack*`) | id | not planned | a browser gives standard sticks, set by Ironwail's `joy_*` |
| Modems (`_config_com_*`, `_config_modem_*`) | id | not planned | |
| Video modes (`vid_mode`, `vid_wait`, `vid_config_*`, `_vid_*` and the like) | id | not planned | a browser has none |
| The software renderer (`r_aliastrans*`, `r_maxedges`, `r_dspeeds`, `d_mipcap` and the like) | id | not planned | |
| `gl_nobind`, `bgmbuffer` | id | not planned | QuakeSpasm and Ironwail dropped them too |

## Open issues

- A script compared the defaults of Icaro's cvars, and whether each is saved, with
  id's, QuakeSpasm's and Ironwail's. It missed those registered through a helper,
  such as the touch settings.

## Decisions

Defaults that differ from QuakeSpasm or Ironwail. This isn't every one; each area's
page has its own:

- `hudstyle` is 2, Ironwail's default, its modern HUD; 0 is Quake's status bar. The touch HUD (`touch_hud`) replaces it on touch.
- `vid_vsync` is 1; both use 0.
- `gl_texture_anisotropy` is 1, as in QuakeSpasm; Ironwail has 8.
- `r_particles` is 1 (round) and `scr_conspeed` 500, as in QuakeSpasm; Ironwail has 2
  (square) and 2000.
- `scr_conalpha` is -1, which leaves the console's background as Quake draws it; both
  use 0.5.
- `max_edicts` is 16384, as in Ironwail; QuakeSpasm has 8192.
- `m_filter`, which both dropped, is 0 and isn't saved, as in WinQuake's Windows
  driver.
- The gamepad's deadzones, response curve and turning speeds are Icaro's older
  ones; see [platform](platform.md).
