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
  (the console and its drawing), `buffer.ts` (the scrollback), `tab_complete.ts`.
- `src/console/keys/`: the input line, its history and key bindings.
- `src/console/args*.ts`: the command line (`-game`, `-safe`, the mission-pack
  flags); `player_args.ts` reads name, colour and rate.
- `src/console/loc*.ts`: the rerelease's `$key` strings and the `language` cvar.
- `src/host/startup.ts`: the startup configs, the saved config and `writeconfig`.
- `src/platform/trust.ts`: what a server, a client or a link may run and set.
  `src/client/net/parse/stufftext.ts` marks a server's text, and
  `src/platform/browser/url_config.ts` reads a link's settings.

## Trust

Each command and cvar says who other than the player may use it, with a flag
declared beside it: `SERVER_OK` (a remote server's `stuffcmd`), `CLIENT_OK` (a
remote client's command) and `URL_SAFE` (a link's `?cfg.<name>=`). The player,
their configs and their own local server may use everything.

Text from a remote server, from a demo being played and from a remote server's
client QuakeC (`localcmd`) runs only the flagged commands and sets only the
flagged cvars. It never runs an alias. A cvar a server sets isn't saved, and goes
back to the player's value on disconnect. A blocked line prints the command or
cvar it named, never the rest of the line: once per name per connection, and
for a demo once per name until the page reloads, so a demo loop doesn't repeat
it. `developer` also prints each blocked line in full.

