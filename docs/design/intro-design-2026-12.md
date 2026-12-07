# Intro page, first run and the engine pak

Design, 2026-12-03, checked at `dev` `36ff57f`. Step 1 (ship the base) is built
(**Done (#488)**): the built client ships the base pak, and `?base=icaro`
replays offline instead of stopping with `W_GetLumpinfo: conchars not found`.
Step 2 (smoke) is built too (**Done (#493)**), and so is step 3, the engine pak
(**Done (#496)**): it is built (`base/gen/engine_pak.js`; it and `launcher_art.js` were in
`tools/base/` until #665), mounted below every
game's paks by `COM_AddEnginePak`, and draws the main menu's Continue row; it is
served in dev, deployed by `client-build` and kept offline by `sw.js`. Step 4,
the launcher, is built (**Done (#503)**, `src/platform/browser/intro.ts`): Play
starts Icaro's base, the launch table is implemented, `icaro` is a remembered
pick and `?launcher=1` shows it again. Step 10, the desktop first run, is done
(**Done (#499)**): with a fresh profile the app opened no window at all
(`desktop/main.js` awaited `app.whenReady()` at the top level), and with that
fixed the LibreQuake download was a 404 as suspected. Without `-lqmirror` the
host now streams the two pinned zips from the GitHub release, Range included;
the page's SHA-256 check is unchanged. Step 5, fast Play, is built (**Done
(#513)**): once the launcher is painted it fetches the engine pak, and the base
pak when the base's Play is on the page, unless the browser reports Save-Data;
the engine takes those bytes. The base pak is asked for without Range, so it
comes compressed with or without `sw.js`, and the progress bar measures a
compressed download by the pak's own header. On the slow-phone profile (1.6
Mbit/s, 150 ms, 4x CPU, local server), press Play to engine up went from 7.5 s
to 3.7 s when pressed as soon as the button shows, and from 5.1 s to 0.56 s when
pressed 8 s later. Step 6, your data and library, is done (**Done (#526)**;
`intro.ts`, `userdata.ts`, `menu.ts`): the launcher takes paks from a picker or
drag and drop, lists the games the stored paks can start, and the main menu's
last row, Launcher, goes back to it. A mod is added by typing its folder name;
it needs the registered Quake. The missing-data page takes the same `.pak`
files, now including a mod's (no zips, loose files, saves, configs or demos).
Step 7, the multiplayer card, is done (**Done (#534)**; `intro.ts`): a room code
field on the launcher goes to `?room=`, and a room link that shows the launcher
has a card with its code. Hosting and browsing rooms stay in the game's menus.
Step 8, the gamepad and accessibility pass, is built (**Done (#546)**;
`intro.ts`): the D-pad, left stick and arrow keys move between the launcher's
controls, A or Start presses one when let go and B pauses a download; Tab stays
inside; cards, fields, statuses and the progress bar are named for screen
readers; text zooms to 200% and reduced motion is honoured. Checked in Chromium
with a stand-in pad: a real gamepad and VoiceOver are still untried. Since #548
the engine reads the pad's buttons every frame, so Start opens the menu from the
title console after the launcher hands over; a pad-only start's audio is still
untried, and nothing asks for a tap or key. Step 9, the art, is done (**Done
(#555)**, `tools/base/launcher_art.js`): the launcher's backdrop is a still of
the base's start room, one image per orientation (10 kB and 8 kB, fetched by
CSS, kept offline), and the icons and iOS launch images are drawn at build time
instead of committed. It adds about 0.1 kB gzip before first paint. Every step
is now built. The measurements of the first visit describe `dev` before step 1,
and the "Desktop app" paragraph under "What each visitor sees" describes `dev`
before step 10.

The design follows three decisions of the same day (`../base-content.md`,
"Decisions, 2026-12-03"): a first visit starts in Icaro's base and offers
LibreQuake, with the intro page much improved and nothing off the table; there
is an Icaro engine pak below `id1`; and the art stays generated for now.

**Recommendation in short:** make the intro a light HTML launcher in the entry
chunk, with Icaro's base as the primary **Play** and everything else beside it.
Ship the base first, compressed and cached for offline use. Add a small engine
pak mounted lowest of all paks. Don't boot the engine before the player has
chosen content.

## Today

### How it was measured

`deno task client-build`, served by a throwaway local server (gzip for text and
WASM; paks, zips and PNGs uncompressed; no CSP) holding `dist/`, a locally built
base pak (the built client doesn't ship one) and the LibreQuake zips, on a host
that is not a "development host", so the intro behaves as it does in production.
Playwright's Chromium on an Apple Silicon Mac. "Phone" is the Pixel 7 emulation
at 393×852; "slow" adds 1.6 Mbit/s, 150 ms latency and a 4× CPU throttle.
"Engine up" means the loading bar is gone, a renderer exists and two frames have
run. The service worker was off except in the offline test.

**Not verified:** a real phone, Safari, Firefox, the live site, the CDN's
compression and headers, the desktop app (read from its code only), downloads
over a real network, a real gamepad and a screen reader.

### Sizes

| File                       |      Raw |   gzip |
| -------------------------- | -------: | -----: |
| `index.html`               |    11 kB |   2 kB |
| entry chunk (intro)        |    64 kB |  23 kB |
| engine chunk               |   858 kB | 281 kB |
| three.js                   | 1,112 kB | 300 kB |
| libopenmpt (tracker music) | 1,809 kB | 553 kB |
| zip.js, nipplejs           |   134 kB |  46 kB |
| base pak                   |   825 kB | 130 kB |
| LibreQuake, full           |        — | 116 MB |
| LibreQuake, first episode  |        — |  56 MB |

The base pak shrinks to 91 kB with Brotli. My server sent it uncompressed;
whether the CDN compresses a `.pak` was not checked.

### Timings

| What                                       | Desktop |    Phone | Slow phone |
| ------------------------------------------ | ------: | -------: | ---------: |
| Intro button visible (median of 5)         |   48 ms |    51 ms |     761 ms |
| `?base=icaro`: Play to engine up (of 3)    |  142 ms |        — |   7,806 ms |
| LibreQuake full: download, check, unpack   |  1.46 s |        — |          — |
| LibreQuake full: then engine up            |  0.49 s |        — |          — |
| LibreQuake lite: download, check, unpack   |  0.66 s |        — |          — |
| LibreQuake lite: then engine up            |  0.94 s |        — |          — |
| Return visit, full installed, to engine up |  491 ms | 1,479 ms |          — |
| Return visit, lite installed, to engine up |       — |   856 ms |          — |

The phone return visits had the 4× CPU throttle and no network throttle. The
four LibreQuake download rows are single runs over loopback, so don't compare
full with lite from them. Transfer time alone, computed: full is about 580 s at
1.6 Mbit/s and 46 s at 20 Mbit/s; lite about 280 s and 22 s. Unpacked, full
takes 249 MB of browser storage and lite 79 MB. On the phone emulation at 4×
CPU, check and unpack took 4.4 s (full) and 2.0 s (lite).

The slow `?base=icaro` figure was timed from a click made after the page's
`load` event, so the engine and three.js (610 kB with the intro) had already
arrived. About 4.1 s of it is the 825 kB pak. **So the base is not instant on a
slow link today.** With the 130 kB gzip pak the same start would take about 4.3
s, and with the pak already fetched about 3.7 s (both computed, not measured).

### What each visitor sees

**First visit.** A black page, a headline, two buttons: LibreQuake full (116 MB)
or first episode (56 MB). The engine and three.js download behind it with no
button pressed.

![First visit, desktop](intro-design-2026-12/first-desktop.jpg)

**Return visit.** After one Play on this device, with the data installed, the
intro is skipped and the game starts. There is no way back to it except a link.

**Phone.** The same page. Portrait fits; landscape scrolls slightly (407 px of
content in 393). Buttons are 44 px high.

![First visit, phone portrait](intro-design-2026-12/first-phone-pane.jpg)
![First visit, phone landscape](intro-design-2026-12/first-phone-landscape.jpg)

**Shared link.** `?room=` says the link starts a multiplayer game and demands
LibreQuake first. A returning player with it installed goes straight to the
room. `?game=hipnotic` or `?base=id1` without the data says the files aren't
here and offers LibreQuake. `?base=icaro` shows one small **Play**, under a
footer about LibreQuake's licence. The built client ships no base pak, so that
link works only from a development server or the measurement setup above.

![A room link on a first visit](intro-design-2026-12/link-room.jpg)
![A base link, phone](intro-design-2026-12/link-icaro.jpg)

**Desktop app.** The Electron host serves the built client on loopback with no
service worker, and takes `-base`, `-basedir` and game flags in place of URL
parameters (`desktop/args.js`, `main.js`). From the code, not run: it answers
the LibreQuake zip URLs only from `-lqmirror`, and `dist/` holds no zip, so the
download the intro offers would get a 404 without that flag.

**Offline.** With the service worker installed and a visit made, `?base=icaro`
offline stops with `Sys_Error: W_GetLumpinfo: conchars not found`: `sw.js`
passes every `.pak` through, and offline that is a 404.

![The base, offline](intro-design-2026-12/offline-icaro.jpg)

The phone portrait screenshot is from the desktop app's browser pane on the dev
server; the others are Playwright's.

### What is confusing or slow

- On a first visit to the bare URL, nothing can be played without a 56 MB
  download, and nothing offers anything else: no base, no multiplayer.
- A player's own data can be added only from inside a running game (Options,
  Game data), which first needs some other data. The footer says where; the
  intro offers no button.
- The headline ("Quake's engine in your browser, ported function by function")
  describes the port, not Icaro as `../vision.md` does.
- Keyboard: Tab reaches the two buttons, then leaves the dialog and wraps. Arrow
  keys and a gamepad do nothing.
- `index.html` sets `user-scalable=no`, so the intro text can't be pinch-zoomed.
- A return visit changes content only from inside the game (Options, Game data)
  or with a URL parameter.
- The base doesn't work offline and isn't deployed.

## Goals and constraints

- A first visit can play Icaro's base with one press and no large download.
- LibreQuake, the player's own data (id1, mods, the rerelease) and multiplayer
  rooms are each offered plainly on the first screen.
- Low-end phones: the first screen stays small and draws before the engine. The
  game's frame costs nothing extra.
- Works offline and as an installed app once visited.
- Touch, keyboard and gamepad all reach every control. Real DOM controls, a
  screen reader's names, visible focus, 44 px targets, zoomable text, no motion
  when the player asks for less.
- URL parameters stay an explicit allowlist; none takes a path or a URL to load
  content from.
- No commercial data is served, ever. A player's files stay on the device.
- Existing players are not moved to another game by an update.

**The 1 ms rule.** I found no written definition, so this is a reading.
`../archive/architecture-phases-2026-12.md` uses it as a minimum gain for
performance work (step 6.6 was not to merge if its ablation showed less than 1
ms), and it is about that harness's run-to-run noise. Read here as a cost cap:
nothing in this design may add measurable work to a running game's frame, and
any option that does must be shown to stay under 1 ms on a low-end run.

## Options

Added bytes and times marked "est." are estimates. "Entry" is the 23 kB gzip
chunk that draws the intro; "first interaction" is on the slow phone.

| Option                                               | Added to entry (gzip) | Before first paint | First interaction (slow)       | Per frame in game                  | Main risk                                       |
| ---------------------------------------------------- | --------------------- | ------------------ | ------------------------------ | ---------------------------------- | ----------------------------------------------- |
| A. Today's gate with more buttons                    | 1–2 kB est.           | 25 kB              | about 0.8 s est.               | none                               | Stays a download dialog                         |
| **B. HTML launcher in the entry chunk**              | 5–10 kB est.          | about 30 kB est.   | about 0.8 s est.               | none (DOM removed at start)        | The entry chunk grows over time                 |
| C. No gate: boot straight into the base              | about 0               | 25 kB              | over 7.8 s                     | none                               | Content chosen before the player acts           |
| D. B, plus the base room running behind it           | as B                  | as B               | as B; the room appears at 8 s+ | a whole frame while the page shows | GPU and battery on the first screen; a reload   |
| E. In-engine launcher (menu drawn by the engine)     | about 0               | 25 kB              | as C                           | under 1 ms only if idle in game    | No DOM: screen readers, file picker, text entry |
| F. Separate launcher page that navigates to the game | as B, split           | as B               | about 0.8 s est.               | none                               | Loses the engine preload; two pages to cache    |

**Why not C, D or E.** The engine builds its search path once, at boot: choosing
another basedir or game reloads the page (`Host_SetGameSwitcher`). An engine
booted on the base before the player has chosen is thrown away by every other
choice, after spending the CPU, memory and GPU context on it. C and E also make
the first screen wait for 580 kB of code and the pak, where B and A need 25–30
kB. E can't do what a launcher mostly does: pick files, take a room code, read
aloud.

**Backdrop.** B can have a still image of the base room, generated at build time
like the rest of the art, for a few kilobytes and no frame cost. A live room (D)
is worth trying only after B ships and is measured: paused when hidden, off for
reduced motion and Save-Data.

**A library of games.** Not a separate option: a list on the launcher of what
this browser can start. `UD_PlayOptions` already turns the stored files into
`{label, query}` pairs for the Game data panel. It lists only the browser's own
storage; a web server's folders can't be listed.

**Deep links.** The existing parameters already cover content (`?base=`,
`?game=`), rooms (`?room=`, `?server=`) and maps (`?map=`, `?skill=`). One
addition: `?launcher=1`, which shows the launcher when it would be skipped. Its
only accepted value is `1`; it names nothing and loads nothing. No other new
parameter.

## The recommended launcher

### The screen

1. The name, one line about the engine ("A web game engine grown from Quake.
   Plays Quake, its mods and the rerelease with your files." is a starting
   point), and the generated backdrop.
2. **Play**, focused: Icaro's base. Enter, A or a tap starts it.
3. **LibreQuake**: what it is, full or first episode with sizes; **Play** once
   installed.
4. **Your Quake data**: add paks or a mod (picker, and drag and drop where there
   is one); then the library list of what is stored.
5. **Multiplayer**: a room code field that goes to `?room=`. Browsing rooms
   stays in the game's Join menu. It says that lobby rooms use LibreQuake.
6. Licences for what the card in view downloads, not LibreQuake's on every page.

The choices are `../base-content.md` step 11's "`-basedir` setting": a card per
basedir instead of a drop-down. Values are checked against the known basedirs,
as `?base=` is, and remembered in `icaro_content`, which gains `icaro`.

### What a launch starts afterwards

| Launch                                 | Today                 | Proposed                                   |
| -------------------------------------- | --------------------- | ------------------------------------------ |
| First visit, bare URL                  | LibreQuake gate       | Launcher; Play is the base                 |
| Returning, a remembered pick           | Straight to that game | Unchanged (`icaro` is now a pick)          |
| `icaro_played` set, no remembered pick | LibreQuake            | LibreQuake, not the base                   |
| Returning, LibreQuake evicted          | Download gate         | Launcher, with LibreQuake's card focused   |
| `?base=...`                            | That basedir          | Unchanged                                  |
| `?game=...`                            | id1's data            | Unchanged                                  |
| `?room=` or `?map=`, no `?base=`       | LibreQuake            | Unchanged; the launcher says why           |
| Data a link needs is not there         | Says so, offers Libre | Says so, offers LibreQuake and file import |

The base has maps of its own, but `?map=` keeps meaning LibreQuake: published
agent links name its maps.

### One press, not none

"Starts in the base" is read here as: the base is what Play starts. A press is
needed anyway to start audio, and for pointer lock and fullscreen. It keeps the
promise that a bot loading the page downloads no game, and it lets a visitor
choose before the engine commits to a basedir. See open questions 1 and 2.

### Making Play fast

- Compress the pak in transit. `COM_FetchPak` asks for a 12-byte range first and
  then the whole file; check both against a compressed response, since the
  progress bar divides by `Content-Length`.
- After the first paint, fetch the two Icaro paks (open question 2), unless the
  browser reports Save-Data.
- Offline: `sw.js` must keep exactly those two paths (and a built game's
  `GAME_PAKS`), and answer their range
  request from the cached copy. Today it passes every `Range` request and every
  `.pak` through, so caching the file alone is not enough. Cache them when they
  are fetched, not through `SHELL`, so that open question 2 alone decides what a
  visit downloads.

### Touch, keyboard, gamepad, accessibility

Real headings, buttons, a file input and a text field; a list the arrow keys and
a D-pad move through; gamepad polling only while the launcher is up; focus kept
inside it; progress in an `aria-live` region; text that zooms (allow zoom while
the launcher shows, restore the game's viewport at start); reduced motion
honoured. Whether a gamepad press alone counts as the gesture that unlocks audio
and fullscreen is unverified and must be tried; if it doesn't, the game asks for
a tap or key once.

## The engine pak

### What goes in it

Assets that every game uses and that only Icaro has. Today that is one: the main
menu's Continue row (`base/engine/menu/continue.txt`, which was
`static/mainmenu.png`). Next would be glyphs and button prompts for gamepad and
touch, and any UI sound Icaro adds that games don't supply. Quake's own menu art
and sounds stay in each game's data. Don't fill it ahead of a use.

**Not the launcher's art.** The brief for this note asked for "anything the
intro needs", but the intro runs before the engine and has no pak reader. Its
images are plain files beside the page, made by the same generators (open
question 4).

Colour art is RGBA PNG, not palette lumps: each game has its own palette.

### Names

Every file is under `icaro/` (for example `icaro/menu/continue.png`), and a test
fails on any other name. This matters because **any pak outranks every loose
file**: `COM_FindFile` (`src/core/pak/pak.ts`) searches all packs first and the
preloaded loose files after, so a `gfx/...` name here would hide a mod's loose
file and LibreQuake's unpacked ones. It never holds `gfx/pop.lmp`.

### How it is found and mounted

- Built to `<data folder>/icaro/engine.pak`, served as
  `static/icaro/engine.pak`: outside any `id1/`, so no game directory holds it.
- A new `COM_AddEnginePak(url)` in `pak.ts`, called by `engine_start.js` before
  id1's paks. `COM_AddPack` puts later paks in front, so the first added is the
  lowest. It is **not** added to `com_gamedirs`, so map lists, game lists and
  the base directory don't see it.
- A missing or bad engine pak is a console warning, never a `Sys_Error`; each
  asset has a fallback or is simply not drawn.
- `game` changes reload the page in the browser, so it is mounted again.
- Client only. `game_server.ts` and `headless_host.ts` have nothing to draw and
  don't mount it.

**The modified check.** `COM_LoadPackDirectory` (`pak.ts:170`) sets
`com_modified` for any pak but id's `pak0.pak`.
The engine pak is mounted under shareware id1 too, where that flag makes
`COM_CheckRegistered` stop the game. `COM_AddEnginePak` saves `com_modified`
before loading and restores it after, and the engine pak carries **no
`icaro-module.txt`**, which would choose the game module for every game.
The exemption then belongs to the one URL the app passes, not to any pak that
contains a certain file name.

The base lifts the check another way, with `icaro-module.txt` in its own pak
(`COM_BaseIsOwnData`). The base is a basedir that replaces `id1`; the engine pak sits under whichever basedir runs, the base
included.

**Against the references.** QuakeSpasm (`common.c COM_AddGameDirectory`,
`13f16f2`) adds `quakespasm.pak` just after id1's `pak0.pak`, restoring
`com_modified`; Ironwail (`common.c COM_AddEnginePak`, `3fa96fe`) does the same
with `ironwail.pak`. Both therefore outrank `pak0.pak`. "Below `id1`" is a
deliberate difference, and costs nothing because nothing in Icaro's pak shares a
name with game content.

### Building and shipping

Generated by `base/gen/` from sources in `base/`, with the same rules as the
base's art (deterministic arithmetic, no committed binary, no tracked `.pak`)
and a size test (256 KiB is plenty). `base-build` writes both paks; the Vite
plugin serves both from memory; `client-build` puts it at
`dist/static/icaro/engine.pak`, and `build.js` allows exactly that path and the
base's; the desktop app gets it with `dist/`; AGENTS.md's pak rule names the two
exceptions to "never publicly deploy".

## Steps

Each is one PR of about 20 files at most, in order. All run `deno task ci`.
Before step 1, the base's committed `progs.dat` must be on `dev`. Step 3 edits
`pak.ts` and step 6 the menus, so they wait for the Phase 7 steps that own those
files.

| Step | Work                                                                                                                                                                                                                                                     | Files | Browser check                                                                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | **Ship the base** (base step 9, wider): `client-build`, `build.js`, compression, `sw.js` offline with ranges, AGENTS.md's pak rule, `THIRD_PARTY.md`.                                                                                                    |    10 | Built client: `?base=icaro` plays; response is compressed; then offline reload plays instead of `conchars not found`. Desktop app `-base icaro`. |
| 2    | **Smoke** (base step 10): a base-only run, with the offline reload.                                                                                                                                                                                      |     4 | `deno task smoke`, both renderers, with no LibreQuake present.                                                                                   |
| 3    | **Engine pak** (**Done (#496)**): builder, `COM_AddEnginePak`, mount, Continue row from the pak, dev server, deploy, `sw.js`, tests for the names, `com_modified` and a missing pak.                                                                     |    16 | Continue row drawn on the base, LibreQuake and id1; no new warnings; boots with the pak blocked. Shareware is tested with a synthetic pak.       |
| 4    | **Launcher** (**Done (#503)**; replaces base step 11): the screen, Play on the base, LibreQuake card, the launch table above, `icaro` as a pick, `?launcher=1`, the viewport, docs (`../vision.md`, README, `../librequake-content.md`, the agent hint). |    14 | Every row of the launch table on desktop and phone, both orientations, keyboard only. Slow phone: button time against 761 ms.                    |
| 5    | **Fast Play** (**Done (#513)**): fetch the Icaro paks after first paint, honour Save-Data.                                                                                                                                                               |     5 | Slow phone Play to engine up, before and after; no fetch with Save-Data on; no LibreQuake or user data ever fetched.                             |
| 6    | **Your data and library** (**Done (#526)**): import on the launcher, the stored list, a menu row back to the launcher.                                                                                                                                   |    14 | Add a synthetic pak and a mod, start each from the list, return to the launcher from the menu.                                                   |
| 7    | **Multiplayer card** (**Done (#534)**): room code, links on a first visit.                                                                                                                                                                               |     6 | Two tabs against a local lobby: join by code from the launcher.                                                                                  |
| 8    | **Gamepad and accessibility** (**Done (#546)**) pass over the whole launcher.                                                                                                                                                                            |     6 | A real gamepad; VoiceOver on macOS and iOS; 200% text; reduced motion.                                                                           |
| 9    | **Art** (**Done (#555)**): the generated backdrop, icons and splash for the launcher.                                                                                                                                                                    |    10 | First screen at phone and desktop sizes; added bytes before first paint.                                                                         |
| 10   | **Desktop first run** (**Done (#499)**): run the app, confirm the LibreQuake download, fix it (open question 6).                                                                                                                                         |     5 | `deno task desktop` with a fresh profile and no `-lqmirror`.                                                                                     |

How base steps 9–11 fit: 9 becomes step 1, with compression and offline added;
10 becomes step 2; 11 is replaced by step 4. Base step 8 (tests onto the base)
is independent.

## Open questions for the maintainer

All six were decided by the maintainer on 2026-12-03, each as recommended.

1. **One press, or none?** Should a first visit boot the base with no button?
   **Decided: one press.** Audio and fullscreen need it, and the basedir isn't
   committed before the player chooses.
2. **Fetch before a press?** `../librequake-content.md` says nothing pak-related
   is fetched until someone presses a button. May the page fetch Icaro's own two
   paks (about 130 kB compressed) after first paint? **Decided: yes, those two
   only, never under Save-Data; LibreQuake and user data never.**
3. **Existing players.** Keep a player who has played but made no remembered
   pick on LibreQuake? **Decided: yes.**
4. **Launcher art outside the engine pak**, as plain generated files? **Decided:
   yes.**
5. **The engine pak's place and exemption**: `static/icaro/engine.pak`, lowest
   of all paks, `com_modified` saved and restored, no marker? **Decided: yes.**
6. **Desktop LibreQuake.** If step 10 confirms the 404: ship no LibreQuake card
   there, or have the desktop host fetch the pinned zips from the site?
   **Decided: the host fetches them; the hash check already protects the result,
   and the web hosting needs no CORS change.**
