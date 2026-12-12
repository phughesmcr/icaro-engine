# Console

The command buffer, commands, aliases and cvars, config files, and the console
itself: its scrollback, notify lines and Tab completion.

## In the code

- `src/core/console/`: `cmd*.ts` and `cbuf.ts` (commands), `cvar*.ts`,
  `console*.ts` and `con_*.ts` (the console and its drawing).
- `src/core/keys/`: the input line and key bindings.
- Tests: `tests/core/console/`.

## References

`WinQuake/console.c`, `cmd.c` and `cvar.c`, extended as QuakeSpasm and Ironwail
do; `seta` from Quakespasm-Spiked.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| `cvarlist`, `cmdlist`, `apropos`, `toggle`, `cycle`, `inc`, `reset*` | QS, IW | done | |
| `set` and `seta` | QSS, FTE | done | #263 |
| Alias listing, `unaliasall` | QS, IW | done | #845 |
| Read-only `registered` and `cmdline` | QS, IW | done | #852 |
| `maps`, `mods`, `game`, `randmap` | QS, IW | done | #474 |
| `setpos`, `viewpos`, `condump`, `bindlist` | QS, IW | done | #483 |
| `writeconfig` | IW | done | #483 |
| `-condebug` (log the console to `qconsole.log`) | id, QS | done | PR pending; the dedicated server writes `<game directory>/qconsole.log` (needs `--allow-write`), the desktop app writes `qconsole.log` in its data folder (its writable game directory), the browser ignores it and says so (`condump` saves the buffer) |
| A saved config for each game directory | id | done | #491, #533 |
| Centred, fading notify lines (`con_notifycenter`, `con_notifyfade`) | IW | done | #856 |
| Completion lists in columns, `con_maxcols` | IW | done | #900 |
| Tab completion of command arguments | QS, IW | partial | none for `game`, `load`, `save` or `sky` |
| `vid_fullscreen`, `vid_windowed` | IW, QS | done | #1070; commands, not cvars: a browser allows fullscreen only from a user gesture, so from a config file they may be refused; the `vid_describe*`, `vid_nummodes`, `vid_testmode`, `vid_forcemode`, `cd`, `envmap` and `joyadvancedupdate` stay absent (no video modes or CD drive in a browser) |
| `scr_conwidth` | QS, IW | missing | there is `scr_conscale` |
| `if` | FTE | not planned | the only use in LibreQuake is its engine check (`if "FTE" isin $qt$version$qt then set generic fte`), which is false here either way; a port needs FTE's expression parser, `$qt` macros, `then`, `else` and `{}` blocks; prints a harmless message |
| `serverinfo` | id, QSS, FTE | missing | prints a harmless message; no known content needs it |
| `sv_protocol` | IW, QS | stub | #PRNUM; accepts 15, 666 and 999 as QuakeSpasm's `SV_Protocol_f` does and changes nothing: the server speaks only `PROTOCOL_ICARO`, and protocols 15, 666 and 999 are read for demos only |
| `imagelist`, `imagedump` | QS, IW | not planned | |

## Commands

Console commands that a reference engine registers and Icaro doesn't. It comes from comparing the
[quakewiki list](https://quakewiki.org/wiki/List_of_console_commands) and the
`Cmd_AddCommand` names of Ironwail, QuakeSpasm and FTEQW with Icaro's
`cmdAddCommand` names (December 2026; names only, not each command's
behaviour). Sources: id (WinQuake/GLQuake), QS, IW, FTE. `if`, `serverinfo`,
`sv_protocol` and `vid_fullscreen`/`vid_windowed` are in Features.

| Command | From | Status | Notes / PR |
| --- | --- | --- | --- |
| `cd` | id, QS | not planned | #1075; drives a CD drive. `music`, `music_loop`, `music_pause`, `music_resume`, `music_stop` and `music_jump` play the soundtrack, as in Ironwail, which has no `cd` either (`cd_audio.ts`) |
| `ban` | id | not planned | #1075; id builds `NET_Ban_f` only with `BAN_TEST`. A client's `ban` line passes the server's filter as it did in id (`sv_user.ts`) |
| `vid_describecurrentmode`, `vid_describemode`, `vid_describemodes`, `vid_forcemode`, `vid_nummodes`, `vid_testmode`, `vid_unlock` | id, IW | not planned | #1075; list or set a video mode. A browser has none |
| `joyadvancedupdate` | id | not planned | #1075; Windows joystick set-up. `joy_*` cvars and the Gamepad API cover it |
| `test`, `test2` | id | not planned | #1075; debug stubs |
| `envmap` | id | missing | #1075; GLQuake's cube-map capture, for skyboxes. Needs a render-to-cube path |
| `vid_restart` | IW | missing | #1075; low value; not checked how Icaro applies video cvars |
| `gl_info`, `hunk_print` | QS, IW | missing | #1075; renderer and heap reports. A web version would print the adapter and heap size; low value |
| `gl_describetexturemodes`, `maps_mod`, `menu_gamepad` | QS, IW | unchecked | #1075; the comparison found no registration; low value |
| `skies`, `skywind*`, `r_showbboxes_filter*` | IW | missing | #1075; sky and bounding-box tooling; low value |
| `setinfo`, `fullinfo`, `localinfo` | FTE | missing | #1075; as `serverinfo`: no known content needs them |
| `cprint` | FTE | missing | #1075; exists only as a CSQC builtin (`cl_csqc.ts`) |
| `rcon`, `setpass`, `ignore`, `sayone`, `demolist`, `easyrecord` | FTE | not planned | #1075; remote console, chat and demo management for FTE's QuakeWorld-style servers; low value here |
| QC debugger (`breakpoint*`, `watchpoint*`, `decompile`), QTV and MVD, SQL, VoIP | FTE | not planned | #1075; tooling or features for FTE's own platform |

## Open issues

- The Maps and Mods menus' rows are small to tap in portrait, about 16-20 CSS
  px. (unchecked)

## Decisions

- Text a remote server stuffs into the client runs only the commands and cvars
  flagged for it, and none of it is saved (#258, #348). The player's own local
  server is trusted.
- `;` after a `//` comment doesn't split a line, as in Ironwail, but the `//`
  must be outside quotes and start a token, so that an unquoted
  `connect wts://host/x; cmd` still splits.
- In the browser, `game` reloads the page with new `?game=` parameters instead
  of switching the file system in place.
- `reset` restores the value the code registers. Ironwail also takes what
  `default.cfg` sets, but Icaro runs configs after init.
- `con_logcenterprint` defaults to 0, which is id's behaviour; QuakeSpasm and
  Ironwail use 1.
- A runaway alias or `exec` loop stops after 16384 alias expansions or 256
  execs in one run of the command
  buffer (#785).
- `writeconfig` leaves out Ironwail's `vid_restart` and `+mlook` lines.

## Design notes

[librequake-content](../librequake-content.md): what LibreQuake's configs need.
