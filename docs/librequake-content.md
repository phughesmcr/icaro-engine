# LibreQuake as the standard content

Status (checked at `dev` `3603119`, 2026-11-27): built.
`src/platform/browser/intro.ts` (the launcher),
`src/platform/librequake_release.ts` (the pinned release and its unpacking, split
out in #676), `src/platform/browser/librequake.ts` (download, check, install) and
the hooks in `src/app/main.ts` (#571), `src/platform/browser/userdata.ts`,
`src/core/pak/pak.ts`, `src/platform/browser/audio/cd_audio.ts` and `sw.js`. The release zips are served from
R2 by `web/librequake_worker/` (see Hosting). The maintainer reports the live
site deployed and verified; on 2026-11-27 a range request for `full.zip` on
`quake.anglezarke.games` answered 206 with its pinned size, and a `HEAD` for
`lite.zip` answered 200 with its own. The download itself wasn't rerun in a
browser for this status. The repository ships no pak: id's shareware
`static/pak0.pak` was removed, and the tests, benchmarks, servers and game-room
image run LibreQuake too (`deno task fetch-data`, `gamedata/game_data.ts`; local
data lives in the data folder outside the repository, `gamedata/data_dir.ts`;
both were in `server/` until #666).

[LibreQuake](https://github.com/lavenderdotpet/LibreQuake) is a free replacement
for id1's data: art and maps under the BSD 3-clause licence, QuakeC under the
GPL-2. A new player in the browser starts in Icaro's base and is offered it,
downloaded once and kept in the browser's storage. A player's own id1 paks (shareware or registered,
added on the launcher or in Options, Game data) still work and can be chosen
instead; the site serves no id pak.

## The launcher and the gate

`src/app/main.ts` waits on `introGate` before it loads any game data. Once the launcher
is painted, the page fetches Icaro's own paks: the engine pak
(`static/icaro/engine.pak`), and the base pak (`static/icaro/id1/pak0.pak`) when
the base's Play is on the page. It fetches neither when the browser reports
Save-Data, or after a button has been pressed. LibreQuake and a player's own
data are never fetched before a person presses a button, so crawlers, link
previews and other bots that load the page download neither the zip nor id's
paks (on a local development host the gate may send a HEAD for the id1 paks and
for LibreQuake that the dev server finds in the data folder; see below). `sw.js`
caches no pak of LibreQuake's or a player's: those live in the browser's
storage. The only paks it keeps are Icaro's own two, and on a fork's
`client-build-game` build the game directory's paks it lists in `GAME_PAKS`.

What a launch starts (`introWant`):

1. `?base=` in the URL: `librequake`, `rerelease`, `id1` for id's data that the
   player has added (see below), or `icaro` for Icaro's own base
   ([base-content.md](base-content.md): a pak built from `base/`, which the dev
   server and the built client serve). `icaro` downloads nothing but its pak.
2. Otherwise `?game=` means id's data: mission packs and add-ons need it.
   `?room=` and `?map=` mean LibreQuake: lobby rooms run its maps, and agent
   links such as `?map=lq_e1m1` name its maps.
3. A link that asks for id's data when none is stored says so, offers LibreQuake
   and takes the player's `.pak` files: id's, a mission pack's, the rerelease's
   or a mod's (see Your Quake data below).
4. Otherwise the person's last pick on the launcher or in the Game data panel
   (`localStorage` `icaro_content`: `icaro`, `librequake` or `id1`). A pick of
   `id1` with nothing stored falls back to LibreQuake.
5. Otherwise LibreQuake for someone who has played here before (`icaro_played`),
   and Icaro's base on a first visit.

"Stored" also covers a developer's own paks: on a local development host
(`localhost`, `127.0.0.1` or `[::1]`, never another), when no id1 pak is stored
and the URL names no base or `?base=id1`, the gate sends a HEAD for
`static/pak0.pak` and then `static/pak1.pak` (`introLocalPaks`, 2 s timeout;
the dev server answers them from `id1/` in the data folder). A pak there counts
as id's data; an HTML answer or an error doesn't.

"Installed" likewise covers LibreQuake served by the development server: on such
a host, when LibreQuake isn't stored and the URL names no base or
`?base=librequake`, the gate sends a HEAD for `static/librequake/id1/pak0.pak`
(`introLocalLibreQuake`, same rules), which the dev server answers from
`librequake/id1/pak0.pak` in the data folder (`$ICARO_DATA`, else `~/.quake/`),
where `deno task fetch-data` puts it. If it is served, the game reads LibreQuake
from there by URL, as it does when nothing is stored, and nothing is downloaded
into the browser. Storage is per origin and each dev-server port is a new
origin, so without this every new port (each worktree's preview, with
`autoPort`) downloaded the zip again.

The launcher is skipped only when a person has pressed a button on this device
before (`localStorage` `icaro_played`, written only by a click) and what the
launch wants needs no download; `?launcher=1` shows it anyway. So it also comes
back, with LibreQuake's button focused, when the browser has evicted LibreQuake.
One Icaro deviation, on a local development host only: a `?map=` link (as agents
use) to LibreQuake that the host serves starts without the launcher on a first
visit too, and writes no `icaro_played`.

A bare launch shows a card each for Icaro's base ("Play"), LibreQuake (the full
download and the lite one, or "Play LibreQuake" once it is installed), the
player's own data (below) and multiplayer (below). There is no shareware button.
A link shows only what can start it, and says why when it picks LibreQuake. The
one button for what a plain launch would start has the focus, so Enter starts
it. While the launcher is up the viewport allows zooming; the game's viewport is
restored when it starts.

## Multiplayer

The card takes a room code (6 letters and digits for a lobby room, 8 for a room
hosted in a browser, typed in either case) and loads the page again at `?room=`,
keeping `?server=` and `?transport=`. That is a room link like any other: with
LibreQuake here the game starts and joins, else the link's page offers the
download first (`icaro_played` is written only in the first case). Hosting and
browsing rooms stay in the game's Multiplayer menu. A `?room=` link that shows
the launcher, as on a first visit, has a Multiplayer card with its code, when it
is a code's shape (an 8-character one in upper case), and no field. As with a
code typed in the Join menu, a lobby without a Turnstile check answers a
6-character code it doesn't know by starting a new room under it.

## Your Quake data

The card takes `.pak` files from a file picker or, where there is a mouse or
trackpad, dropped anywhere on the page; saves, configs and demos need the
running game (Options, Game data). Paks are placed by what they hold. A mod's
pak holds nothing that names its game directory, so the player types the folder
name first (a name `?game=` accepts), and every pak added then goes to
`static/<folder>/`: `pakN.pak` keeps its number, any other name is its
`pak0.pak`. Zips and loose files aren't taken. The Game data panel has the same
field.

Under it, "Your games" lists what the stored paks can start (`udPlayOptions`,
the panel's Play buttons): id's Quake, the mission packs and mods over it, and
the rerelease and its add-ons. LibreQuake keeps its own card. A mod needs the
registered game (`pak0.pak` and `pak1.pak`), since the shareware game stops on
modified content. id's Quake starts in the page; the others name their game in
the address (`?game=`, `?base=rerelease`), so the page loads again. Only
`icaro`, `librequake` and `id1` are remembered as a pick.

The main menu's last row, Launcher (the `menu_launcher` command, which a server
can't run), loads the page again at `?launcher=1` without the parameters that
name content or a connection. It asks first while a game is on. It is an Icaro
addition, below Quit.

## Full or lite

Both are pinned in `LQ_RELEASES` (`src/platform/librequake_release.ts`),
v0.09-beta:

| Release    | Zip                      | Unpacked | Contents                                                     |
| ---------- | ------------------------ | -------- | ------------------------------------------------------------ |
| `full.zip` | 115,678,161 bytes        | 249 MB   | Episodes 0 to 4, the `lqdm*` deathmatch maps, music, configs |
| `lite.zip` | 55,987,573 bytes (56 MB) | 79 MB    | Episode 0 only, music                                        |

Full is the main button; lite is the second, for slow or metered connections.
Each zip's SHA-256 is pinned beside its size. `docs/branding/` inside the zip is
skipped. Moving to a newer release means new sizes, hashes and a new
`LQ_DOWNLOAD_BASE` folder.

## Download, resume and check

- The zip is fetched in one request and written to the store in 8 MiB parts
  (`librequake/download/<variant>-<version>/<offset>`), so a download that stops
  keeps what it got.
- Pressing the download button again resumes with `Range: bytes=N-`. A 206
  carries on; a 200 (the server ignored the range) starts again from zero; a 206
  whose `Content-Range` starts elsewhere is an error. "Pause download" on the
  page aborts the request, keeping the parts.
- When every byte is there, the parts are hashed in one `crypto.subtle.digest`
  call. A mismatch removes the parts.
- zip.js unpacks the zip (`import("@zip.js/zip.js")`, loaded only now, with web
  workers off so it uses the browser's own `DecompressionStream`). Each file is
  stored under the URL `?base=librequake` would fetch,
  `static/librequake/id1/<path>`, lower-cased, and paths that aren't plain
  relative names are skipped.
- `librequake/manifest.json` is written last, and nothing is used without it, so
  an unpack that stops part way leaves nothing half installed. Then the parts
  are removed.

Memory: the hash reads the whole zip at once (116 MB for full), and the paks are
opened from the store as Blobs, so a large pak is read lazily, as with a
player's own paks.

## Storage and quota

The store is `src/platform/browser/userdata.ts`'s (OPFS, or IndexedDB where OPFS
is missing). Before the download, `navigator.storage.estimate()` must show room
for the rest of the zip plus the unpacked files (full: 365 MB in all); if it
doesn't, the page says how much is needed and nothing is fetched. A
`QuotaExceededError` later (during the download or the unpack) is reported the
same way, and the unpacked files are removed. The page asks for persistent
storage (`navigator.storage.persist()`) when the download starts; a refusal
changes nothing, but the browser may then evict the data under storage pressure,
and the page offers the download again. If the store can't be opened at all, the
page still offers id's data.

The Game data panel (Options) shows LibreQuake's state (installed, or the part
downloaded), its size, and a Remove button, which deletes the manifest first.

## Hosting

GitHub's release downloads can't be fetched by the page: `github.com` answers
with a 302 to `release-assets.githubusercontent.com` without an
`Access-Control-Allow-Origin` header, so a browser's `fetch` fails (checked in a
Chromium browser on 2026-11-26). The client Worker's static assets can't hold
the zips either (25 MiB a file).

The download URL is one constant, `LQ_DOWNLOAD_BASE` in
`src/platform/librequake_release.ts`, relative to the page:
`static/librequake/v0.09-beta/`, then `full.zip` or `lite.zip`. The game's own
origin serves that path from an R2 bucket through the Worker in
`web/librequake_worker/` (its README gives the bucket, upload and deploy steps).
Its route, `quake.anglezarke.games/static/librequake/*`, runs in front of the
client Worker's Custom Domain on the same hostname (Cloudflare's
[Custom Domains page](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/),
"Interaction with Routes"), so the download is same-origin and needs no CORS.
The Worker answers `GET` and `HEAD` for the two zips only, with 206 and
`Content-Range` for a `bytes=` range, 416 for one past the end, and `ETag` and
the other validators for conditional requests; R2's egress is free, and the two
zips fit its free storage many times over.

Moving the zips to another host means pointing the constant at an absolute
`https:` URL on a host that sends `Access-Control-Allow-Origin` for the game's
origin. A `bytes=N-` range is a CORS-safelisted request header, so no preflight
is needed. The host should also send
`Access-Control-Expose-Headers:
Content-Range`; without it, a 206 is trusted as
starting at the right place and the hash check catches a bad resume.

`web/build/build.js` denies `static/librequake/` (it is gitignored too),
so the zips and unpacked files never reach the static assets, and `sw.js` passes
`static/librequake/` through without caching (the store already keeps it).

The desktop app has no Worker in front of it, so its loopback server
(`desktop/files.js`) answers the same path. Without `-lqmirror` it streams the
pinned `full.zip` or `lite.zip` from the GitHub release, following the redirect
and passing the page's `Range` on; the page checks the SHA-256 as everywhere
else (**Done (#499)**).

For local testing, put `full.zip` and `lite.zip` in
`~/.quake/librequake/v0.09-beta/` and run `deno task serve`; Vite's dev server
answers `/static/librequake/v0.09-beta/` from there and honours `Range`.
`deno task fetch-data` puts `full.zip` there, checked against its pin, and
unpacks it into `~/.quake/librequake/id1/` for the tests and servers
(`--variant lite` replaces that with lite's).

## Content Security Policy

Since (checked at `dev` `409254d`, 2026-11-28): zip.js is vendored in
`web/static/vendor/` (#332; `web/` since #571), with its `zip-module.wasm`, which it fetches when the
browser can't inflate natively, and #334 removed jsDelivr from `script-src`.
Both load from this origin. #332 read CRC-checked entries from a local
`lite.zip`, natively and through the wasm, in the desktop app's browser pane on
`deno task serve`, which sends no CSP; it didn't rerun the full download and
install, and neither load was tried under the built CSP or on the deployed site,
which needs a client redeploy. The next paragraph is as first written;
`cloudflare/client/build.js` is now `web/build/build.js` (#668).

No change was needed (`web/build/build.js`, `Client_Headers`).
`connect-src 'self' https: wss:` covers the download from this origin or any
`https:` host. zip.js is vendored (`web/static/vendor/`) and loads from this
origin through the import map with an integrity hash, and the import map's own
hash is computed by the build. `worker-src 'self'` is why zip.js's web workers are
off. Stored music plays from `blob:` URLs, which `media-src` allows. Checked
under `wrangler dev` (the `client-worker` preview): zip.js loaded, and the
download's 404 was reported on the page with no policy violation.

Later, #301 added `'wasm-unsafe-eval'` to `script-src`, for the tracker music
player (#300), not for the download. It wasn't checked on the deployed site,
which needs a client rebuild and redeploy to get it, and the player wasn't tried
under the built `_headers`.

## Not covered

- LibreQuake's configs: `set`, `seta` and its key names are accepted (PR #263);
  `if` and `serverinfo` are not, and print harmless messages. The `contrast` and
  `gl_overbright_models` cvars they set exist since PRs #272 and #269. Loose
  cfgs in its `id1/`, such as the style configs, can be `exec`ed (PR #281), and
  the `r_scale`, `r_softemu` (PR #289) and `hudstyle` (PR #290) cvars those set
  exist.
- Demos: `demo2.dem` plays since the message limits were raised (PR #262), and
  `demo3.dem` (protocol 999) since the client reads 999 (PR #278). A demo whose
  map still has to be fetched waits for it (PR #282).
- Darkness: the engine's causes were fixed by the overbright and lightmap colour
  space changes (PRs #269 and #272). PR #272 found `lq_e1m1` still dark after
  them, because its lightmaps are dark.
- Lobby rooms run LibreQuake full's maps. A player with lite who joins a room on
  `start` gets lite's `start.bsp`, which differs from full's. Joining a room
  from the menu during a LibreQuake game is untested.
