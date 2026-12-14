# Cvars

Which console variables Icaro has against the reference engines, and where its
defaults differ. How cvars work (registration, `set`/`seta`, `reset`, remote
`stuffcmd`) is on [console](console.md); each area's own cvars are on its page.

## In the code

- `src/console/cvar*.ts`: the registry; `cvarRegisterVariable` takes a
  `CvarDesc` (`name`, `string`, `value`, `archive`, `flags`).
- A cvar is declared next to the code that reads it (`src/render/definitions.ts`,
  `src/ui/screen/cvars.ts`, `src/platform/browser/web_input.ts`, ...).
- `cvarlist` and `apropos` list what is registered at run time.
- Trust flags (`SERVER_OK`, `URL_SAFE`, `src/platform/trust.ts`) decide which
  cvars a server or a URL parameter may set.

## References

The list on [quakewiki](https://quakewiki.org/wiki/List_of_console_variables)
(id's own cvars), then each engine's `cvar_t` definitions: `WinQuake/`,
QuakeSpasm and Ironwail `Quake/`, and FTEQW `engine/`.

## Features

Checked by name against the quakewiki list (203 variables) in December 2026:
about 150 are registered under the same name. Defaults and archive flags of the
registered ones were compared with id, QuakeSpasm, Ironwail and FTEQW by a
script (see Open issues).

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| `r_clearcolor` | QS, IW | done | #1069 |
| `r_drawflat` | id, QS | missing | per-polygon colours need a mesh attribute and shader work; see [renderer](renderer.md) |
| `joy_sensitivity_yaw`, `joy_sensitivity_pitch`, `joy_invert`, `joy_swapmovelook`, `joy_deadzone_trigger` | IW | missing | Icaro's `joy_*` cvars are Ironwail's stick set; look speed comes from `cl_yawspeed` and `gp_look_*` |
| Gyro and flick-stick cvars (`gyro_*`, `joy_flick*`) | IW | missing | touch has its own `touch_gyro_*` |
| WinQuake joystick cvars (`joystick`, `joyname`, `joyadvanced`, `joyadvaxis*`, `joy*sensitivity`, `joy*threshold`, `joywwhack*`) | id | not planned | the Gamepad API gives standard axes; setting one does nothing |
| Modem and serial (`_config_com_*`, `_config_modem_*`) | id | not planned | |
| DOS and Windows video (`vid_mode`, `vid_wait`, `vid_nopageflip`, `vid_stretch_by_2`, `vid_config_*`, `vid_window_*`, `vid_fullscreen_mode`, `vid_windowed_mode`, `_vid_*`, `_windowed_mouse`, `block_switch`) | id | not planned | a browser has no video modes |
| Software renderer (`r_aliastransadj`, `r_aliastransbase`, `r_ambient`, `r_draworder`, `r_dspeeds`, `r_graphheight`, `r_maxedges`, `r_maxsurfs`, `r_numedges`, `r_numsurfs`, `r_polymodelstats`, `r_reportedgeout`, `r_reportsurfout`, `r_timegraph`, `d_mipcap`, `d_mipscale`) | id | not planned | |
| `gl_nobind`, `bgmbuffer` | id | not planned | QuakeSpasm and Ironwail dropped them too |

## Open issues

Defaults that differ from a reference with no comment saying why (unchecked:
from a script over the source, FTEQW's column is best effort):

| Cvar | Icaro | Reference |
| --- | --- | --- |
| `scr_conspeed` | 300, not archived | QS 500 and IW 2000, archived |
| `cl_gun_fovscale` | 0 | QS and IW 1 |
| `gl_max_size` | 1024 | QS and IW 0 (no cap below the GPU's) |
| `m_filter` | 0, not archived | id 1; FTEQW archived |
| `vid_vsync` | 1 | QS and IW 0 |
| `scr_showfps`, `scr_clock` | not archived | IW archived |
| `gl_texture_anisotropy` | 1 | IW 8, FTEQW 4 |

Cvars registered through a helper with an `archive` parameter (for example
`src/platform/browser/touch/touch.ts`) weren't covered.

## Decisions

- Deliberate default changes carry a comment where the cvar is declared:
  `gl_clear` 1 (QS, IW), `gl_farclip` 65536, the `joy_deadzone_*`,
  `joy_outer_threshold_*` and `joy_exponent*` defaults (the port's old feel,
  not Ironwail's), `r_lerpmodels`, `r_lerpmove`, `r_nolerp_list` and the
  `scr_*scale` cvars. `con_logcenterprint` is on [console](console.md).
- `r_clearcolor` defaults to QuakeSpasm's and Ironwail's 2, so the cleared
  background is no longer pure black (#1069).
