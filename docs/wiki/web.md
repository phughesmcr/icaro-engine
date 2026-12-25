# Web

The browser build: the launcher, how game content is downloaded and stored, the
installed app and hosting. Phones and headsets are on [mobile](mobile.md), and
rooms on [netplay](netplay.md).

Quake was installed from a disc and started from a command line. Icaro starts
from a link, so this part has no Quake counterpart, and three rules shape it:

- **The site serves no Quake data**, apart from its palette, which is in the
  public domain. It ships only Icaro's own two small paks.
  LibreQuake is downloaded when the player asks for it, and the player's own
  paks stay on their device.
- **Nothing large is fetched before a person presses a button**, so link
  previews and crawlers cost nothing.
- **A link can say what to play** (`?base=`, `?game=`, `?map=`, `?room=`), but
  it can set only what is on an allowlist.

## In the code

- `apps/web/`: the page. `src/main.ts` is the entry, `src/intro.ts` decides
  what a launch starts and whether to ask first, `src/launcher.ts` is the page
  that asks, `src/engine_start.ts` starts the engine, `src/game_data_panel.ts` is
  the Game data panel, `src/server_worker.ts` runs the server, and `sw.js` is the
  service worker. `src/page_ui.ts` is what the launcher and Game data share: the
  look, the file picker and the list of games. The launcher and what it imports
  are one chunk; the engine is another, with the panel and all audio code in it,
  which the launcher must not import.
- `src/platform/browser/`: `librequake.ts` (download and install),
  `userdata.ts` (the player's own files: storing, importing and mounting them,
  with no UI), `mod_install.ts` (unpacking and
  storing maps and mods), `url_config.ts` (URL parameters), `pad_nav.ts` (a gamepad
  on the launcher and in Game data),
  `a11y_mirror.ts` (screen readers), `error_display.ts` (the crash screen).
- `src/platform/`: `librequake_release.ts` (the pinned release) and
  `pak_prefetch.ts`.
- `tools/client-build/` (the client build and the itch.io zip), `apps/edge/client/` (the Worker that
  serves the site) and `apps/edge/librequake/` (the one that serves LibreQuake).
- Tests: `tests/platform/browser/`, `apps/web/tests/`.

The launcher links a privacy page, `apps/web/privacy/index.html`, which the
service worker keeps for offline use. The link names `index.html`, since not
every host has a directory index. It states what the code does, so a change
to what the browser stores, what the lobby receives or keeps, or which other
companies are involved changes that page too. A game's build puts the game's
name wherever the page says "Icaro", and its contact in the Contact section
(`tools/client-build/game_settings.js`).

Beside it the launcher links the source code and `static/licences.txt`: the GPL
and the licence of every library the build bundles, with the address of the
commit it was built from. `tools/client-build/licences.js` makes it from
`LICENSE`, `vendor/` and `node_modules/`.

All three open in a new tab: in another site's frame GitHub refuses to load,
and any page there takes the game's place. A gamepad's A can't open a tab by
itself, so there it asks for a key, click or tap.

## How a launch works

The launcher is drawn before the engine loads. Its one large button plays Icaro's
base. Under it a row each opens for LibreQuake (the full download of 116 MB or
the lite one of 56 MB), the player's own files and the games they start, and
joining a room by its code. A link has a large button of its own: Play or Join,
Download when it needs LibreQuake, or Add files when it needs the player's.
The page of a game's build has the Join a room row too, under its Play. In a
narrow frame no more than 440 px high, the game's name goes beside a small mark,
so that all of the large button shows.
Someone who has played on the
device before skips it when nothing needs downloading; `?launcher=1` shows it
anyway.

What a launch starts (`introWant`), first match wins: `?base=`; `?game=`, which
means id's data; `?room=` alone, which means Icaro's base until the lobby says
what the room runs; `?connect=` or `?map=`, which mean LibreQuake; the last pick
on the launcher or in Game data (`icaro_content`); LibreQuake for someone who
has played here (`icaro_played`, written only by a click); and Icaro's base on a
first visit. A link that wants id's data when none is stored offers LibreQuake
and takes the player's paks. On a local development host the page first asks the
dev server, with a HEAD, for id1's paks in the data folder, and they count as
stored.

