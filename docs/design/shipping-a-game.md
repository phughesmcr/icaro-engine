# Shipping a game on Icaro (design)

**Accepted by the owner on 17 December 2026.** The [games wiki page](../wiki/games.md#features)
says what is built. It answers how
someone outside this repository builds and ships their own game, and it ends with
[what the owner decided](#what-the-owner-decided).

Each claim about today's engine is marked:

- **[run]**: seen in a prototype on 17 December 2026, at commit 582fc66;
- **[code]**: read in this repository, not run;
- **[docs]**: read on the cited page that day.

## Recommendation

**A game is a folder of files and one small settings file, `icaro.json`. The maker
gets a finished engine build and a command that joins the two.** `icaro dev` shows
the game and reloads it on every save. `icaro build` writes a static site.

"A folder is a game", the idea this started from, held up in the prototypes: a
finished engine build played a game it had never seen, with no rebuild, from a
plain file server, and two browsers played it together in a room [run]. It needs
three changes:

1. **Files are not enough.** The page, the room menu and the touch buttons need
   settings, and the engine has to read some of them, not only the build.
2. **A static site has no rooms.** It also needs a lobby, which someone must run.
3. **The folder can't start empty.** Every game begins from Icaro's QuakeC, texture
   file and map editor setup, so those must come with the engine build.

**Publish nothing until the proof game has shipped with it.** `games.md` is right that
the interface needs a real second game to shape it. The proof game can use an engine
build and the command from this repository's release files. The public packages, on npm
and JSR, come after that, for 1.0.0.

The fork stays, for people who want to change the engine.

## What was tried

One throwaway game, "Swarm", was built three ways: one room, waves of monsters that
chase the players, a melee attack, and a HUD with the wave, the monsters left and each
player's kills. It is about 100 lines of QuakeC added to a copy of the base's, three
lines added to the base's HUD, and one map. The prototypes were thrown away. Times are
on an Apple M4 Pro and don't include writing the game or compiling it, which is the
same for all three.

| | (a) Fork, `client-build-game` | (b) Engine build and a folder | (c) A command |
| --- | --- | --- | --- |
| On the maker's disk | 172 MB: the repository and its packages | 32 MB, or 8 MB without source maps | the same as (b), and Deno or Node |
| Steps to a site that says "Swarm" | 4 commands, and 4 files to edit by hand | pack the game, copy it in, and 4 built files to edit by hand | 1 settings file, 1 command |
| First build | 13.9 s: clone 3.2, install 1.5, pack under 0.1, plain client build 9.1 | none | 0.4 s |
| Later builds | 8.7 s | none | 0.06 s |
| Plays from a plain file server, in a subfolder too | not tried; it plays from Cloudflare's local server [run] | yes [run] | yes at the root [run]; a subfolder not tried |
| Plays with the server switched off | not tried | only if `sw.js` is edited by hand [code] | yes [run] |
| Two players in a room | not tried | yes [run] | the same build as (b) |

The four files are `index.html`, `manifest.webmanifest` and the two Workers'
`wrangler.jsonc` in a fork, and `index.html`, `manifest.webmanifest`, `sw.js` and
`_headers` in a build. They were counted, not edited by hand: (c) made the second
set of changes itself. A maker who cares also changes the icons, the launch images,
the privacy page and the launcher's text.

What each couldn't do:

- **(a) The fork** hands the maker the whole engine to keep up to date. A fork with
  ten lines of names and addresses changed, in the two `wrangler.jsonc` files,
  `index.html`, `manifest.webmanifest` and the launcher's `intro.ts`, was merged with
  `dev`: from three days back, one file conflicted; from two weeks back, four did. `dev` took 893 merges and commits in those
  two weeks.
- **(b) The build and a folder** has no tool to pack the game, so the maker needs the
  repository for that after all. The page still says "Icaro Engine", and every change to
  it is made by hand in a built file, again at each upgrade.
- **(c) The command** fixed the title, the description, the share card's text, offline
  play and reloading. It did not do icons or launch images. It was a local script, not a
  published package, so its download and install weren't timed.
- **None of them** could change what is compiled into the engine: the launcher's heading
  and text, the room menu, the touch buttons, and the lobby's address.

## 1. What the maker receives

| Choice | For | Against |
| --- | --- | --- |
| Download of the engine build | needs no tools; works today | everything the page says is edited by hand |
| **A package holding the build and a command** | one version number for both; one line to upgrade | needs Deno or Node |
| Template repository alone | the easiest start | copies don't get upgrades |
| Source package, built by the maker | could be customised | the build needs this repository: it reads `git ls-files`, `vendor/` and Vite's settings |

**The package, with the other two as its by-products:**

- **The package** holds the engine build, the `icaro` command, the base's QuakeC and HUD
  sources, `icaro.wad` and the TrenchBroom configuration. The maker installs a QuakeC
  compiler and ericw-tools themselves, as now.
- **The same files as a zip** on a GitHub release, for the proof game first, and later
  for makers who want no package manager.
- **A small template repository**: `icaro.json`, a map, a QuakeC file and a README. It
  replaces `templates/game/`, which was deleted with the old guide.

**On npm and JSR, with different contents:**

- **npm** gets the whole package, which runs under both `deno run npm:` and `npx`.
  Compressed, the build is 8.5 MB with source maps and 2.4 MB without; the maps can stay
  in the release zip.
- **JSR** gets the command alone, which downloads the engine build with its own version
  number from that version's GitHub release, checks its hash and keeps it. JSR's rules say
  it isn't for file hosting, or for pictures and documents that don't belong to a code
  package ([docs](https://jsr.io/docs/usage-policy)), and the build has maps, sounds and
  pictures. It also allows only 20 MB
  ([docs](https://jsr.io/docs/quotas-and-limits)), and the build is 32 MB, or 8 MB without
  source maps. This wasn't tried.

## 2. The interface

**Files, plus settings. No code but QuakeC**, and no engine API: that stays decided.

```
mygame/
  icaro.json      settings
  icon.png        512 pixels square
  share.png       the picture in a shared link
  src/            maps, QuakeC, textures: what the maker edits
  game/           what ships: progs.dat, csprogs.dat, maps/, progs/, sound/, gfx/
```

`icaro build` packs `game/`, as `client-build-game` does today with a pak. `src/` never
ships.

### What a horde game can do with files alone

- Waves, monsters, scoring, damage and winning: all QuakeC, with a map [run].
- **Its own stats, with its own names.** The server sends numbers with `clientstat` and
  `globalstat`, and the HUD program draws them under any label. A guest in a room saw
  them too [run]. This needed no setting.
- Its own scoreboard, message texts, pictures and menu artwork [code].
- Up to 16,384 entities in a map, far more than a wave needs [code].

### What it can't do with files alone

| Wanted | Today | Proposed |
| --- | --- | --- |
| The game's name on the launcher | heading "Icaro", and the card shows the folder's name [run] | setting `name` |
| Start on any map | only a map called `start`, unless the link names another [code] | setting `firstMap` |
| A room menu for co-op | opens on Deathmatch, 4 players, with Teamplay, Frag Limit and Time Limit rows [run] | settings `players` and `rooms` |
| A touch button for "build" or "revive" | FIRE, JUMP and DOWN show, and content can't add, name or remove one [run, code] | setting `touch` |
| A lobby of its own | any lobby but the page's own host is asked about on every load [run] | setting `lobby` |
| Tap a choice between waves | a HUD program gets no taps [code] | not in settings: pass taps to client QuakeC, as FTE does |
| A "ready" screen before the first wave | none; the map runs as soon as the host opens it [code] | QuakeC can do it, with a touch button |
| A menu of its own, such as an upgrade shop | QuakeC can't make menus (MenuQC is not planned) | leave; draw it in the HUD once taps work |
| New monster models in the middle of a level | a model must be loaded when the map starts [code] | leave; the template explains it |

Two limits of the engine matter more to a horde than any setting, and need measuring
on phones before the proof game depends on them:

- **Monsters in view of a guest.** An update to a guest holds 1,400 bytes, and a monster
  takes up to 52, so in the worst case about 26 fit; the rest wait for a later update
  [code]. That is every field of every monster changing at once: with 64 monsters in view
  of 8 players, an update averaged 501 bytes, on one Mac with no deaths or debris [run].
- **The host's phone.** A phone that hosts stops the game for everyone when its screen
  locks, as the menu says.

### The settings file

`icaro.json`, so that it isn't confused with `manifest.webmanifest` (which the build
writes from it), `GameManifest` (code) or `icaro-module.txt` (which names a game module).

```json
{
  "id": "swarm",
  "name": "Swarm",
  "shortName": "Swarm",
  "description": "Hold out with your friends, wave after wave.",
  "url": "https://swarm.example/",
  "source": "https://github.com/someone/swarm",
  "contact": "mailto:someone@swarm.example",
  "icon": "icon.png",
  "shareImage": "share.png",
  "style": { "accent": "#d0a040", "backdropWide": "wide.png" },
  "firstMap": "arena",
  "players": { "default": 4, "max": 8 },
  "rooms": { "type": "coop", "hide": ["teamplay", "fraglimit", "timelimit"] },
  "lobby": "wss://swarm.example/mp/lobby",
  "touch": [{ "label": "BUILD", "impulse": 21 }]
}
```

| Setting | Read by | Used for |
| --- | --- | --- |
| `id` | build, engine | the folder's name in URLs and storage; the rules for `?game=` names, and the names `client-build-game` refuses |
| `name`, `shortName`, `description` | build, engine | title, share card, installed app; launcher and loading screen |
| `url` | build | canonical address, and the share card, whose picture needs a full address |
| `source` | build, engine | the "Source" link for the game's own GPL parts; the engine's own link is always there |
| `contact` | build | the privacy page, which today gives Icaro's address |
| `icon`, `shareImage` | build | page, app and share card. Icaro's launch images are left out |
| `style` | build | the launcher's and loading screen's look, every key optional: `backdropWide` and `backdropTall` (a `.png` or `.jpg` beside `icaro.json`; one alone does for both orientations, and is drawn smoothly), `accent` (`#rrggbb`, in place of the gold of the title's letters, the main button's border and text, the status text and the loading bar; the build warns under 4.5:1 contrast on the launcher's dark background), `font` (a `.woff2`, `.woff`, `.ttf` or `.otf` beside `icaro.json`, with normal font smoothing) and `loadingText` (one line, in place of the description on the loading screen). Text sits on the backdrop, so darken a busy or bright picture first. Icaro's own backdrops and font are left out of the build |
| `firstMap` | engine | New Game, the page's first map and the room menu |
| `players` | engine | the room menu; `max` is at most 24, a dedicated room's limit (a room hosted in a browser holds 16) |
| `rooms` | engine | the room menu's first choices, and the rows to leave out |
| `lobby` | build, engine | where rooms are found. Left out: `/mp/lobby` on the page's own host, as now |
| `touch` | engine | up to 8 more buttons, the number a player's own layout may add. Each sends an impulse, not a console command, and may show only while a stat is nonzero |

`id`, `name`, `description` and `url` are required. An unknown setting is an error, so
that a typing mistake shows. Until there is an `icaro` command, `client-build-game`
reads the file and the pictures it names from the game's folder, beside its paks.
`icon` and `shareImage` are PNG file names in that folder, not paths.

- **Where it ends up.** The build writes the page's values into `index.html` and the
  manifest, and puts the file in the game's pak for the engine, so a dedicated server
  and the headless host read it too.
- **Values are untrusted.** Text is HTML-escaped in attributes and element text, and set
  as text, never as markup, in the launcher. Addresses must be `https:` (`mailto:` too
  for `contact`, `wss:` for `lobby`). File names may not leave the folder. The prototype
  built a game called `Swarm <& friends>` correctly [run].
- **A lobby in the site's own settings isn't asked about**, because the site's owner
  chose it. One in a link still is.
- **A guest uses their own site's settings.** A host can't send any.

## 3. Hosting, and who pays

| Part | Who runs it | Cost |
| --- | --- | --- |
| The page | the maker, on any static host | free on many. On Cloudflare, static files are free and unlimited, up to 20,000 files of 25 MiB ([docs](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)) |
| The lobby, which connects players | the maker, from a ready-made Worker | fits Cloudflare's free plan: 100,000 requests a day for Durable Objects ([docs](https://developers.cloudflare.com/durable-objects/platform/pricing/)) |
| The relay (TURN), for players who can't connect directly | the maker's Cloudflare account | 1,000 GB a month free, then $0.05 a GB ([docs](https://developers.cloudflare.com/realtime/sfu/pricing/)) |
| The game itself | a player's browser, for rooms by link | nothing |

A static host that ignores the build's `_headers` file plays the game, but without the
security policy that `_headers` sets. Subfolder addresses work [run], but two games on
one address share saves, downloaded files and the offline cache [code], so each game
should have its own. itch.io allows 1,000 files and 500 MB
([docs](https://itch.io/docs/creators/html5)) and runs games in a frame, which wasn't
tried.

**May games share a lobby? No.** It would work, but:

- The lobby doesn't know which game a room is. A guest who typed Swarm's code on a page without
  Swarm connected to the host, and ended in the console with "The server has another
  maps/start.bsp" [run]. A room would have to carry its game's `id` first.
- All games would share 500 rooms, 1,000 connections, the limits for each address and
  the 500 GB relay cut-off [code]. One popular game could stop the others, and the
  lobby's owner pays.

So every game runs its own lobby and relay, the proof game included, and Icaro's admit
only Icaro's own site. A lobby that a maker can deploy without this repository still has
to be built, before the proof game ships; today's needs a Cloudflare account, a Turnstile
widget and up to eight stored secrets.

## 4. Versions and upgrades

There is no version to pin today: no release, no version tag, and the `version` command
prints Quake's 1.09 [code].

- **One number** for the engine build and the command, from 1.0.0.
- **A game pins it exactly**, in the line that runs the command, for example
  `npm:icaro@1.0.3`. It isn't in `icaro.json`, where it could disagree with the command
  in use.
- **To upgrade**, change the number, run `icaro dev`, play, build, deploy. Nothing built
  is edited by hand, so nothing is merged.
- **Nobody is upgraded without asking.** A deployed game keeps its engine until its
  maker builds again. So a security fix reaches players only when makers act: releases
  need notes that say so.
- **Players in a room must run the same network revision.** It went from 2 to 14 in
  the last two weeks. This is safe while each site has its own rooms, as everyone loads
  the same build; it is another reason against sharing a lobby.

What a minor version must not break, once 1.0 is out: `icaro.json`, the QuakeC builtins
and fields, the names of cvars and commands, map and model formats, saves and settings,
and **the base's own files**, because a game sits on top of them and uses its sounds,
fonts and pictures. Demos and the network protocol may change, as already decided.

Saves need one fix first. They are stored by name, not by game [code], so two games on
one address overwrite each other's.

## 5. What the GPL asks

This is a reading of the licence and of this repository, not legal advice, and no lawyer
has checked it. **[unsure]** marks where the answer isn't clear. There the design takes
the cautious course, so that nothing depends on the answer.

**Shipping an unchanged engine build.** The build is compiled code, so whoever hosts it
must pass on the licence and offer the complete source for that exact version
([section 3](../../LICENSE)). The design's part:

- the launcher of every game links the engine's licence and its source, as Icaro's does;
- each release keeps its source, with the build scripts;
- **[unsure]** whether a link to this repository is enough when the maker hosts the
  build. GPL 2 speaks of the same place, or a written offer. The FSF's
  [FAQ](https://www.gnu.org/licenses/gpl-faq.html#SourceAndBinaryOnDifferentSites)
  accepts another site, but it cites GPL 3. **So `icaro build` puts the engine's source
  archive in the site**, and the launcher links that copy. This repository's files are
  4.4 MB compressed; players don't download them to play.

**Copying the starter content.** It is all GPL, and so is what is made from it:

- **Any game that starts from the base's QuakeC has GPL rules code**, since the compiled
  `progs.dat` contains the base's. Its maker must offer that QuakeC's source. The same
  goes for a HUD made from the base's. The template must say so on its first page.
- The maker's own maps, models, sounds and art may have any licence, as the
  [README](../../README.md#license) says. The FSF's FAQ agrees that a game's art can be
  licensed apart from its code.
- **[unsure]** whether the GPL textures that `icaro.wad` puts inside a `.bsp` reach the
  rest of the map. The README says only that the textures stay GPL. **So the template
  says:** publish the source of a map that uses them, or use your own textures if the map
  must stay closed.
- **[unsure]** whether a pak that holds GPL QuakeC beside art under another licence is
  "mere aggregation". **So `icaro build` writes two paks**, one for the programs and one
  for everything else.
- **[unsure]** whether QuakeC written from nothing is a separate work. The project's view
  is that it is. The FAQ says a program that is only interpreted is data, but is stricter
  where the interpreter gives it GPL functions to call. **So the template advises**
  publishing all of a game's QuakeC, and says why.
- **[unsure]** whether a player whose browser sends the HUD program to guests is a
  distributor. **So the game's `source` link shows to guests too**, as they load the same
  page.

**Which version.** The engine is GPL version 2, as `LICENSE` and the README say. It can't
be called "or later": `THIRD_PARTY.md` records three-quake, which Icaro was forked from, as
version 2 without those words. The base's QuakeC is "version 2 or later", which may be
combined with it, so nothing has to change.

## 6. From saving a file to seeing it

With the prototype of `icaro dev`, from saving the file to a drawn frame that holds the
change:

| Saved | Compile | In the game after |
| --- | --- | --- |
| A QuakeC file | 0.03 to 0.05 s | **0.26 to 0.37 s** (7 saves) |
| The small test map | 0.05 to 0.14 s | **0.27 to 0.40 s** (5 saves) |
| A map like the base's start map | 0.2 s; with `vis` and finer light, 3.6 s | not run: add about 0.25 s |

The first run of each compiler took up to 4 s more, once. These are the best case: a
fast computer, an engine already in the browser's cache, and a window that was in the
background.

Today's way is slower by hand, not by machine: compile in a terminal or TrenchBroom,
copy, then reload the page, which takes 0.7 s.

- **It must reload the page.** Running `map` again in the page kept showing the old
  files, because the engine reads loose files once, when it starts [run].
- It has to open the game with `?map=`, or the second load stops at "Continue your last
  game?" [run].
- A reload leaves a room. Testing with several players means joining again.

## The first pull requests

Each is useful to forks and to Icaro's own site, even if the package is never published.

1. **`icaro.json`, the page's half**: title, description, address, share card, icons and
   contact, in `client-build-game`.
2. **`icaro.json`, the engine's half**: name, first map, players, the room menu and the
   lobby.
3. **Saves kept by game**, before 1.0 promises that saves last.
4. **A lobby a maker can deploy** without this repository, with its relay, and with a
   limit the maker can raise on how many join from one address.
5. **Taps for client QuakeC**, a design of their own.
6. **The `icaro` command**, with a version number, as a release file. The proof game
   moves to it here.
7. **A queue for joining from one address**, before 1.0. The lobby lets two people from one
   address join a room at the same moment and turns the rest away
   (`maxJoinersPerIpPerRoom` [code]), so friends on one Wi-Fi who scan a code together meet
   it. They should wait and be let in.

After the proof game ships: the template, the npm and JSR packages, and the guide.

The proof game, a multiplayer horde party game, has started in its own repository, which
holds its design. "Icaro" still shows in places until the first two are done.

## What this changes in the wiki

- **[games](../wiki/games.md), Decisions:** a package was "not planned". It is now, and the
  page says so. Its reason is kept: nothing is published until the proof game has shaped
  the interface.
- **The guide for game makers** comes back as a short one, with the template.
- **"A fork's game directory, built and deployed over the base"** still works, but is for
  people who change the engine, no longer the way to ship a game.
- **"The browser and game server take the game from their caller"** goes from useful to
  forks to needed for every game.
- **Open issues that will close**: that a fork must edit the launcher's wording, and, in
  part, the touch buttons and the room menu's episodes.

**Not changed:** a game stays in Quake's formats; games are written in QuakeC, and the
TypeScript game API stays removed; a game module stays part of the engine's build.

## What the owner decided

On 17 December 2026:

1. **A game is files plus `icaro.json`**, with no code but QuakeC.
2. **Nothing is published until the proof game ships.** Until then it uses release files.
3. **The public package goes on npm and JSR.** Both need an account and a name, and nobody
   has checked that `icaro` is free.
4. **Other games may not use Icaro's lobby or relay.**
5. **1.0's promise covers the base's files and QuakeC's builtins**, as section 4 lists. The
   base can gain files, but not lose or rename any.
6. **The licence is the GPL**, and there is no lawyer, so section 5 takes the cautious
   course wherever the answer isn't clear.
7. **A game need not show Icaro's name**, only the source and licence links.
