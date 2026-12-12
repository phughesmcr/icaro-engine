# Desktop

Archived. Electron left `dev`. The branch `archive/desktop-electron` keeps the
app as it was. The PWA covers a desktop browser meanwhile. This page is not
updated.

It was an Electron app that served the built client from a loopback server and
showed it in a sandboxed window. `deno task desktop` built and opened it.

## In the code

- `desktop/`: `main.js` and `host.js` (the app), `files.js` (the server),
  `store.js` (settings and saves), `args.js`, `security.js`, `preload.cjs`.
- `src/platform/desktop/adapter.ts`: the client's side of the bridge.
- Tests: `desktop/tests/`, `tests/platform/desktop/`.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| Sandboxed single-instance window over the built client | Icaro | done | #341 |
| Settings and saves as files in the app's data folder | Icaro | done | #341, #637 |
| LibreQuake fetched by the app, or read from `-lqmirror` | Icaro | done | #499 |
| Your own Quake folder, `-basedir` (read-only) | id | done | |
| Command-line flags and `+` commands | id | partial | a fixed list of flags: `-safe`, `-nosound`, `-nomouse` and `-nojoy` take effect; `-heapsize`, `-zone`, `-surfcachesize`, `-cachedir`, `-minmemory`, `-nolan`, `-noudp`, `-noipx`, `-nocdaudio`, `-stdvid` and `-dibonly` are accepted and ignored; others are ignored with a message. `-condebug`, `-dedicated` and the window-size flags are not yet ported |
| `game <dir>` while running | QS, IW | missing | says to restart with `-game` |
| `-renderer`, `-certhash` | Icaro | done | |
| `-width`, `-height` (window size), `-conheight` (`scr_conheight`); `-window`, `-conwidth`, `-bpp` accepted | id, QS | done | the desktop window already starts windowed; the browser has no equivalent, so no URL parameters |
| Installers or packaged builds | Icaro | missing | no packager is set up |

## Open issues

- `args.js` parses the command line on its own, not through a parser shared with
  the web and the servers.
- CI runs on Ubuntu only and never starts Electron, so macOS and Windows are
  untested there.
- Load time of the built client in Electron is unmeasured. (unchecked)

## Decisions

- Electron, not Deno Desktop: the spike (#340) advised against shipping on Deno
  2.9.8, and #341 built the Electron host.
- No service worker: the app reads from disk, on a new loopback port each
  launch.
- A desktop build that is distributed must offer the engine's source (GPL-2.0).

## Design notes

[desktop-spike](desktop-spike.md);
[intro-design](../design/intro-design-2026-12.md), the launcher.