Icaro's base has no attract demos, so the page starts its `start` map as a
single-player game (`?listen=` keeps the game's mode), once the startup configs
have run. It does not when the link says what to play (`?map=`, `?room=`,
`?connect=`, `?agent=`), when content has asked for a game or demos itself, or
when a game directory over the base has a `quake.rc` of its own; a game
directory without one starts in `start` too, its own if it has one. While
"Continue your last game?" is to be asked it waits for the answer, since a new
game discards that save: yes loads it, no starts `start`. The new game then
autosaves like any other, over the hidden-page save slot, so an older save left
there that is no longer offered (declined, over 7 days old, or withdrawn when
the player came back to the page) is lost.

LibreQuake and the player's files go into the browser's private file storage
(OPFS), or IndexedDB where that can't be written. Downloads resume, and are
checked against the release's hash. From a stored pak the page holds no sound,
model or map: it reads the ones a map's precache lists name while the map loads
and lets go of them once decoded, and reads a sound first wanted later when it is
asked for, so that first play is skipped (a static sound starts late instead).
A game with a `csprogs.dat` keeps the models, which its CSQC may precache itself.
The service worker keeps the app, Icaro's two paks and any music that has been
played, so a second launch works offline, also the first after an update. An
update's worker takes over at once, and keeps the old build's files until every page
that was open then has closed, so such a page can still load the rest of its build.

A `.zip` is unpacked, and each file is stored under the URL the game would fetch
it from, so it is mounted as a loose file:

| In the zip | Stored in |
| --- | --- |
| only maps: a `.bsp`, or a `maps/` folder, at the top or in `id1/` | `static/maps/`, which every base game searches |
| one folder holding a mod | `static/<folder>/` |
| a mod's files at the top | `static/<name of the zip>/` |
| any of these, when the player types a mod folder name | `static/<that name>/` |

Adding a mod is all or nothing. A record of the files is written first, and ones
that replace stored files wait beside them until all are in. An install cut short
by a closed tab is undone the next time the store is read. A zip with an absolute
path or `..` in it, more than 20,000 files or more than 4 GB unpacked is refused.

A fatal error (`sysError`, a failed start, or a GPU that stays lost) shows the
crash screen: the message, Reload, Back to the launcher, Copy details and a link
to the project's issues. Nothing is sent. Copy details holds the message, build,
renderer, browser and errors seen, with addresses and room codes scrubbed by
pattern; console lines are left out, as they mix in chat and names. An error
nobody catches shows the screen only if `main.ts` never ran. After that, a
frame that throws is [host_guard](../../apps/web/src/host_guard.ts)'s, and other
errors are only noted for Copy details.

URL parameters:

- `?base=` is `icaro`, `librequake`, `id1` or `rerelease`. LibreQuake and the
  rerelease are `static/<base>/id1/` and id's data is `static/`. Icaro's base is
  `static/icaro/icaro/`, a game directory of its own, and its mods are
  `static/icaro/<mod>/`. Each base has its
  own saved config (`quake_config` for id's data, `icaro_config`,
  `librequake_config`, `rerelease_config`), saved cvars, `writeconfig` files and
  saves: one never reads another's. A save is `quake_save_<slot>` for id's
  data and `quake_save:<game>:<slot>` for a mod over it; over another base it
  is `<base>_save_<slot>` (`icaro_save_s0`) and `<base>_save:<game>:<slot>`
  (`icaro_save:npc:s0`). An exported save is named `<slot>@<base>+<game>.sav`
  (`s0@icaro.sav`, `s0@icaro+npc.sav`) and imports back to the same key.
- `?game=<dir>` adds a game directory; repeat it to stack several.
- `?cfg.<cvar>=` sets a cvar that is flagged `URL_SAFE`: one that is client-local,
  can't affect other players and has a bounded range. A link's value isn't saved.
  There is no `?bind.<key>=` and no raw command text: a URL is untrusted input.
- `?room=` joins a room and `?server=` names another lobby. The page asks the
  player before it contacts a lobby that isn't its own (a game's page may set
  its own, the `lobby` of its `icaro.json`). A room link with no
  `?base=`, as the launcher's typed code gives, starts on Icaro's base, and the
  room [moves the page](netplay.md) to its own game data.
