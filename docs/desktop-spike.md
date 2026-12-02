# Desktop spike: Icaro on Deno Desktop

Can the browser client run as a desktop app built with
[Deno Desktop](https://docs.deno.com/runtime/desktop/)? A one-day spike on
2026-11-29: Deno 2.9.8 (the latest release that day), macOS 27.2.1 on Apple
Silicon, the `dev` client at `62e731c` built with `deno task client-build`. A
snapshot. "Measured" below means run on that machine. "Docs" and "upstream
report" mean read, not tried. The prototype is [desktop/](../desktop/).

## Verdict

**Don't ship a desktop build on Deno 2.9.8.** On macOS each backend fails
something a game can't do without:

| Measured on macOS             | WebView (WKWebView)  | CEF (Chromium 149)               |
| ----------------------------- | -------------------- | -------------------------------- |
| Reaches the menu, plays a map | yes                  | yes                              |
| Mouse look (pointer lock)     | **refused**          | granted                          |
| Storage kept after restart    | yes                  | **no: a new profile each run**   |
| `document.fullscreenEnabled`  | **false**            | true                             |
| Audio                         | runs with no gesture | runs after a click               |
| WebRTC, two peers in one page | connects             | **fails without a command flag** |
| `.app` / `.dmg`               | 74 MB / 34 MB        | 316 MB / 151 MB                  |

The page itself needed no change on either, so the idea is sound. WebView's
pointer lock refusal was seen only with automated clicks (section 1). CEF is the
likelier candidate: it grants pointer lock and fullscreen, and Icaro could work
around its lost storage from its own side, while this spike found no workaround
for WKWebView's refusal. CEF also has security problems to solve first (section
1). Wait for upstream fixes or do the storage work below, and meanwhile do only
the steps that help whatever hosts the desktop build. Other shells (Electron,
Tauri and so on) were not evaluated.

After the runs, the maintainer shared another Deno Desktop app of theirs as an
example. It was read, not run, and states no licence, so no code was taken. What
this document takes from it is marked "the example app".

## 1. Does the client run?

Both backends loaded `dist/`, ran the intro page, downloaded LibreQuake into
OPFS (the zips served from a local folder, see below) and played a map: WebView
the lite download (`lq_e0m1`), CEF the full one (`lq_e1m1`). Both also had:
WebGL2 (CEF reports ANGLE on Metal), anisotropic filtering, `WebTransport`,
`RTCPeerConnection`, `DecompressionStream` and `OffscreenCanvas`.

| Feature        | WebView                                       | CEF                                   |
| -------------- | --------------------------------------------- | ------------------------------------- |
| `AudioContext` | `resume()` works with no gesture              | suspended until a click, then running |
| Tracker music  | `import("libopenmpt")` loads                  | loads                                 |
| Pointer lock   | `WrongDocumentError`                          | resolves, canvas locked               |
| Fullscreen     | `document.fullscreenEnabled` is false         | true                                  |
| Gamepad        | `getGamepads` exists, no pad tried            | same                                  |
| OPFS           | kept across restarts                          | lost                                  |
| `localStorage` | kept                                          | lost                                  |
| Service worker | registers, controls the page, fills its cache | registers and controls; cache lost    |
| Quota reported | about 20 GB, `persist()` false                | about 11 GB                           |
| Frames         | about 30/s, maybe throttled (see below)       | about 118/s                           |

Icaro plays tracker music on the main thread
([bgm_tracker.js](../src/platform/browser/bgm_tracker.js)); there is no
AudioWorklet of its own to check. Sound was checked only as the context's state
and clock: nobody listened. Don't read the frame rates as a comparison: why
WebView ran at about 30/s wasn't found, and window throttling wasn't ruled out
(a window launched from a background shell stayed hidden and its animation
frames paused).

