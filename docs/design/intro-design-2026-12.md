# Intro page, first run and the engine pak

Built; status and open work: [web](../wiki/web.md). Full text with history: `git show fe7b366:docs/design/intro-design-2026-12.md`. In the launch table, "Today" is the page before the launcher.

The design follows three decisions (`../base-content.md`,
"Decisions, 2026-12-03"): a first visit starts in Icaro's base and offers
LibreQuake, with the intro page much improved and nothing off the table; there
is an Icaro engine pak below `id1`; and the art stays generated for now.

**Recommendation in short:** make the intro a light HTML launcher in the entry
chunk, with Icaro's base as the primary **Play** and everything else beside it.
Add a small engine pak mounted lowest of all paks. Don't boot the engine
before the player has chosen content.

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

## Options

**Backdrop.** The launcher has a still image of the base room, generated at
build time like the rest of the art, for a few kilobytes and no frame cost.

**A library of games.** A list on the launcher of what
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

- Once the launcher is painted it fetches the engine pak, and the base pak when
  the base's Play is on the page (open question 2), unless the browser reports
  Save-Data; the engine takes those bytes.
- The base pak is asked for without Range, so it comes compressed with or
  without `sw.js`, and the progress bar measures a compressed download by the
  pak's own header.
- Offline: `sw.js` must keep exactly those two paths (and a built game's
  `GAME_PAKS`), and answer their range
  request from the cached copy. Cache them when they
  are fetched, not through `SHELL`, so that open question 2 alone decides what a
  visit downloads.

### Touch, keyboard, gamepad, accessibility

Real headings, buttons, a file input and a text field; a list the arrow keys and
a D-pad move through; gamepad polling only while the launcher is up; focus kept
inside it; progress in an `aria-live` region; text that zooms (allow zoom while
the launcher shows, restore the game's viewport at start); reduced motion
honoured.

## The engine pak

### What goes in it

Assets that every game uses and that only Icaro has. Today that is one: the main
menu's Continue row (`content/base/engine/menu/continue.txt`). Next would be glyphs and button prompts for gamepad and
touch, and any UI sound Icaro adds that games don't supply. Quake's own menu art
and sounds stay in each game's data. Don't fill it ahead of a use.

**Not the launcher's art.** The intro runs before the engine and has no pak
reader. Its
images are plain files beside the page, made by the same generators (open
question 4).

Colour art is RGBA PNG, not palette lumps: each game has its own palette.

### Names

Every file is under `icaro/` (for example `icaro/menu/continue.png`), and a test
fails on any other name. The engine pak is searched after every game
directory (`comAddEnginePak`, `src/fs/game_files.ts`), but before the loose
files outside them (`static/`, a server's `<data>/id1/`), so a `gfx/...` name
here would hide those. It never holds `gfx/pop.lmp`.

### How it is found and mounted

- Built to `<data folder>/icaro/engine.pak`, served as
  `static/icaro/engine.pak`: outside any `id1/`, so no game directory holds it.
- `comAddEnginePak(url)` in `pak.ts`, called by `engine_start.ts` before
  id1's paks. `comAddPack` puts later paks in front, so the first added is the
  lowest. It is **not** added to `com_gamedirs`, so map lists, game lists and
  the base directory don't see it.
- A missing or bad engine pak is a console warning, never a `sysError`; each
  asset has a fallback or is simply not drawn.
- `game` changes reload the page in the browser, so it is mounted again.
- Client only. `game_server.ts` and `headless_host.ts` have nothing to draw and
  don't mount it.

**The modified check.** `loadPackDirectory` (`pak_format.ts`) sets
`com_modified` for any pak but id's `pak0.pak`.
The engine pak is mounted under shareware id1 too, where that flag makes
`comCheckRegistered` stop the game. `comAddEnginePak` saves `com_modified`
before loading and restores it after, and the engine pak carries **no
`icaro-module.txt`**, which would choose the game module for every game.
The exemption then belongs to the one URL the app passes, not to any pak that
contains a certain file name.

The base lifts the check another way, with `icaro-module.txt` in its own pak
(`comBaseIsOwnData`). The base is a basedir that replaces `id1`; the engine pak sits under whichever basedir runs, the base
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
base's; a built client gets it under `dist/`; AGENTS.md's pak rule names the two
exceptions to "never publicly deploy".

## Steps

| Step | Work                                                                                                                                                                                                                                                     | Files | Browser check                                                                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | **Ship the base** (base step 9, wider): `client-build`, `build.js`, compression, `sw.js` offline with ranges, AGENTS.md's pak rule, `THIRD_PARTY.md`.                                                                                                    |    10 | Built client: `?base=icaro` plays; response is compressed; then offline reload plays instead of `conchars not found`. |
| 2    | **Smoke** (base step 10): a base-only run, with the offline reload.                                                                                                                                                                                      |     4 | `deno task smoke`, both renderers, with no LibreQuake present.                                                                                   |
| 3    | **Engine pak**: builder, `comAddEnginePak`, mount, Continue row from the pak, dev server, deploy, `sw.js`, tests for the names, `com_modified` and a missing pak.                                                                     |    16 | Continue row drawn on the base, LibreQuake and id1; no new warnings; boots with the pak blocked. Shareware is tested with a synthetic pak.       |
| 4    | **Launcher** (replaces base step 11): the screen, Play on the base, LibreQuake card, the launch table above, `icaro` as a pick, `?launcher=1`, the viewport, docs (README, `../librequake-content.md`, the agent hint). |    14 | Every row of the launch table on desktop and phone, both orientations, keyboard only. Slow phone: button time against 761 ms.                    |
| 5    | **Fast Play**: fetch the Icaro paks after first paint, honour Save-Data.                                                                                                                                                               |     5 | Slow phone Play to engine up, before and after; no fetch with Save-Data on; no LibreQuake or user data ever fetched.                             |
| 6    | **Your data and library**: import on the launcher, the stored list, a menu row back to the launcher.                                                                                                                                   |    14 | Add a synthetic pak and a mod, start each from the list, return to the launcher from the menu.                                                   |
| 7    | **Multiplayer card**: room code, links on a first visit.                                                                                                                                                                               |     6 | Two tabs against a local lobby: join by code from the launcher.                                                                                  |
| 8    | **Gamepad and accessibility** pass over the whole launcher.                                                                                                                                                                            |     6 | A real gamepad; VoiceOver on macOS and iOS; 200% text; reduced motion.                                                                           |
| 9    | **Art**: the generated backdrop, icons and splash for the launcher.                                                                                                                                                                    |    10 | First screen at phone and desktop sizes; added bytes before first paint.                                                                         |
| 10   | **Desktop first run**: archived with the Electron app (`docs/archive/desktop.md`). Not a current step.                                                                                                                                 |     5 | The branch `archive/desktop-electron` keeps `deno task desktop`.                                                                                 |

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
   and the web hosting needs no CORS change.** Superseded: the Electron host
   is archived (`docs/archive/desktop.md`).