- `?connect=` joins one of the game's
  [official servers](netplay.md#official-servers).

The dev servers are in `.claude/launch.json`: `static` (8137), `client-worker`
(8788, the built site) and `lobby` (4433). The launcher's art, and the font that
it, Game data and the loading screen use, are made by
`content/base/gen/launcher_art.js` and never committed; restart the dev server
after changing their sources. The font (`content/base/gen/webfont.ts`, 2.4 KB) is
the menu's small lettering, 8 pixels tall: set text in multiples of 8 px. It has
ASCII and "…"; anything else falls back to the system's monospace. The Vite dev server's page registers no service
worker (offline play is tried on the built site); `?sw=off` removes one
registered before.

## A game's look

A game's `icaro.json` can set a `style` (`tools/client-build/game_settings.js`),
every key optional, for the launcher and the loading screen:

| Key | Does |
| --- | --- |
| `backdropWide`, `backdropTall` | a `.png` or `.jpg` beside `icaro.json`, behind the launcher, Game data and the loading screen, in landscape and portrait. One alone is used for both. Drawn smoothly, not pixelated |
| `accent` | `#rrggbb`, in place of the gold of the launcher title's letters, the main button's border and text, the status text and the loading bar. Other colours stay. The build warns when its contrast on the launcher's dark background (`#0b0b0f`) is under 4.5:1 |
| `font` | a `.woff2`, `.woff`, `.ttf` or `.otf` beside `icaro.json`, for the launcher and the loading screen, with normal font smoothing in place of the pixel font's |
| `loadingText` | one line, on the loading screen in place of the description |

Text sits on the backdrop, so a busy or bright picture should be darkened first.
The build checks each file's first bytes against its extension, writes it under
a fixed name (`static/game-backdrop-wide.png`, `static/game-font.woff2`), and
leaves out Icaro's backdrops and font. The page reads the look from custom
properties (`--g-still`, `--g-accent`, ...) that one `<style>` block sets, with
Icaro's look as each one's fallback, so a game's page doesn't break when the
launcher's markup changes. Forced colours and `prefers-contrast: more` drop the
backdrop as before. The build id includes the style files' contents, so a
changed backdrop under the same name reaches a returning player.

A game sets its own default keys with a `default.cfg` in its pak: Icaro's
built-in one runs only when no pak has one (`src/console/cmd_cmds.ts`).

## itch.io

`deno task client-build-itch <game>` makes `apps/web/dist-itch/<game>.zip`, an
itch.io HTML5 game: the `client-build-game` build, zipped by
`tools/client-build/itch.js`. The game needs an `icaro.json`, with the game's
itch page as its `url`.

itch serves the files from its own CDN, in a frame on the game's page, with no
`_headers` and no directory index, and all its games share one origin. So
the zip has no `_headers`, source maps, service worker or web app manifest,
and the page names the game's itch page (`<meta name="icaro-itch">`, the `url`):

- no service worker is registered;
- there is no Game data, in Options or as `menu_gamedata`: a player's own paks
  shouldn't sit where another game can read them;
- without a `lobby` in `icaro.json` there is no Rooms row and no Join a room on
  the launcher, as the default,
  `/mp/lobby` on the page's host, would be itch's CDN.

A game whose `icaro.json` has `players.max` of 1 gets `<meta name="icaro-solo">` and
offers no rooms on any page, itch or not, with or without a `lobby`: no Rooms row,
no Join a room on the launcher, no Multiplayer menu. A `?room=` link still joins.

Rooms need [the game's own lobby](../../apps/lobby/worker/README.md#a-game-on-itchio).
An invite there links to the itch page with `?room=<code>`, as itch doesn't support sharing the
frame's own address (`src/ui/menu/invite.ts`). itch doesn't pass that query to the game:

- In Chromium the game reads the code from `document.referrer`
  (`apps/web/src/itch_room.ts`): only a valid room code, only from the itch page's
  origin, and only when the frame's own address names no room. The rooms left in a
  tab are kept in `sessionStorage`, so a reload doesn't go back to one. The link of a
  room left in the same tab doesn't join it again either: type the code.
- Firefox and Safari give the game the origin alone, so a player there types the
  code in _Join a room_. The invite screen always shows it.
- Where the browser refuses both sharing and copying, _Share link_ shows the link to
  type, or points to the code when the link is over 40 characters.

The build stops at itch's limits: 1,000 files, 500 MB in all, 200 MB a file,
240 characters a path. A pak over Cloudflare's 25 MiB is fine here, and is
refused by `client-build` and `client-build-game`. An icon, share picture and
`icaro.json` keep the 25 MiB limit.

`client-build-itch` leaves its `apps/web/dist/` behind, and that may hold a file
Cloudflare's assets refuse (over 25 MiB). The build says so when it does. Don't
deploy that `dist/`: `deno task client-build` empties it first, and a deploy of
the oversized one would hit Cloudflare's limit.

On itch's Edit game page:

- Kind of project: **HTML**, and tick "This file will be played in the browser"
  on the uploaded zip.
- Viewport: at least **960 x 540**.
- Frame options: the **fullscreen button**, and **Mobile friendly**.
- **SharedArrayBuffer support** off: the engine doesn't use it.

A phone that hosts a room there can lock, and stop the game for everyone:
itch's frame refuses the screen wake lock. Copying to the clipboard is refused
too (Chromium).

## Features

| Feature | Status | Notes |
| --- | --- | --- |
| Launcher, and LibreQuake full or lite | done | |
| Your own paks, mods, saves, configs and demos: add, import and export | done | on the launcher or in Options, Game data; Game data has a row for each game, and Remove there takes all of its files |
| A gamepad on the launcher and in Game data | done | the D-pad or left stick moves, A or Start presses, B closes Game data and pauses the launcher's download. Browsers don't let a pad open a file picker, so A there asks for a key, click or tap |
| Maps and mods as a `.zip` or loose files in those pickers | done | mods need the registered Quake, maps alone don't; folders can't be picked or dropped |
| Offline play and fast repeat launches | done | |
| Install as an app, with icons and splash screens | done | relaunching the open app from a link is Chromium only; the manifest has no screenshots |
| Screen reader mirror of messages and menus | done | reads the menu port, so every menu a player can reach is read |
| One bundle with vendored libraries, no CDN | done | |
| A game as an itch.io HTML5 game | done | `deno task client-build-itch <game>`; not yet uploaded to itch.io |
| Hosting on Cloudflare | done | `deno task client-build`, then each Worker's README |

## In flight and planned

- Planned: a live room behind the launcher, in place of the still picture.
- The loads that could be put off until they are needed are on [perf](perf.md).

## Open issues

- A link sets the game's rules only through `?map=`, `?skill=` and `?listen=`.
  Not built: server cvars (`deathmatch`, `coop`, `teamplay`, `fraglimit`,
  `timelimit`, `sv_*`) from the player's own link, clamped to
  `GAME_OPTION_RANGES` and never saved, and `host_timescale` and `host_framerate`
  offline only, clamped to 0.5 to 2.
- A module that fails to load (not to run) in the entry script's own imports
  leaves the loading screen: no script of the page runs to report it.
- The deployed site's Content Security Policy refuses a lobby at a `ws://` address.
  `deno task lan` and the dev server send no policy, so a local lobby works there.
- WebKit, Playwright's included, logs "Game data: The operation failed for an unknown transient reason"
  when OPFS won't open, though the IndexedDB fallback works.
- Safari on a Mac and Mozilla's Firefox haven't been tried. Safari on an iPhone
  11 plays. (unchecked)
- The smoke test passes in Playwright's Firefox 162 and WebKit 27.2 builds on an
  M4 Pro Mac (17 December 2026), which are not Firefox and Safari as installed:
  WebKit on WebGPU and WebGL2, headless and in a window, Firefox on WebGL2
  headless and on both in a window. It isn't run there in CI. Gamepads, touch, sound, pointer lock, the
  reload into WebGL2 after a graphics crash and saving imported game data were
  not tried in either ([browser tools](../../tools/browser/README.md)).
- The deployed site's policy, compression and CDN caching haven't been checked, nor
  LibreQuake's download from it since 27 November 2026, nor offline play on a
  device since the libraries were bundled. (unchecked)
- Not tried: a real gamepad on the launcher or in Game data, VoiceOver on the
  launcher, and sound after a
  start made with a gamepad alone, where nothing asks for a tap or a key.
  (unchecked)

## Decisions

- `connect-src` allows any `https:` and `wss:` host, because a link may name
  another lobby and a QuakeC program may fetch an address the player allows.
  Inline styles are allowed.
- `?room=`, `?server=` and `?connect=` are connection settings, not cvars, and no URL
  parameter binds a key.
- Storage keys and cache names keep their `quake_` prefixes. There is no code to
  migrate them before release.

## Design notes

[games](games.md#librequake) (LibreQuake's download, storage and hosting);
[`apps/edge/client`](../../apps/edge/client/README.md)
(hosting and headers).
