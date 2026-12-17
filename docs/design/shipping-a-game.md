# Shipping a game on Icaro (design)

**Proposed, 17 December 2026. The owner has not accepted it, and none of it is
built.** It answers how someone outside this repository builds and ships their own
game, and it ends with the questions that only the owner can settle.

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
build and the command from this repository's release files. A public package comes
after that, for 1.0.0.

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

**npm rather than JSR** for the package. JSR allows 20 MB in all
([docs](https://jsr.io/docs/quotas-and-limits)); the build is 32 MB, or 8 MB without
source maps, so it fits only without them, and the limit leaves little room to grow.
JSR's pages also don't say whether files that aren't code are welcome. An npm package runs under both
`deno run npm:` and `npx`. Compressed, the build is 8.5 MB with source maps and 2.4 MB
without; the maps can stay in the release zip.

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
| A menu of its own, such as an upgrade shop | QuakeC can't make menus (MenuQC is missing) | leave; draw it in the HUD once taps work |
| New monster models in the middle of a level | a model must be loaded when the map starts [code] | leave; the template explains it |

Two limits of the engine matter more to a horde than any setting, and need measuring
on phones before the proof game depends on them:

- **Monsters in view of a guest.** An update to a guest holds 1,400 bytes, and a monster
  takes up to 52, so in the worst case about 26 fit; the rest wait for a later update
  [code]. Swarm was run with 4.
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
| `firstMap` | engine | New Game, the page's first map and the room menu |
| `players` | engine | the room menu; `max` is at most 16, the engine's limit |
| `rooms` | engine | the room menu's first choices, and the rows to leave out |
| `lobby` | build, engine | where rooms are found. Left out: `/mp/lobby` on the page's own host, as now |
| `touch` | engine | up to 8 more buttons, the number a player's own layout may add. Each sends an impulse, not a console command |

`id`, `name`, `description` and `url` are required. An unknown setting is an error, so
that a typing mistake shows.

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

**May games share a lobby? Technically yes; by default no.**

- The lobby can already allow several sites, and rooms are private, so there is no list
  to mix up.
- It doesn't know which game a room is. A guest who typed Swarm's code on a page without
  Swarm connected to the host, and ended in the console with "The server has another
  maps/start.bsp" [run]. A room has to carry its game's `id` first.
- All games would share 500 rooms, 1,000 connections, the limits for each address and
  the 500 GB relay cut-off [code]. One popular game could stop the others, and the
  lobby's owner pays.

So each maker runs their own, and Icaro's lobby admits a game only when the owner adds
its address by hand. That suits the proof game. A lobby that a maker can deploy without
this repository still has to be built; today's needs a Cloudflare account, a Turnstile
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
  the same build; it is another reason against a shared lobby.

What a minor version must not break, once 1.0 is out: `icaro.json`, the QuakeC builtins
and fields, the names of cvars and commands, map and model formats, saves and settings,
and **the base's own files**, because a game sits on top of them and uses its sounds,
fonts and pictures. Demos and the network protocol may change, as already decided.

Saves need one fix first. They are stored by name, not by game [code], so two games on
one address overwrite each other's.

## 5. What the GPL asks

This is a reading of the licence and of this repository, not legal advice.
**[lawyer]** marks what a lawyer should confirm.

**Shipping an unchanged engine build.** The build is compiled code, so whoever hosts it
must pass on the licence and offer the complete source for that exact version
([section 3](../../LICENSE)). The design's part:

- the launcher of every game links the engine's licence and its source at that version's
  tag; today the source link is only on the Credits screen;
- each release keeps its source, with the build scripts;
- **[lawyer]** whether a link to this repository is enough when the maker hosts the
  build. GPL 2 speaks of the same place, or a written offer. The FSF's
  [FAQ](https://www.gnu.org/licenses/gpl-faq.html#SourceAndBinaryOnDifferentSites)
  accepts another site, but it cites GPL 3. The safe way is for `icaro build` to put the
  source archive in the site.

**Copying the starter content.** It is all GPL, and so is what is made from it:

- **Any game that starts from the base's QuakeC has GPL rules code**, since the compiled
  `progs.dat` contains the base's. Its maker must offer that QuakeC's source. The same
  goes for a HUD made from the base's. The template must say so on its first page.
- The maker's own maps, models, sounds and art may have any licence, as the
  [README](../../README.md#license) says. The FSF's FAQ agrees that a game's art can be
  licensed apart from its code.
- **[lawyer]** a map that uses `icaro.wad` has GPL textures inside its `.bsp`. Does that
  reach the map?
- **[lawyer]** a pak that holds GPL QuakeC beside art under another licence: is it "mere
  aggregation"?
- **[lawyer]** QuakeC written from nothing. The project's view is that it is a separate
  work. The FAQ says a program that is only interpreted is data, but is stricter where
  the interpreter gives it GPL functions to call.
- **[lawyer]** a host's browser sends the HUD program to guests. Does that make a player
  a distributor?

**Found on the way, and true of Icaro's own site today:**

- **The built site leaves out most third-party licence texts.** Three.js's, for one, is
  only in its source map, and no file in the build lists the others. Those licences ask
  for their text in every copy. The build should write them into one file.
- **"GPL-2.0-or-later" isn't settled.** The owner's brief and the base's QuakeC say so.
  `LICENSE` and the README say GPL version 2, and `THIRD_PARTY.md` records three-quake,
  which Icaro was forked from, as version 2 with no "or later". If that is right, the
  engine as a whole is version 2 only **[lawyer]**.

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

1. **Licence texts.** The build writes every bundled library's licence into one file,
   and the launcher links it and the source.
2. **Split the build in two**: make an engine build, then join a game to it.
   `client-build-game` becomes the two in a row, with the same result.
3. **`icaro.json`, the page's half**: title, description, address, share card, icons and
   contact, in `client-build-game`.
4. **`icaro.json`, the engine's half**: name, first map, players, the room menu and the
   lobby.
5. **Saves kept by game**, before 1.0 promises that saves last.
6. **A room carries its game's `id`**, with a clear message on the wrong site. It changes
   the protocol, so it gets a separate reviewer.
7. **Touch buttons from settings.** Taps for client QuakeC are a design of their own.
8. **The `icaro` command**, with a version number, as a release file. The proof game
   moves to it here.

After the proof game ships: the template, the ready-made lobby, the public package, and
the guide.

The proof game can start after the second, with "Icaro" still showing in places.

## What this would reverse in `games.md`

- **Decisions, "The engine as a package, with a stated interface and a built library, is
  not planned".** It would be planned. Its
  reason is kept: nothing is published until the proof game has shaped the interface.
- **The same decision, "The guide for game makers was removed until the engine settles".** A short guide returns, with the template.
- **Features, "A fork's game directory, built and deployed over the base".** It still
  works, but is for people who change the engine, no longer the way to ship a game.
- **Features, "The browser and game server take the game from their caller".** Its note
  says it is useful to forks. It becomes needed for every game.
- **Open issues that would close**: that a fork must edit the launcher's wording, and, in
  part, the touch buttons and the room menu's episodes.

[codebase](../wiki/codebase.md) says game makers are something "Icaro doesn't have yet".
That changes too.

**Not reversed:** a game stays in Quake's formats; games are written in QuakeC, and the
TypeScript game API stays removed; a game module stays part of the engine's build.

## Questions for the owner

1. **Is a game files plus `icaro.json`, with no code but QuakeC?** Recommended: yes.
2. **Publish only after the proof game ships?** Recommended: yes, with release files
   until then.
3. **npm for the public package?** Recommended: yes. It needs an account and a name; nobody
   has checked that `icaro` is free.
4. **May other games use Icaro's lobby and relay?** Recommended: only ones you add by
   hand, starting with the proof game. You pay for what they use.
5. **Does 1.0's promise cover the base's files and QuakeC's builtins**, as section 4
   lists? Recommended: yes. It means the base can gain files, but not lose or rename any.
6. **Version 2 only, or version 2 or later?** And will you put the
   questions marked in section 5 to a lawyer before the package is public?
7. **Must a game show Icaro's name?** Recommended: no, only the source and licence links.
