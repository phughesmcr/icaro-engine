# Icaro Engine

A Three.js-based web game engine that runs Quake, forked from
[three-quake](https://github.com/mrdoob/three-quake). `docs/vision.md` gives the
goals.

### Assets

No game data is included. A first visit shows a launcher whose Play button
starts Icaro's own small base content, with nothing to download but its pak. So
that Play is quick, the page fetches that pak and Icaro's engine pak once it is
drawn, unless the browser asks to save data. The launcher also offers
[LibreQuake](https://github.com/lavenderdotpet/LibreQuake), a free replacement
for Quake's data, downloaded only when you press its button
([docs/librequake-content.md](docs/librequake-content.md)). After that the page
starts your last pick; `?launcher=1` shows the launcher again. To play id's
Quake, shareware or registered, add the `pak0.pak` (and `pak1.pak`) from your
copy's `id1` folder on the launcher or in Options, Game data; they stay in your
browser. On a local development host (`localhost`, `127.0.0.1` or `[::1]`) the
launcher also finds the id1 paks in your data folder (below) when none are
stored and the URL names no other `?base=`, so they start without adding them.
The tests, benchmarks and servers use LibreQuake too: `deno task fetch-data`
downloads the pinned release into `<data folder>/librequake/`. The client and
the room server load `pak0.pak`, `pak1.pak`, ... until one is missing. A pak
over 64 MB (such as the 2021 rerelease's) is not downloaded whole: the client
reads its directory and the files the engine needs at startup with HTTP Range
requests, and fetches each map when it is first loaded and each `music/` track
when it plays. That needs a web server that honours Range, such as
`deno task serve` (Vite's dev server on http://localhost:8137/, after `npm ci`);
`python3 -m http.server` doesn't, so it sends the whole pak instead, which still
works. The room server reads big paks from disk as needed. No pak may be
committed (CI fails if one is tracked), and id's data must not be deployed
publicly; `.gitignore` excludes every `.pak`.

On the launcher, Tab, the arrow keys or a gamepad's D-pad and left stick move
between the controls, and Enter or the pad's A or Start presses one. A gamepad
can't type in a field or open the file picker.

#### Data folder

Local game data lives outside the repository, in one folder every checkout and
worktree shares, laid out as a Quake install: `~/.quake/`
(`%USERPROFILE%\.quake` on Windows), or the folder `ICARO_DATA` names. Under WSL
`~` is the Linux home; to share Windows' copy set
`ICARO_DATA=/mnt/c/Users/<you>/.quake`.

```
~/.quake/librequake/id1/pak0.pak   LibreQuake (deno task fetch-data)
~/.quake/id1/pak0.pak, pak1.pak    id's Quake (any case: PAK0.PAK)
~/.quake/hipnotic/, rogue/, quoth/, ad/, ...   mission packs and mods
~/.quake/rerelease/{id1,mg1,mg3,dopa,ctf}/     the 2021 rerelease
```

The tests, benchmarks, servers and tools read it directly; there is no fallback
to a `static/` folder. The page's URLs are unchanged (`/static/<game>/...`):
`deno task serve` (and `vite preview`) answer them from the data folder, with
HTTP Range, and serve the repository's own `static/` files (icons, splash,
vendor) as before. A production build serves none of it. `.gitignore` still
excludes `static/<game>/`, so a stray copy can't be committed.

#### Mission packs

To play _Scourge of Armagon_ or _Dissolution of Eternity_, copy the pack's
`pak0.pak` to `~/.quake/hipnotic/pak0.pak` or `~/.quake/rogue/pak0.pak` and open
the page with `?game=hipnotic` or `?game=rogue`. This is WinQuake's `-hipnotic`
/ `-rogue`: the pack's paks load after id1's, so its progs, graphics and maps
win, and the status bar and multiplayer menu switch to the pack's layout and
levels. Mission packs need registered id1 data (`pak0.pak` and `pak1.pak` in
Options, Game data). For multiplayer, start the lobby (or `game_server.ts`) with
the same `-hipnotic` or `-rogue` flag.

#### Console commands for mods and maps

`game <dir>` switches game directory (`game id1` goes back); in the browser it
reloads the page with `?game=<dir>`. `maps [substring]` lists the maps outside
id1, `randmap` starts one of them, `mods` (or `games`) lists game directories
with a `pak0.pak`, `mapname` prints the current map and `path` the search path.
A browser can't list a web server's folders, so `mods` shows only what is loaded
or imported, and loose map files on a server don't appear in `maps`.

The same two choices are menus, as in Ironwail: Mods in the main menu
(`menu_mods`) and Maps under Single Player (`menu_maps [map]`). Both lists
search as you type. Maps includes id1's maps, and choosing one starts a new
single player game on it at the current skill. With touch controls the lists'
rows are twice as far apart, so fewer show at once, and the first tap on a row
only selects it.

#### Developer console commands

`viewpos` prints the player's position and view angles, and
`setpos <x> <y> <z> [<pitch> <yaw> <roll>]` moves the player there in noclip (a
cheat, under `noclip`'s rules). `bindlist` lists the key bindings.

`writeconfig [name]` saves bindings and archived cvars: with no name to the
saved config, else to `<name>.cfg`, which `exec` runs in place of the game's
file of that name (`default.cfg` is refused). `condump` saves the console text
as `condump.txt`, and a browser also downloads it. Neither writes into a data
folder: the files are kept where saves are (browser storage, or the desktop
app's settings file; the headless host keeps them only for its run). The saved
config and `writeconfig`'s files are per game directory (see below);
`condump.txt` is shared by all.

#### Saved config

As in QuakeSpasm, each game directory (`id1`, `hipnotic`, `rogue`, a mod's) has
its own saved config. A directory that has none yet reads the one below it on
the search path, down to id1's, unless it ships a `config.cfg` itself (in a
pak). It gets its own when the page closes there. Every `?base=` content counts
as `id1`. Each archived cvar is also saved as it changes, per directory in the
same way; that value holds until a saved config on the search path sets the
cvar. WASD, space, the left mouse button and `z` (hold to zoom) are bound over
`default.cfg` on id1 and the mission packs; a mod's own `default.cfg` wins over
them. **Options → Reset to defaults** asks first, then, as QuakeSpasm, resets
the archived cvars (`resetcfg`) and runs the running game's `default.cfg` the
same way.

#### Quake (2021 rerelease)

Copy the rerelease's `id1`, `hipnotic`, `rogue`, `mg1`, `mg3`, `dopa` and `ctf`
folders to `~/.quake/rerelease/` and open the page with `?base=rerelease`. This
is the C `-basedir`: id1's paks load from `~/.quake/rerelease/id1/`, and
`?game=` directories from `~/.quake/rerelease/<game>/`. `?game=mg1`, `mg3`,
`dopa` or `ctf` is the C `-game <dir>`: the folder's paks load after id1's
(without `?base=rerelease`, from `~/.quake/<game>/`). Music plays from
`music/trackNN.<ext>` in the game folder's paks or loose files, then id1's, as
QuakeSpasm searches (`ogg`, `opus`, `mp3`, `flac`, `wav`, then tracker formats;
a pak's file before a loose one of the same name). Loose files such as custom
maps are looked up in the game folder, then in id1's. Pak names may be upper
case (`PAK0.PAK`). The rerelease's paks are large, so they load lazily (see
above); serve them with a Range-capable server. The rerelease's maps load with
its own progs, BSP2 included; skyboxes, `.lit` lighting, fog, the effect lights
and MD5 models are supported too, and
[docs/archive/rerelease-gaps.md](docs/archive/rerelease-gaps.md) records how each gap was
closed. For multiplayer, start the lobby (or `game_server.ts`) with
`-pak ~/.quake/rerelease/id1/pak0.pak` and the same `-game` or mission-pack
flag.

#### Your own data in the browser

Where there is no data folder to copy into (the public site, or a phone), the
launcher's **Your Quake data** card and **Options → Game data** (or the
`menu_gamedata` command) add your own paks from a file picker, and the launcher
takes them dropped on the page too. They are kept in this browser's storage on
this device only, are recognised by what they hold rather than their names, and
load at the next start in place of the files the game would fetch. For a mod,
type its folder name first; a mod needs the registered Quake. Both list each
game the stored paks can start. The panel also imports and exports saves,
`config.cfg` and demos. The main menu's **Launcher** row goes back to the
launcher.

### Mobile

On phones and tablets the game shows touch controls. Play in landscape.

- **Left side:** a floating move stick
  ([nipplejs](https://github.com/yoannmoinet/nipplejs), vendored in
  `static/vendor/`). Push it to the edge to run.
- **Right side:** drag to look. You can also drag on FIRE or JUMP to aim while
  holding them.
- **Buttons:** FIRE, JUMP, DOWN (swim down), next and previous weapon, and pause
  (which opens the menu). Hold the next-weapon button to open a weapon wheel,
  slide to a weapon and let go. Beside pause, SAVE and LOAD quick-save and
  quick-load in single player, CON opens the console, and CHAT types a message
  in multiplayer.
- **Menus and console:** tap menu items directly. While a menu or the console is
  open, a bar at the top gives you Back and a keyboard button.
- **Options → Touch controls:** look speed, gyro aiming, gyro speed, gyro dead
  zone and smoothing, invert look, left-handed layout (swaps the sides and
  mirrors the buttons), look speed scaled to screen size (on by default, so a
  drag across the same share of a tablet's screen turns as far as on a phone),
  look acceleration, button size and opacity, and vibration. Settings are saved
  as `touch_*` cvars, except Invert Look, which is `m_pitch`.
- **Edit Layout** (in Options → Touch controls, or the `touch_editlayout`
  command): drag, resize and hide the buttons, and add buttons that run any
  console command (`+attack` is held while pressed). Layouts are saved on the
  device as named profiles; `touch_layout <name>` switches to one.
- **Gyro aiming:** off by default. It can be always on, on only while a finger
  aims (lift it to re-centre the phone), or on only while FIRE is held. On iOS,
  the motion permission prompt appears the first time you tap after turning it
  on.
- **Aim assist** (Options → Touch controls): sets how wide the autoaim cone is
  in a game this browser runs (single player, or a game you host), through
  `sv_aim`. The lowest level turns autoaim off and the middle one is Quake's
  own. It has no effect in an online lobby room.
- **Fullscreen on iPhone:** use Safari's _Add to Home Screen_. iOS doesn't allow
  fullscreen in a browser tab, but the installed app runs fullscreen.

### Smart TVs and slow GPUs

- **Render scale:** add `?scale=0.5` to the URL to draw the 3D view at half the
  screen resolution (a quarter of the pixels) and stretch it to fill the page.
  Values from 0.25 to 1 work; menus and the status bar stay at full resolution.
  This is a web-only option with no GLQuake equivalent.
- **Pixel ratio:** on phones and tablets (coarse primary pointer, no fine
  pointer) the device pixel ratio is capped at 2 for both the 3D view and the
  menu/HUD canvas, which cuts the pixels drawn on DPR-3 screens by more than
  half. Add `?dpr=native` to remove the cap, or `?dpr=1.5` (0.5 to 4) to set the
  ratio yourself, on any device. Web-only, no GLQuake equivalent.
- **Particle limit:** `?particles=2048` is the C `-particles 2048`: it sets how
  many particles can be alive at once. The default is Ironwail's 16384 (id's was
  2048), values below 512 are raised to 512, and values above 262144 are
  ignored. With a lower limit, busy scenes drop particles instead of drawing
  more of them.
- **Fullscreen without pointer lock:** browsers that refuse pointer lock
  (Samsung TV browsers, for example) go fullscreen instead: click in the game
  twice (the first refusal might be temporary). Look around with a gamepad or
  the arrow keys.
- **Back button:** once you have clicked, tapped or pressed a key (other than
  Escape or a modifier), the browser's Back (a TV remote's Back key, Android's
  back gesture, Alt+Left) acts as Escape instead of leaving the page: it opens
  the menu in game and goes back a level in menus. To leave, use the address bar
  or close the tab. This is a web-only addition.
- **Gamepads:** controllers that report the browser's `standard` mapping work as
  they are. Paired to a Samsung TV, a DualSense works in its browser. The
  buttons work at the console and while connecting too, so Start opens the menu
  before any map is running. The sticks' dead zones and response curves can be
  tuned in Options > Advanced > Controller, or in the console with Ironwail's
  `joy_deadzone_move`, `joy_deadzone_look`, `joy_outer_threshold_move`,
  `joy_outer_threshold_look`, `joy_exponent` and `joy_exponent_move` cvars.

### AI agents

The page has a JavaScript API for LLM agents and scripts, `window.icaro`: press
a button on the launcher (no game starts before it), then run `icaro.help()` in
the page. `?agent=lockstep` freezes the game between the agent's steps
(`?agent=realtime` leaves it running), and `?map=lq_e1m1&skill=1` starts a map
instead of the intro demos. In a browser with WebMCP (`document.modelContext`),
`webmcp 1` at the console offers the same calls to the browser's agent as tools;
it is off by default. [docs/design/agent-interface.md](docs/design/agent-interface.md) has the
design. This is a web-only addition.

### Multiplayer

The page joins online games through a lobby (`deno task lobby`). `?server=`
picks the lobby, `?transport=ws` or `?transport=wt` picks WebSocket or
WebTransport, and `?room=` joins a room, as does a room code typed on the
launcher's Multiplayer card. `?listen=N` starts the page with N player slots,
and deathmatch on when N is above 1, as `-listen N` does in Quake, for hosting a
game in the browser. [server/README.md](server/README.md) covers running the
servers, these parameters, and serving through a Cloudflare Tunnel.

### License

Code: GNU GPL version 2 ([LICENSE](LICENSE)), as id Software released
[Quake's source](https://github.com/id-Software/Quake/blob/master/readme.txt)
under the GPL. For a game built on Icaro:

- **Your game's data may stay proprietary.** That covers your own maps, models,
  textures, sounds and music. Shipping a separate work alongside the engine
  doesn't by itself bring it under the GPL ([section 2](LICENSE), "mere
  aggregation").
- **Engine changes and any desktop build must offer source.** When you
  distribute a changed engine, or the engine in a compiled or packaged form (a
  desktop build, say), changed or not, offer its complete source under the GPL
  ([sections 2 and 3](LICENSE)). Copies of the unchanged source keep its notices
  and come with the licence ([section 1](LICENSE)).

The GPL covers the code only. LibreQuake, which the game downloads and the room
image includes, has its own licences (BSD 3-clause art and maps, GPL-2 QuakeC).
id's Quake data, which players add themselves, has id's terms, and its artwork
and logo are id's art and marks. Check these before you ship any with your game.
[THIRD_PARTY.md](THIRD_PARTY.md) lists them, and the other code and data Icaro
ships or loads that it didn't write.

### Credits

- Original game by id Software ([source](https://github.com/id-Software/Quake))
- Original Three.js port (`three-quake`) by [@mrdoob](https://github.com/mrdoob)
  with [@claude](https://github.com/claude)
- Engine fixes and limit raises ported from
  [Ironwail](https://github.com/andrei-drexler/ironwail) by Andrei Drexler, and
  its ancestors [QuakeSpasm](https://sourceforge.net/projects/quakespasm/) and
  FitzQuake (GPL v2 or later)
