# Console

The command line inside the game: commands, aliases, console variables (cvars),
config files, and the console's own window, scrollback and Tab completion. Which
cvars Icaro has is on [cvars](cvars.md).

Nearly everything in Quake goes through the console. A key press, a menu choice
and a line of a config file all end up as text in one command buffer (`cmd.c`),
which is why a config can rebind a key and a mod can change a setting. QuakeSpasm
and Ironwail kept that and added commands for finding, listing and resetting
things, and completion for their arguments.

Icaro follows them. The main difference is trust: in Quake a server can put any
text in a client's command buffer, which is too much for a game opened from a
link.

## In the code

- `src/console/`: `cbuf.ts` and `cmd*.ts` (commands), `cvar*.ts`, `console*.ts`
  (the console and its drawing), `tab_complete.ts`.
- `src/console/keys/`: the input line and key bindings.
- `src/platform/trust.ts`: what a server or a link may run and set.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| `cvarlist`, `cmdlist`, `apropos`, `toggle`, `cycle`, `inc`, `reset*` | QS, IW | done | |
| `set` and `seta` | QSS, FTE | done | |
| Listing aliases, `unaliasall` | QS, IW | done | |
| `maps`, `mods`, `game`, `randmap` | QS, IW | done | in a browser, `game` reloads the page |
| `setpos`, `viewpos`, `condump`, `bindlist`, `writeconfig` | QS, IW | done | `writeconfig` leaves out Ironwail's `vid_restart` and `+mlook` lines |
| A saved config for each game directory | id | done | |
| Centred, fading notify lines (`con_notifycenter`, `con_notifyfade`) | IW | done | |
| Completion lists in columns (`con_maxcols`) | IW | done | |
| Tab completion of a command's arguments | QS, IW | partial | none for `game`, `load`, `save` or `sky` |
| `-condebug`, which logs to `qconsole.log` | id, QS | done | on the game server, in its game directory. A browser keeps no log and says so; `condump` saves the console |
| `vid_fullscreen`, `vid_windowed` | id | done | a browser may refuse them from a config, because it wants a click |
| `sv_protocol` | QS, IW | partial | accepted, and changes nothing ([net](net.md)) |
| `scr_conwidth` | QS, IW | missing | use `scr_conscale` |
| `if` | FTE | not planned | needs FTE's expression parser. LibreQuake uses it once, to ask whether the engine is FTE |

### Commands Icaro doesn't have

From comparing names, in December 2026, with the
[quakewiki list](https://quakewiki.org/wiki/List_of_console_commands) and the
commands that Ironwail, QuakeSpasm and FTEQW register.

| Command | From | Status | Why |
| --- | --- | --- | --- |
| `envmap` | id | missing | takes the six pictures of a skybox |
| `vid_restart` | IW | missing | nobody has checked how each video cvar is applied |
| `gl_info`, `hunk_print`, `gl_describetexturemodes` | QS, IW | missing | reports on the renderer and memory |
| `skies`, `skywind*`, `r_showbboxes_filter*`, `menu_gamepad` | IW | missing | |
| `serverinfo`, `setinfo`, `fullinfo`, `localinfo`, `cprint` | QW, FTE | missing | no content is known to need them |
| `cd` | id | not planned | no CD drive; `music` and its commands play the soundtrack |
| `vid_describe*`, `vid_nummodes`, `vid_testmode`, `vid_forcemode`, `vid_unlock` | id, IW | not planned | a browser has no video modes |
| `joyadvancedupdate`, `test`, `test2` | id | not planned | Windows joysticks, and debugging |
| `imagelist`, `imagedump` | QS, IW | not planned | |
| `ban` | id | not planned | |
| `rcon`, `setpass`, `ignore`, `sayone`, `demolist`, `easyrecord` | QW, FTE | not planned | for QuakeWorld-style servers |
| The QuakeC debugger, QTV, MVD, SQL and voice chat | FTE | not planned | |

## Open issues

- The rows of the Maps and Mods menus are small to tap when a phone is upright,
  about 16 to 20 pixels high. (unchecked)

## Decisions

- Text that a remote server sends runs only the commands and cvars marked for it,
  and none of it is saved. The player's own local server is trusted.
- `//` starts a comment only outside quotes and at the start of a word, so
  `connect wss://host/x; cmd` is still two commands. A `;` in a comment doesn't
  end it, as in Ironwail.
- An alias or `exec` that loops stops after 16,384 aliases or 256 files in one
  run of the buffer. id's never ends.
- `reset` goes back to the value in the code. Ironwail also counts what
  `default.cfg` sets, but Icaro runs configs later.
- `con_logcenterprint` is 0, id's behaviour; QuakeSpasm and Ironwail use 1.

## Design notes

[librequake-content](../librequake-content.md): what LibreQuake's configs need.
