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
- Each cvar is declared in its area's module, often a `*cvars.ts` file
  (`client/cvars.ts`, `ui/screen/cvars.ts`, `sim/*_cvars.ts`), with a comment if
  its default is deliberately not the reference's.
- `src/platform/trust.ts`: the flags that say whether a server (`SERVER_OK`) or a
  link (`URL_SAFE`) may set one.

## What is missing

In December 2026 Icaro registered 323 cvars, counted from a running engine (the
page's registry, which also holds the server Worker's). GLQuake declares 179
(its Windows GL Release build), QuakeSpasm 229 and Ironwail 294; Icaro has 235
of the 365 names they have between them. 88 of Icaro's are its own or come from
Quakespasm-Spiked, DarkPlaces or FTEQW.

All of the cvars that id shares with QuakeSpasm or Ironwail are there except
`_cl_color`, a command here as in Quakespasm-Spiked. The rest of id's are in the
not-planned rows below. These are the cvars of QuakeSpasm and
Ironwail that Icaro lacks:

| Cvar | From | Status | Notes |
| --- | --- | --- | --- |
| `r_drawflat` | id, QS | missing | see [renderer](renderer.md) |
| `r_sky_quality` | QS | not planned | the sky is worked out for each pixel, so there is no grid to tune |
| `r_waterquality` | QS | not planned | liquids are warped for each pixel, so there is no warp image to tessellate |
| Other drawing: `gl_zfix`, `r_lightmapwide`, `r_quadparticles`, `r_vfog`, `r_dither`, `gl_lodbias`, `gl_compress_textures`, `external_textures` | QS, IW | missing | |
| `r_stereo*` | QS | missing | |
| `r_alphasort` | IW | done | Back to front for see-through entities; 0 leaves them unsorted ([renderer](renderer.md)) |
| `r_oit` | IW | not planned | Order-independent blending; entities are sorted instead ([renderer](renderer.md)) |
| Debug views: `r_showbboxes_*`, `r_showfields*`, `r_showskel` | IW | missing | |
| Ironwail's software look: `r_softemu_*` | IW | missing | |
| `gl_texturemode` | QS, IW | partial | a command, as in id, so it isn't saved and has no value to complete |
| `_cl_color` | id, QS, IW | partial | a command, as in QSS, so it isn't saved as `_cl_color`: the saved `topcolor` and `bottomcolor` hold the colours ([console](console.md)) |
| Screen: `scr_conwidth`, `scr_showspeed`, `scr_centerprintbg`, `scr_conbrightness`, `scr_infoscale`, `scr_menubgalpha`, `scr_menubgstyle`, `scr_pixelaspect`, `scr_demobar_timeout`, `fov_adapt`, `cl_screenshotname` | QS, IW | missing | `scr_conscale` stands in for `scr_conwidth` |
| Ironwail's menus: `ui_*` | IW | missing | |
| Client and host: `cl_startdemos`, `cl_startmenu`, `cl_confirmquit`, `cl_mwheelpitch`, `cl_titlestats`, `devstats`, `map_checks` | QS, IW | missing | |
| Gyro and flick stick for gamepads (`gyro_*`, `joy_flick*`), `joy_device`, `joy_always_active` | IW | missing | touch has its own `touch_gyro_*` |
| `sv_gameplayfix_random` | IW | missing | changes how QuakeC's `random()` behaves |
| `snd_mixspeed`, `snd_filterquality`, `sndspeed` | QS, IW | not planned | they tune a mixer Icaro doesn't have ([sound](sound.md)) |
| QS and IW's window: `vid_width`, `vid_height`, `vid_fullscreen`, `vid_borderless`, `vid_refreshrate`, `vid_bpp`, `vid_desktopfullscreen`, `vid_saveresize` | QS, IW | not planned | the browser owns the window. `vid_fullscreen` is a command ([console](console.md)) |
| `sys_throttle`, `in_debugkeys`, `in_disablemacosxmouseaccel`, `sv_netsort` | QS, IW | not planned | |
| WinQuake's joystick (`joystick`, `joyname`, `joyadv*`, `joy*sensitivity`, `joy*threshold`, `joywwhack*`) | id | not planned | a browser gives standard sticks, set by Ironwail's `joy_*` |
| Modems (`_config_com_*`, `_config_modem_*`) | id | not planned | |
| Video modes (`vid_mode`, `vid_wait`, `vid_config_*`, `_vid_*` and the like) | id | not planned | a browser has none |
| The software renderer (`r_aliastrans*`, `r_maxedges`, `r_dspeeds`, `d_mipcap` and the like) | id | not planned | |
| `gl_nobind`, `bgmbuffer` | id | not planned | QuakeSpasm and Ironwail dropped them too |

## Decisions

Defaults that differ from QuakeSpasm or Ironwail. This isn't every one; each area's
page has its own (`vid_vsync` on [platform](platform.md), `host_maxfps` and
`hudstyle` on [client](client.md), the `scr_*scale` cvars on
[renderer](renderer.md), `net_messagetimeout` on [net](net.md)):

- `r_particles` is 1 (round) and `scr_conspeed` 500, as in QuakeSpasm; Ironwail has 2
  (square) and 2000.
- `scr_conalpha` is -1, which leaves the console's background as Quake draws it; both
  use 0.5.
- `max_edicts` is 16384, as in Ironwail; QuakeSpasm has 8192.
- `m_filter`, which both dropped, is 0 and isn't saved, as in WinQuake's Windows
  driver.