**Fullscreen.** Deno 2.9.8's `BrowserWindow`
([its types](https://github.com/denoland/deno/blob/v2.9.8/cli/tsc/dts/lib.deno.desktop.d.ts))
has no call to enter fullscreen, minimise or maximise, which the example app
also notes. With the page's fullscreen disabled in WebView, the game has no way
to fill the screen there. The macOS window button was not tried, and CEF's
fullscreen was only checked as available.

**WKWebView pointer lock.** Four clicks sent by automation, two of them with the
window in the foreground, were each refused with "Pointer lock requires the
window to have focus", while `document.hasFocus()` read true afterwards. The
`laufey_webview` launcher has no symbol for the delegate method through which
WebKit asks its host app to allow pointer lock. That is the likely cause, not a
proven one, and **a click from a real mouse was not tried**. Try one before
ruling WebView out for good.

**CEF pointer lock and audio** were tested with clicks injected through the
DevTools protocol. An upstream report
([denoland/deno#36131](https://github.com/denoland/deno/issues/36131)) says
Chromium shows its "Press Esc" bubble over the app.

### Two things the prototype works around, and one it can't

- **The port changes every launch.** `deno desktop` gives the first `Deno.serve`
  a random port, so the page's origin, and with it all storage, changes each
  run. A second `Deno.serve` with its own port is honoured, so
  [desktop/host.js](../desktop/host.js) redirects the window from the first to
  the second, on fixed port 26137. This is undocumented behaviour. A second copy
  of the app fails with `AddrInUse`. The example app also reports the changing
  port, and keeps its preferences in a file on the Deno side instead of
  `localStorage`.
- **`-basedir` and `-lqmirror`.** The app contains no game data, and the page
  downloads LibreQuake from a path relative to its own origin
  (`static/librequake/v0.09-beta/`). Nothing answers there, so **the prototype's
  Download button fails** unless it is started with `-lqmirror` and a folder
  holding the release zips (a testing aid). `-basedir` skips the download.
- **CEF's profile.** CEF starts with `--user-data-dir=$TMPDIR/laufey_cef_<pid>`:
  a new, empty profile each run, even with the fixed origin. Passing
  `--user-data-dir` to the app did not replace it. Old profiles stay behind with
  their downloads (one here reached 391 MB). Upstream:
  [denoland/deno#35444](https://github.com/denoland/deno/issues/35444) (open,
  covers both; a comment reports the per-PID profile) and
  [#36950](https://github.com/denoland/deno/issues/36950) (an offer to upstream
  a fixed app origin).

### CEF security

Measured on the packaged app:

- Chromium switches given on its command line are obeyed.
  `--remote-debugging-port=9333` opened the DevTools protocol on
  `127.0.0.1:9333`, which gives any local process full control of the page.
- The renderer process runs with `--no-sandbox`. The page parses data from
  strangers (maps, demos, server packets), so this matters.

An upstream report
([denoland/deno#36932](https://github.com/denoland/deno/issues/36932)) says CEF
also connects to Google on its own; not checked.

## 2. Command-line flags

`Deno.args` receives the app's arguments unchanged, run directly or with
`open App.app --args ...`. The docs don't promise this.
[desktop/args.js](../desktop/args.js) turns them into the URL parameters
[url_config.js](../src/platform/browser/url_config.js) already allows, which
checks each value again:

| Argument                        | Page URL                          |
| ------------------------------- | --------------------------------- |
| `-hipnotic`, `-rogue`, `-quoth` | `game=<name>`                     |
| `-game <dir>`                   | `game=<dir>`                      |
| `-base`, `-particles`           | the same names                    |
| `-listen [n]`                   | `listen=n`                        |
| `+map <name>`, `+skill <n>`     | `map=`, `skill=`                  |
| `+<cvar> <value>`               | `cfg.<cvar>=` (listed cvars only) |

Everything else, `+connect` and other commands included, is not passed on.
Measured: `+map`, `+skill`, `+fov` and `-basedir` reached the page. `-hipnotic`
without id's data showed the intro page's LibreQuake fallback, as on the web. A
real engine command line would need `main.js` to take an argv from the host
instead of a URL.

An app opened from Finder gets no arguments, so a shipped build also needs a way
to choose content and a data folder in the game.

## 3. Game data from a folder on disk

**It already works, with no change to `src/`.** With `-basedir` naming the
folder that holds `id1/`, the prototype opens the page with `?base=id1`, and its
server answers `static/pak0.pak` from that folder's `id1/pak0.pak`, with Range
requests. Measured with LibreQuake's own unpacked paks standing in for id's:
`lq_e1m1` was played from the disk paks. id's own data was not tried.

It works partly by luck: the intro page looks for paks in `static/` only on a
local development host ([intro.js](../src/platform/browser/intro.js),
`Intro_LocalPaks`), which `127.0.0.1` is. The server's limits: a fixed list of
game file extensions, no `..` or dot files, only the exact `Host` it was opened
as (so a web page can't reach a player's files by DNS rebinding). It follows
symlinks, matches names as the file system does (an install with `ID1/PAK0.PAK`
needs a case-insensitive disk), and any local process can request those files
while the app runs.

### A `platform/desktop` file layer

The seam is the store [userdata.js](../src/platform/browser/userdata.js) already
has: `{ kind, list, get, put, remove }`, with OPFS and IndexedDB behind it.

- **Deno side** (`server/` or `desktop/`): owns a data folder in the platform's
  application data directory and, read-only, any Quake folders the player
  picked. It serves them to the page over the loopback server. Writes need more
  than the `Host` check: a random per-launch token the page gets at start, and
  an `Origin` check. `BrowserWindow.bind` is the other channel, but moving a 100
  MB pak through it was not tried.
- **Page side** (`src/platform/desktop/store.js`): the same five calls over that
  channel. Following [architecture-plan.md](architecture-plan.md), the entry
  point registers it and `userdata.js` never imports it.
- **LibreQuake** then downloads through this store as it does into OPFS. The
  Deno side has to answer the relative zip path, by fetching the pinned release
  (`librequake.js` already checks its SHA-256).
- **Saves, config and the intro's choices** are in `localStorage`, called
  directly from many files. They need a seam too, or CEF still loses them.
- **Choosing a folder:** `BrowserWindow` has no native picker. The example app
  runs AppleScript's `choose folder` through `osascript` and returns the path to
  the page over `BrowserWindow.bind`. That is macOS only, needs permission to
  run `osascript`, and was not tried here.

This one layer covers CEF's lost storage and the missing zips, and gives a LAN
server the files on disk it reads from.

## 4. Networking

| Measured                                                       | Result                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------ |
| WebTransport with `serverCertificateHashes`                    | both: ready, bidirectional stream opens                |
| WebTransport to a self-signed cert without them                | both fail                                              |
| `ws://127.0.0.1:...` from the page                             | blocked by the client's CSP                            |
| Production lobby from the desktop origin                       | WebSocket upgrade with that `Origin` gets 403 (`curl`) |
| WebRTC loopback in one page, WebView                           | connects                                               |
| WebRTC loopback in one page, CEF                               | fails, with or without STUN                            |
| Same, CEF with `--disable-features=WebRtcHideLocalIpsWithMdns` | connects                                               |

- **WebTransport** works as a platform feature. The engine passes no certificate
  hashes ([net_webtransport.js](../src/platform/browser/net_webtransport.js)),
  so it can't join a server with a self-signed certificate. A browser accepts
  hashes only for short-lived ECDSA certificates; one valid for 10 days was used
  here.
- **CSP.** The prototype sends `dist/_headers` unchanged, whose `connect-src`
  allows only `https:` and `wss:`. A desktop build needs its own policy for
  plain WebSocket servers and a local lobby.
- **Rooms.** A page on `127.0.0.1` counts as local, so the default lobby is
  `localhost`. The production lobby refuses the desktop origin, and its
  Turnstile hostname list wouldn't match either. **No room was hosted or
  joined.**
- **CEF WebRTC.** The same loopback connects in WebView and in an ordinary
  Chromium. In Deno's CEF the peer's `.local` (mDNS) candidate never registers,
  and turning mDNS hiding off fixes it. Why resolution fails is unknown. It may
  stop LAN peers connecting; peers across the internet were not tried.

### Running the server from the same app

`server/game_server.js`, built as **its own** desktop app
(`--config server/deno.json --unstable-net`, paks read from disk through
`-pak`), started, spawned a map, listened for WebTransport on the requested UDP
port, and accepted sessions from both backends' pages. Those were bare
WebTransport sessions, not engine clients joining a game.

The first-`Deno.serve` rule hits the server too: `-wsport 47995` listened on a
random port instead. One executable running both client and server was **not
tried**. It would need the window's two `Deno.serve` calls to come first, and
the server in a subprocess or worker (`game_server.js` runs only as an entry
point today). The app created no `BrowserWindow`, but window objects existed;
none was on screen when checked. A headless dedicated server is better served by
`deno run` or `deno compile`.

## 5. Packaging

| Measured (`.app` includes the 8.2 MB client) | Size            |
| -------------------------------------------- | --------------- |
| WebView `.app` / `.dmg`                      | 74 MB / 34 MB   |
| CEF `.app` / `.dmg`                          | 316 MB / 151 MB |
| WebView, Windows x64 (folder, cross-built)   | 86 MB           |
| WebView, Linux x64 (folder, cross-built)     | 86 MB           |

- `--compress` didn't change the WebView `.app`'s size or its library's.
- **Cross-builds** for Windows and Linux built from macOS. Neither was run, and
  CEF was not cross-built. Windows then uses WebView2 and Linux WebKitGTK, so
  none of the macOS results carry over. Upstream reports WebView2 failing when
  installed under Program Files
  ([denoland/deno#36768](https://github.com/denoland/deno/issues/36768)).
- **Signing.** The default is ad-hoc: `codesign --verify` passes and Gatekeeper
  (`spctl`) rejects the app. Docs: `desktop.macos.codesignIdentity` in
  `deno.json` signs with the hardened runtime and a timestamp; notarising
  (`notarytool`, `stapler`) is manual; Windows signing is external. None was
  tried. `deno task desktop` uses `--no-config`, so signing needs a desktop
  config file first.
- **Signing needs a second pass,** according to the example app, which sets its
  backend, identifier, icon, identity and output in `deno.json`'s `desktop`
  block. It reports that `deno desktop` signs with the hardened runtime but
  without the `com.apple.security.cs.allow-jit` entitlement V8 needs. Its script
  signs again with it (for CEF, the renderer helper first, then the app), checks
  the result, and only then notarises, staples and runs `spctl`. Its CI does
  this on a version tag, with the certificate in repository secrets. Not tried
  here.
- **Identity.** The bundle identifier comes from the output name
  (`com.deno.desktop.icaroengine`). Set `desktop.app.identifier` before any
  release: macOS keys permissions, and probably WebView storage, on it. The
  generated `Info.plist` asks for microphone, camera, audio capture and
  Bluetooth with usage strings Icaro doesn't need, and has no local network
  string. Replacing it is
  [an open request](https://github.com/denoland/deno/issues/35980).
- **Auto-update** (docs only): `Deno.autoUpdate` reads `latest.json` and applies
  binary patches to the runtime library, with an optional Ed25519 signature and
  rollback. macOS and Linux only. Require the signature if it is ever used.
- **Build paths.** The compiled library contains absolute paths from the build
  machine. Build releases in CI.
- **No game data.** `--include` embeds files inside the runtime library, so
  searching the `.app` can't show what's in it. The check that counts: the
  included folder, `cloudflare/client/dist` (76 files), has no `.pak` and no
  LibreQuake file, and the build log's list of embedded files is that folder and
  `desktop/`'s four modules. (CEF's own `.pak` files are Chromium resources.)

## 6. Licensing

Facts for someone to decide on; not legal advice.

- Icaro states **GPL version 2** (README). A distributed desktop build must
  offer its complete source. Some ported files are "version 2 or later";
  `three-quake`'s licence file is version 2.
- **laufey, the launcher in every desktop app, is
  [Apache-2.0](https://github.com/littledivy/laufey/blob/v0.7.0/LICENSE).**
  [THIRD_PARTY.md](../THIRD_PARTY.md) already records, for the MCP SDK, that the
  FSF doesn't consider Apache-2.0 compatible with GPL version 2. The SDK is not
  shipped with the client; laufey would be. It is a separate launcher that loads
  the Deno runtime library, which holds the client as embedded files that the
  web view runs. Whether that makes one combined work is the question to answer
  **before distributing a binary**. The runtime's Rust crates, some of which may
  be Apache-2.0 only, were not audited.
- **The built apps carry no licence notices:** no licence, notice or credits
  file in the `.app` or in the cached backends. A binary would have to add, at
  least: Icaro's GPL text and a source offer; the client's vendored licences
  where a player can read them (today they are only inside the library, with
  `dist/`); Deno (MIT) and V8 (BSD) and the crates compiled in; laufey
  (Apache-2.0); the operating system's web view needs none.
- **CEF** adds its own
  [BSD licence](https://github.com/chromiumembedded/cef/blob/master/LICENSE.txt),
  which requires its notice with binaries, and Chromium's many third-party
  licences (normally shipped as a credits file). The WebView backend uses the
  system's WebKit and bundles no browser engine.

## What wasn't tried

- A real mouse or keyboard: pointer lock on WebView, mouse movement while locked
  on either, key capture, fullscreen.
- A gamepad (none available), XR, and listening to the sound.
- An engine client joining a server, a room through any lobby, WebRTC between
  two machines.
- Client and server in one executable.
- Windows, Linux and Intel macOS at run time; CEF cross-builds.
- Developer ID signing, notarisation, auto-update.
- The final `deno task desktop` app was launched and served the page and a disk
  pak, but its window wasn't looked at. The map runs above used test builds that
  added a remote control to the same `desktop/host.js`.

## Running the prototype

```bash
deno task desktop
```

```bash
open desktop/build/IcaroEngine.app --args -basedir /path/to/quake +map e1m1
```

`/path/to/quake` is the folder that holds `id1/`. The task builds the WebView
backend, where mouse look was refused in these tests. For CEF, run
`deno task client-build`, then the task's `deno desktop` command with
`--backend cef` and another `-o` name (the first build downloads CEF). The
browser build and the servers are unchanged, and CI builds none of this.

## Next steps, one PR each

Useful whatever the shell:

1. **A store seam in `userdata.js`:** let the entry point supply the store. The
   browser keeps OPFS and IndexedDB.
2. **A settings seam:** put saves, config and the other `localStorage` uses
   behind one module.
3. **Certificate hashes in `net_webtransport.js`,** from a trusted source only
   (the player or the lobby), never a plain URL parameter.

Then, before more desktop work, **re-test the two blockers** on the next Deno
release (CEF keeps its profile; WKWebView grants pointer lock to a real click)
and try a WebView build on Windows.

If one backend passes, or CEF with Icaro's own storage is chosen:

4. **The disk store** (section 3), with LibreQuake downloaded through it.
5. **A desktop CSP and lobby decision:** which servers the app may reach, and
   whether the production lobby accepts it and how without Turnstile on a
   `127.0.0.1` page.
6. **LAN hosting:** the server as a subprocess of the app, from the menu.
7. **Release packaging,** after the licence question is answered: notices, a
   fixed identifier, no remote debugging switches and a sandbox if CEF allows,
   signing (with the `allow-jit` pass), notarisation, CI builds, and only then
   auto-update.