The local server's `localcmd` runs in the server's own console with no filter, but the
lines it hands to the page ([server](server.md#the-server-in-a-worker)) are held to
`SERVER_OK` too. A mod may build such a line from text a joiner chose, such as their
name. The filter doesn't stop that guest from running commands on the host's page, but
limits them to the `SERVER_OK` list, which includes `disconnect` and `reconnect`.
FTEQW runs them all at its insecure level, and each command refuses for itself.

A link's settings last for that page load and are never saved.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| `cvarlist`, `cmdlist`, `apropos` (`find`), `toggle`, `cycle`, `cycleback`, `inc`, `reset*` | QS, IW | done | `cmdlist`, `apropos` and Tab leave out the engine's own `__` commands, as IW does |
| `set` and `seta` | QSS, FTE | done | as in QSS, a third argument is refused |
| Listing aliases, `unaliasall` | QS, IW | done | |
| `maps`, `mods` (`games`), `game`, `randmap` | QS, IW | done | in a browser, `game` reloads the page |
| `setpos`, `viewpos`, `condump`, `bindlist` | QS, IW | done | |
| `writeconfig` | IW | done | leaves out Ironwail's `vid_restart` and `+mlook` lines |
| A saved config for each base and game directory | id | done | archived cvars are also saved to browser storage when they change, by base and game directory too |
| `unbindall` at the top of the saved config (`cfg_unbindall`) | QS, IW | done | so a key the player unbinds stays unbound. A game directory with no saved config of its own runs the one below it, down to its base's id1, whose `unbindall` drops the directory's `default.cfg` binds, as in QS |
| Command history kept between visits | QS | done | 64 lines, as QS and IW |
| Paste (Ctrl+V, Shift+Ins), Ctrl+C to drop the line | QS, IW | done | |
| Centred, fading notify lines (`con_notifycenter`, `con_notifyfade`, `con_notifyfadetime`) | IW | done | |
| Completion lists in columns (`con_maxcols`) | IW | done | |
| Tab completion of a command's arguments | QS, IW | partial | `map`, `changelevel`, `record`, `playdemo`, `timedemo`, `bind` and `unbind`. Not `game`, `load`, `save` or `sky` (IW has them), nor `exec`, `unalias`, or a cvar name after `toggle`, `reset` and the like |
| Tab completion of a cvar's value | IW | missing | IW completes `language`, `gl_texturemode` and the video modes |
| Scrollback | QS, IW | done | 1 MB, as QS and IW: about 13,000 lines at 80 columns. Ctrl+Home goes to the oldest text, not the empty top |
| Keeping the reader's place when new text arrives | QS, IW | done | a row of `^` marks that newer text is below; `toggleconsole`, `clear` and Ctrl+End return to the bottom |
| Selecting text with the mouse, copying it, links in the console | IW | missing | |
| Suggestions for an unknown command | IW | done | a typed or bound line lists the commands and cvars that contain the word; a config's line prints `Unknown command`. IW marks the end of a config with a `__cfgmarker` command; Icaro knows each line's file |
| Shift+Esc opens the console | QS, IW | done | the way back in when the console key is unbound |
| `wait` lasts until the next move is sent | IW | missing | it lasts one frame, as in id and QS; see Open issues |
| `in_bind`, `in_unbind`, `in_bindmap` | QSS, DP | missing | the bind maps exist for client QuakeC; configs can't set them |
| Cvar descriptions in `apropos`, completion and queries | FTE, DP | missing | |
| `-condebug`, which logs to `qconsole.log` | id, QS | done | on the game server, in its game directory. A browser keeps no log and says so; `condump` saves the console |
| `vid_fullscreen`, `vid_windowed` | id | done | commands, as in id; QS and IW have a `vid_fullscreen` cvar, so `vid_fullscreen 0` is `vid_windowed`, and any other value or none asks for full screen. A browser may refuse them from a config, because it wants a click |
| `sv_protocol` | QS, IW | partial | accepted, and changes nothing ([net](net.md)) |
| `scr_conwidth` | QS, IW | missing | use `scr_conscale` |
| Keypad key names (`KP_*`) | QS, IW | done | QS's 16 names and IW's `KP_NUMLOCK` (written back as `NUMLOCK`); NumLock changes nothing. In the menus, the console and chat the keypad is the arrows, Enter, Ins, Del and `+ - * / 5`, as before; a menu binding a key gets the `KP_*` key. In game an unbound keypad key still sends its old key, so `default.cfg`'s arrow binds still move the player |
| `serverinfo` | QSS | done | sets a key of the local server's serverinfo (not one starting with `*`), which QuakeC reads with `infokey(world, key)` and the clients are sent; a serverinfo cvar's name, such as `deathmatch`, sets the cvar. Without a key and value it prints the keys: the connected server's, else the local server's. Not saved, as in QSS. It holds up to 979 characters, and no quotes or line breaks, so the clients get it in one line ([net](net.md)). LibreQuake's `default.cfg` sets `dq` with it |
| `topcolor`, `bottomcolor` | QSS | done | the player's saved colours, which replace `_cl_color`. `color` sets them and `_cl_color` is a command, so vanilla and LibreQuake configs set them. Not QSS's `0xRRGGBB` colours |
| `if` | FTE | not planned | needs FTE's expression parser. LibreQuake uses it once, to ask whether the engine is FTE |

### Commands Icaro doesn't have

From comparing names, in December 2026, with the
[quakewiki list](https://quakewiki.org/wiki/List_of_console_commands) and the
commands that Ironwail, QuakeSpasm, Quakespasm-Spiked, FTEQW and DarkPlaces
register.

| Command | From | Status | Why |
| --- | --- | --- | --- |
| `envmap` | id | missing | takes the six pictures of a skybox |
| `vid_restart` | QS, IW | missing | nobody has checked how each video cvar is applied |
| `gl_info`, `hunk_print`, `gl_describetexturemodes` | QS, IW | missing | reports on the renderer and memory |
| `skies`, `r_showbboxes_filter*`, `menu_gamepad`, `+gyroaction` | IW | missing | |
| `skywind_save` | IW | not planned | writes a file into the game directory, which Icaro can't |
| `saveconfig`, `unset`, `defer`, `cvar_resettodefaults_*` | DP, FTE | missing | |
| Alias arguments and `$` macros (`$1`, `$cvar`), `vstr` | DP, FTE | missing | neither QS, IW nor QSS has them; only content made for DP or FTE uses them |
| `setfl` | QSS | missing | |
| `setinfo`, `fullinfo`, `localinfo`, `cprint` | QW, FTE | missing | no content is known to need them. `cprint` is a client QuakeC builtin |
| `cd` | id | not planned | no CD drive; `music` and its commands play the soundtrack |
| `vid_describe*`, `vid_nummodes`, `vid_forcemode` | id | not planned | a browser has no video modes |
| `vid_test`, `vid_unlock`, `vid_describecurrentmode` | QS, IW | not planned | a browser has no video modes |
| `joyadvancedupdate`, `test`, `test2` | id | not planned | Windows joysticks, and debugging |
| `imagelist`, `imagedump` | QS, IW | not planned | |
| `ban` | id | not planned | |
| `rcon`, `setpass`, `ignore`, `sayone`, `demolist`, `easyrecord` | QW, FTE | not planned | for QuakeWorld-style servers |
| The QuakeC debugger, QTV, MVD, SQL and voice chat | FTE | not planned | |

## Open issues

- `wait` lasts one frame. With `host_maxfps` above 72 the renderer and the
  network run apart, so several frames can pass between moves sent, and
  `impulse 7; wait; impulse 2` can lose the first impulse. IW ties `wait` to the
  move it sends (`Cbuf_Waited`).

## Decisions

- Text that a remote server sends runs only the commands and cvars marked for it
  (see Trust), and none of it is saved. The player's own local server is trusted.
  Quake, QS, QSS, DP and QW trust a server's text fully. FTE runs it at a
  restricted level and fences sensitive commands and cvars instead.
- `//` starts a comment only outside quotes and at the start of a word, so
  `connect wss://host/x; cmd` is still two commands. A `;` in a comment doesn't
  end it, as in Ironwail.
- An alias or `exec` that loops stops after 16,384 aliases or 256 files in one
  run of the buffer. id's never ends.
- `reset` goes back to the value in the code. Ironwail also counts what
  `default.cfg` sets, but Icaro runs configs later.
