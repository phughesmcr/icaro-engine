# Web

The browser build: the launcher, how game content is downloaded and stored,
the installed app (PWA), and static hosting. Phones and headsets are on
[mobile](mobile.md).

## In the code

- `src/platform/browser/`: `intro.ts` (the launcher), `librequake.ts`
  (download and install), `userdata.ts` (the player's own data),
  `url_config.ts`, `pwa_launch.ts`, `a11y_mirror.ts`.
- `src/platform/librequake_release.ts` and `pak_prefetch.ts`.
- `apps/web/`: `index.html`, `sw.js`, `manifest.webmanifest`, `src/` (the
  page's own TypeScript).
- `tools/client-build/` (the client build), `apps/edge/client/` (the site's
  Worker), `apps/edge/librequake/` (the zips).
- Tests: `tests/platform/browser/`, `apps/web/tests/`.

## Features

| Feature | Status | Notes / PR |
| --- | --- | --- |
| Launcher: Icaro's base in one press; LibreQuake, own data, rooms | done | #503, #526, #534, #546 |
| Icaro's paks prefetched after first paint, not under Save-Data | done | #513 |
| LibreQuake lite or full, downloaded once from a pinned release | done | resumes and checks the hash; #264 |
| Your own paks and mods, added on the launcher or in Options | done | OPFS, else IndexedDB; #240, #526 |
| Export and import saves, configs and demos | done | #240 |
| Zips and a mod's loose files in the data pickers | missing | they take paks, saves, configs and demos |
| `?base=`, `?game=` and `?cfg.<cvar>=`, through an allowlist | done | #276, #277 |
| Confirm before joining the lobby a link names | done | #610 |
| One-module bundle with vendored libraries, no CDN | done | #332, #334, #338 |
| Offline play and repeat launches from a service worker | done | #205, #488, #496 |
| Music cached once played | done | #232, #537 |
| Install manifest, icons, splash screens, relaunch | done | #227, #555; relaunch is Chromium only; no screenshots (LibreQuake art), link previews use the icon (#1033) |
| Screen reader mirror of messages and the open menu | done | #559; reads only the menu port (`GameClient.menuState`), where every menu a player can reach has rows; a slider reads as a percent, or as the text its page prints (Advanced), a menu with no cursor row (credits, quit) is read out whole, a help page by its number |
| Static hosting on Cloudflare, LibreQuake from R2 | done | `deno task client-build` |

## Open issues

- Firefox and Safari on a Mac haven't been run. Safari on an iPhone 11 plays on
  both renderers
  ([browser-check-2026-12-15-iphone](../archive/browser-check-2026-12-15-iphone.md)).
  Playwright's WebKit does too, without errors; its Firefox wouldn't start
  ([browser-check-2026-12-11-webkit](../archive/browser-check-2026-12-11-webkit.md)).
  (unchecked)
- WebKit logs "Game data: The operation failed for an unknown transient
  reason" when OPFS won't open, though the IndexedDB fallback works
  (`udOpenStore`, `src/platform/browser/userdata.ts`).
- A deployed build's CSP, compression and CDN caching haven't been checked.
  (unchecked)
- Offline play hasn't been rechecked on a device since the libraries were
  vendored and bundled. A track never played isn't cached. (unchecked)
- Not tried: a real gamepad or VoiceOver on the launcher, and sound after a
  start made with a gamepad alone, where nothing asks for a tap or key.
  (unchecked)
- The dev server sends no Content Security Policy: the web's is in the built
  `_headers`.

## Projects

None is planned. The bundle's deferred lazy loads are on [perf](perf.md). A
live room behind the launcher, in place of the still, was left for later.

## Decisions

- Nothing of LibreQuake's or a player's is fetched before a button is pressed;
  only Icaro's two paks are.
- The site serves no id data, apart from Quake's public-domain palette in
  Icaro's base pak. A player brings their own, which stays on their device.
- `connect-src` allows any `https:` or `wss:` host, because `?server=` may name
  any lobby; styles allow inline.
- `?room=`, `?server=` and `?transport=` are connection settings, not cvars,
  and there is no `?bind.` form.
- No migration code before release: storage keys and cache names stay as they
  are, `quake_` prefixes included.

## Design notes

- Client flags: `?base=librequake|id1|rerelease|icaro`, and `?game=<dir>` (repeat it to stack directories, in mount order). Desktop: `-base`. URL parameters use an explicit allowlist.
- Dev servers in `.claude/launch.json`: `static`, `client-worker` (`8788`), and `lobby` (`4433`, needs `apps/room-server/{cert,key}.pem`).
- Launcher art (backdrops, PNG icons, iOS launch images) is drawn by `content/base/gen/launcher_art.js` and never committed. The dev server builds it in memory, so restart it after changing its sources; `client-build` writes it into `dist/`.


[librequake-content](../librequake-content.md) (the launcher's rules, storage,
hosting, CSP); [intro-design](../design/intro-design-2026-12.md);
[`apps/edge/client`](../../apps/edge/client/README.md) (hosting and headers).
