# Icaro Engine

Icaro is an engine for web games you share with a link and play together on most
devices. Quake and its mods prove that it works. It is based on modern Quake
engines and draws with Three.js (WebGPU, with a WebGL2 fallback). It began as a fork of
[three-quake](https://github.com/mrdoob/three-quake)

Play it at [quake.anglezarke.games](https://quake.anglezarke.games). No game
data is included: the launcher starts Icaro's own small base content, offers
[LibreQuake](https://github.com/lavenderdotpet/LibreQuake) (free), and takes
your own Quake paks, which stay in your browser.

## Play on a local network

One computer serves the game to everyone on the same network, with no internet.
Set it up once, with the internet, in a clone of this repository (needs
[Deno](https://deno.com)):

```bash
deno install
deno task fetch-data
```

Then, whenever you want to play:

```bash
deno task lan
```

If the computer's firewall asks, let Deno accept connections. The command prints
an address such as `http://192.168.1.5:8137`. Everyone opens that address, the
person who ran it included (not `localhost`), and presses Play LibreQuake. To
host, choose Online, Start Game, set Listed to Public and begin; the others find
the room under Online, Join Game. The room ends when its host leaves. Use it
only on a network you trust: the page is plain `http://`, so browsers draw with
WebGL2 and leave out a few extras such as offline play and keeping the screen
on. Only the game page and LibreQuake are served, never other Quake data you
have.

## Quick start for engine work

Needs [Deno](https://deno.com) (the version in `.tool-versions`). Vite and
Playwright run under Deno.

```bash
deno install               # in each git worktree too
deno task fetch-data       # LibreQuake, for the tests and servers
deno task serve            # http://127.0.0.1:8137/
deno task ci               # fmt check, tests, lint, type check, in parallel
deno task test-changed     # tests affected since origin/dev
```

Game data lives outside the repository, in `$ICARO_DATA` or else `~/.quake/`,
laid out as a Quake install:

```
~/.quake/librequake/id1/pak0.pak            LibreQuake (deno task fetch-data)
~/.quake/id1/pak0.pak, pak1.pak             id's Quake
~/.quake/hipnotic/, rogue/, <mod>/          mission packs and mods
~/.quake/rerelease/{id1,mg1,dopa,ctf,...}/  the 2021 rerelease
```

The dev server answers the page's `/static/<game>/...` URLs from that folder,
with HTTP Range, so large paks load lazily. Pick content with `?base=`
(`librequake`, `id1`, `rerelease`, `icaro`) and `?game=<dir>`. Never commit a
`.pak` or id's data.

## Where things are

- `src/`: the engine, one folder per job, each in a layer
  (`tools/layer_graph.js`, `deno task layers`).
- `vendor/`: vendored libraries.
- `apps/web/`: the browser client. What the site serves as it is (`index.html`,
  `sw.js`, `manifest.webmanifest`, and `static/`: icons and other static files),
  the build (`tools/client-build/`, into `apps/web/dist/`), the Cloudflare Worker that serves
  it ([apps/edge/client/README.md](apps/edge/client/README.md)), the Worker that serves
  LibreQuake's downloads
  ([apps/edge/librequake/README.md](apps/edge/librequake/README.md)) and
  their tests. `src/main.ts` there is the page's entry. It is Vite's root; `vite.config.ts` is at the top of the repository.
- `apps/room-server/`: the game server without a browser
  ([apps/room-server/README.md](apps/room-server/README.md)).
- `apps/lobby/`: the lobby that lists players' rooms and connects them, as a
  Cloudflare Worker and for this machine ([apps/lobby/worker/README.md](apps/lobby/worker/README.md)).
- `apps/headless/`: the headless host, the agent and the developer tools.
- `content/base/`: Icaro's own base content and QuakeC, the generators that build it
  (`content/base/gen/`) and their tests (`content/base/tests/`).
- `src/platform/deno/`: where game data is on this machine, and the LibreQuake download
  (`deno task fetch-data`). Code only: the data itself is outside the repository.
- `tools/`: developer tools (`tools/dev/README.md`, `tools/browser/README.md`).
- `tests/`: Deno tests for the engine's logic, in folders by area
  (tests of several modules at once at the top), the network tests (`net/`)
  and the helpers all tests share (`support/`). The other folders' tests are in
  their own `tests/`.
- `docs/`: plans, designs and audits ([docs/README.md](docs/README.md)).

`deno task` lists the commands, each with what it does. [AGENTS.md](AGENTS.md)
has the code style and Git workflow for contributors, human or not.

## License

The engine is GNU GPL version 2 ([LICENSE](LICENSE)), as id Software released
[Quake's source](https://github.com/id-Software/Quake/blob/master/readme.txt)
under the GPL. For a game built on Icaro:

- **Your maps, models, textures, sounds and music are yours, and may stay
  proprietary.** Shipping a separate work alongside the engine doesn't by itself
  bring it under the GPL ([section 2](LICENSE), "mere aggregation").
- **QuakeC you write yourself:** the project's view is that it is a separate work
  run by the engine, as Quake mods are. This isn't legal advice. QuakeC copied
  from GPL sources, id's included, stays under the GPL.
- **Icaro's starter content is free to copy:** you may take it under CC0, with
  no conditions, or under the GPL, version 2 or later. It includes the HUD, maps,
  textures (also those compiled into your maps), sounds, the console font and the
  QuakeC for Icaro's own entities. It isn't all of the starter: `defs.qc`, the
  QuakeC for the player and Quake's entities, and the `progs.dat` built from them
  stay GPL. [content/LICENSE.md](content/LICENSE.md) lists what's covered.
- **LibreQuake and id's data have their own terms.** LibreQuake has BSD 3-clause
  art and maps and GPL-2 QuakeC. id's Quake data, which players add themselves,
  has id's terms, and its artwork and logo are id's art and marks. Quake's
  palette, which Icaro's base ships, is public domain.
- **A changed or packaged engine must offer its source.** When you distribute a
  changed engine, or the engine in a compiled or packaged form, changed or not,
  offer its complete source under the GPL ([sections 2 and 3](LICENSE)). Copies
  of the unchanged source keep its notices and come with the licence
  ([section 1](LICENSE)).

[THIRD_PARTY.md](THIRD_PARTY.md) lists the code and data Icaro ships or loads
that it didn't write.

## Credits

- Original game by id Software ([source](https://github.com/id-Software/Quake))
- Original Three.js port (`three-quake`) by [@mrdoob](https://github.com/mrdoob)
  with [@claude](https://github.com/claude)
- Engine fixes and limit raises ported from
  [Ironwail](https://github.com/andrei-drexler/ironwail) by Andrei Drexler, and
  its ancestors [QuakeSpasm](https://sourceforge.net/projects/quakespasm/) and
  FitzQuake (GPL v2 or later)
