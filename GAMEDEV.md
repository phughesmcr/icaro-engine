# Making a game with Icaro

How to make your own game on Icaro in a fork of this repository, and how to run
and ship it. It is written for a coding agent helping someone (Claude Code,
Codex, Cursor and the like) and reads as well for a person. The README's
"Quickstart to making your own games with Icaro" points here.

## For the agent: read this first

- **You are helping someone make their own game in their fork.** Ask what they
  want to make before you change anything: the kind of game, single or
  multiplayer, browser or phone, what art and tools they already have. Then
  suggest a small first step that runs, such as one room they can walk around.
- **`AGENTS.md` and `CLAUDE.md` are for contributors to the engine.** Your tools
  load them because they sit at the repository's root. In a game fork these
  still apply: the rules on game data (never commit a `.pak`; never commit or
  ship id's or other commercial data), the code style and Golden Rules for any
  engine code you change, and the tests and `deno task ci` before engine
  changes. These don't: the Git workflow (branch from `dev`, PRs to `dev`, PR
  body format, the `land` skill), and the fidelity rules
  for engine code, which matter only for a fix offered back upstream. The fork's
  owner decides its branches and process.
- **Say what isn't built yet.** "Not yet" below lists what this guide can't do
  for them. Don't route around the deploy build's safety checks
  (`tools/client-build/build.js`) to ship a game it refuses.
- **Check your work by running it.** The engine has an agent API and
  developer tools ("Run and check it", below). Load the map and look before you
  tell the user something works.

## What a game is here

Icaro runs games through a game module, the menus and HUD around them. There
are two:

- `icaro` (`src/games/icaro/`): a main menu, rooms, and a HUD of health and
  messages. A game on Icaro's base gets this one. It is small, to start your own
  from, on the parts any game can use in `src/games/shared/`.
- `quake` (`src/games/quake/`): Quake's menus and its HUD of weapons, ammo and
  armour, for a game built on Quake's QuakeC, such as LibreQuake's.

To choose, put a file named `icaro-module.txt` in your game's pak, with the
module's name as its only line. A loose file isn't read. A module of your own, in
a fork, is a folder in `src/games/`, registered in both lists:
`registerServerGames` (`src/games/server_games.ts`) and
`registerPlayableGames` (`src/games/client_registry.ts`), which also passes its
`agent_game.ts`. Its `manifest.ts`
names it and holds what the page needs (protocol id, `default.cfg`, the names of
its console commands, the landing and splash sounds); its `game.ts` is the server half, with each command's
handler; `client.ts` is the client half.

With either, a game uses Quake's formats: maps (`.bsp`), game logic in QuakeC
(`progs.dat`), models (`.mdl`), sounds (`.wav`) and graphics, packed into paks
(`.pak`). The engine supports what modern Quake maps and mods use: BSP2,
coloured lighting (`.lit`), fog, skyboxes, alpha and raised limits, as
QuakeSpasm and Ironwail do.

A game sits on a **base**, the content found first under it:

| Base         | What it is                                                     | Can you ship it?                       |
| ------------ | -------------------------------------------------------------- | -------------------------------------- |
| `icaro`      | Icaro's own tiny base: one room, no monsters, no weapons       | Yes, it's the engine's own             |
| `librequake` | LibreQuake, a free replacement for Quake's data                | Under its licences (BSD art, GPL-2 QC) |
| `id1`        | id's Quake, from the player's own copy                         | Never                                  |

Start on `icaro`. A game can live in one of two places:

1. **A game directory over the base** (recommended): your paks in
   `<data>/icaro/<game>/`, made with the usual Quake tools. `<data>` is
   `$ICARO_DATA`, else `~/.quake`. This is how Quake mods work, it keeps your
   game apart from the engine, and it runs in the browser and on the servers,
   and the web build can ship it (see "Ship it").
2. **Replacing the base itself** (`content/base/`): what the web build deploys today.
   But `content/base/` is text sources that generators in `content/base/gen/` turn into the
   pak (bitmaps as text grids, maps and sounds as small descriptions), it has a
   2 MiB budget, and the engine's tests rely on what it holds
   ([docs/base-content.md](docs/base-content.md)). Suited to a small game made
   in code; it fights you otherwise.

## Set up

Needs [Deno](https://deno.com) (the version in `.tool-versions`). Vite runs
under Deno.

```bash
deno install
deno task base-build   # Icaro's base paks into <data>/icaro/
deno task fetch-data   # LibreQuake, for the tests and the developer tools
deno task serve        # http://127.0.0.1:8137/
```

To take the engine's updates later, add this repository as a remote and merge
its `dev` branch into yours:

```bash
git remote add upstream https://github.com/phughesmcr/icaro-engine.git
```

```bash
git fetch upstream && git merge upstream/dev
```

## Make content

The map and QuakeC tools aren't in this repository; the user installs the ones
they need. To start, copy [templates/game/](templates/game/README.md) to
`games/<game>/` in the fork: a room map, a little QuakeC on top of `content/base/qc/`,
and the commands that build, pack and open it.

- **Maps**: an editor such as [TrenchBroom](https://trenchbroom.github.io/),
  compiled with [ericw-tools](https://github.com/ericwa/ericw-tools) (`qbsp`,
  `vis`, `light`) into `maps/<name>.bsp`. A map needs an `info_player_start`, and for several players more spawn points (`content/base/qc/README.md`, "More than one player").
  For textures, `deno task wad` writes `icaro.wad` to `<data>/icaro/`: Icaro's
  own floor (`icaro_floor`), wall grid (`icaro_wall`), `trigger` and `skip`,
  generated by its code and GPL-2 like the base's other generated art
  ([docs/base-content.md](docs/base-content.md)). Set the worldspawn's `wad`
  key to `icaro.wad` and run `qbsp -wadpath <data>/icaro <map>`; `qbsp` copies
  the textures it uses into the `.bsp`. List a WAD of your own after it,
  separated by `;`, with its folder in a second `-wadpath`; never id's.
- **Game logic**: QuakeC compiled with
  [FTEQCC](https://www.fteqcc.org/) into `progs.dat`. `content/base/qc/` is a small,
  readable starting point (a player who can walk, jump and change map; see its
  README); LibreQuake's QuakeC is a full game. `deno task base-qc` compiles
  only `content/base/qc/`; for a game directory, run FTEQCC on your own sources.
- **Packing**: while you work, a game directory needs no pak: its loose files
  are found before its own paks and those of the directories below, as in
  Quakespasm-Spiked, so a map, model or `progs.dat` you rebuild is used
  without repacking. The dev server lists a game directory's loose files for
  the browser (`icaro-files.json`), and a folder
  with none of a `pak0.pak`, a listing or a `progs.dat` is no game directory.
  `deno task pak <folder> <out.pak>` packs every file under a folder, leaving
  out dot files and `.pak` files, and refuses to write into the repository:
  `deno task pak build <data>/icaro/<game>/pak0.pak`. Only the paks are
  deployed to the web, so everything the game needs goes in them in the end
  (and the `icaro-module.txt` that picks the game module is read from a pak
  only).

## Run and check it

Put the pak at `<data>/icaro/<game>/pak0.pak`, run `deno task serve` and open:

```
http://127.0.0.1:8137/?base=icaro&game=<game>&map=<map>
```

The dev server reads the data folder on each request, so reload the page after
changing a file. In the console (the `~` key), `path` lists what was mounted
and `map <name>` loads a map.

Tools for checking a game, for you and the agent:

- **`window.icaro`**: the agent API in the page. Open it with `?agent=lockstep`
  and run `icaro.help()` for the usage; `observe`, `step`, `goto` and `cmd`
  let an agent walk the map and read what happens.
  [apps/web/static/llms.txt](apps/web/static/llms.txt) is the short version.
- **`deno task dev-run`, `deno task dev-mcp`** (the `icaro-dev` MCP server in
  `.mcp.json`), **`deno task dev-tour`**: scripted sessions, headless or in a
  browser, that load maps, step the game and take screenshots
  ([tools/dev/README.md](tools/dev/README.md)). With the `icaro` base, their
  `game` option finds your game in `<data>/icaro/<game>/`, beside a base built
  from the checkout: `open({ base: "icaro", game: "<game>" })`, or
  `deno task dev-tour --base icaro --game <game>` to load each of your maps.
- **`deno task smoke`**: a headless Chromium check of both renderers
  ([tools/browser/README.md](tools/browser/README.md)).

## Multiplayer

The room server runs QuakeC like a Quake server: point it at the base's pak and
name the game directory, which is found beside the pak's `id1/`:

```bash
deno task game -pak ~/.quake/icaro/id1/pak0.pak -game <game>
```

Players host rooms in their own browser. To try that on this machine run
`deno task lobby`, then host from Start Game. `deno task lan` serves the built
page, LibreQuake and a lobby to a local network without the internet
([README.md](README.md#play-on-a-local-network)); it rebuilds the page without a
game directory. The game server's options are in
[apps/room-server/README.md](apps/room-server/README.md), the deployed lobby in
[apps/lobby/worker/README.md](apps/lobby/worker/README.md).

## Ship it

- **Web**: `deno task client-build-game <game>`, then `deno task wrangler deploy`
  from `apps/edge/client/`, to the user's own Cloudflare account
  ([apps/edge/client/README.md](apps/edge/client/README.md), "A fork's game
  directory"). The build ships Icaro's two paks, built from `content/base/`, and the
  game's `pak0.pak`, `pak1.pak`, ... from `<data>/icaro/<game>/` (loose files
  in that folder don't ship; each pak must be under 25 MiB), and makes the
  game the page's default: a bare visit opens `?base=icaro&game=<game>`. It
  refuses a game named like id's, commercial or reserved data, a symlink, and
  a pak holding a file found in id's or commercial paks in the same data
  folder (paks only: loose files there aren't compared); don't work around a
  refusal. On that build, the launcher (`?launcher=1`) offers only the game;
  other content needs a link that names its `?base=`. A game in `content/base/` deploys with plain
  `deno task client-build`. The Workers' `wrangler.jsonc` files
  (`apps/edge/client/`, `apps/lobby/worker/`, `apps/edge/librequake/`) name this project's domain in
  their routes and settings; change them to the user's before the first
  deploy.

## Licence

The engine is GPL-2 ([README.md](README.md#license) has the details):

- Your own maps, models, textures, sounds and music may stay proprietary.
- QuakeC derived from `content/base/qc/` or LibreQuake's QuakeC is GPL, as they are.
- Distributing a changed engine, or any packaged build, means offering its
  complete source under the GPL; a public fork does that.
- LibreQuake's art keeps its BSD licence and credits; id's data is never
  shipped, apart from Quake's palette in the base, which is public domain. [THIRD_PARTY.md](THIRD_PARTY.md) lists what else Icaro uses.

## Not yet

- Players adding a game on Icaro's base through Options, Game data. The panel
  is for mods of id's data: it offers a mod only beside registered Quake, plays
  it with `?game=<dir>` over id's data, and keeps its paks as
  `static/<dir>/pakN.pak`, where the `icaro` base never looks (it loads
  `static/icaro/<dir>/`). Deploy the game with the site instead.
- Installer packaging, and mobile builds. The Electron app is archived
  (branch `archive/desktop-electron`); a desktop
  browser uses the PWA.
- Formats other than Quake's, and a game module that comes in a pak: it is part
  of the engine's build.

## More

- [docs/base-content.md](docs/base-content.md): what Icaro's base holds and how
  it's built.
- `tools/layer_graph.js`: the engine's layers.
- [docs/design/agent-interface.md](docs/design/agent-interface.md): the agent
  API.
