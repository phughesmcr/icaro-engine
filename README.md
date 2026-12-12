# Icaro Engine

A web-native Quake engine that's easy to fork with a view to creating your own
independent games, based on modern Quake engines. It runs in the
browser on Three.js (WebGPU, with a WebGL2 fallback), on low-end devices as well
as high-end ones, and builds to a desktop app. Quake, its mods and the 2021
rerelease are its first game and its test suite. It began as a fork of
[three-quake](https://github.com/mrdoob/three-quake); [docs/vision.md](docs/vision.md)
has the goals.

Play it at [quake.anglezarke.games](https://quake.anglezarke.games). No game
data is included: the launcher starts Icaro's own small base content, offers
[LibreQuake](https://github.com/lavenderdotpet/LibreQuake) (free), and takes
your own Quake paks, which stay in your browser.

## Quickstart to making your own games with Icaro

Fork this repository on GitHub, clone your fork, and open it with your coding
agent (Claude Code, Codex, Cursor or another). Then paste:

```text
Read GAMEDEV.md in this repository, then help me make and deploy my own game with Icaro.
```

[GAMEDEV.md](GAMEDEV.md) tells the agent how a game is made, run, checked and
shipped on the engine, and what isn't possible yet. You can read it too.

## Quick start for engine work

Needs [Deno](https://deno.com) (the version in `.tool-versions`) and Node.js.

```bash
npm ci
deno task worktree-setup   # once in each new git worktree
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

- `src/`: the engine, in layers: `platform/`, `core/`, `render/`,
  `games/`, `app/` ([docs/architecture-plan.md](docs/architecture-plan.md)).
  `src/app/main.ts` is the page's entry.
- `web/`: the browser client. What the site serves as it is (`index.html`,
  `sw.js`, `manifest.webmanifest`, and `static/`: icons, vendored libraries),
  the build (`web/build/`, into `web/dist/`), the Cloudflare Worker that serves
  it ([web/worker/README.md](web/worker/README.md)), the Worker that serves
  LibreQuake's downloads
  ([web/librequake_worker/README.md](web/librequake_worker/README.md)) and
  their tests. It is Vite's root; `vite.config.ts` is at the top of the repository.
- `server/`: the room server and the MCP server for playing agents
  ([server/README.md](server/README.md), which covers the lobby too).
- `lobby/`: the lobby server, and the lobby for browser-hosted rooms as a
  Cloudflare Worker ([lobby/worker/README.md](lobby/worker/README.md)).
- `desktop/`: the Electron app (`deno task desktop`).
- `base/`: Icaro's own base content and QuakeC, the generators that build it
  (`base/gen/`) and their tests (`base/tests/`).
- `gamedata/`: where game data is on this machine, and the LibreQuake download
  (`deno task fetch-data`). Code only: the data itself is outside the repository.
- `templates/game/`: a starter game directory to copy (`GAMEDEV.md`).
- `tools/`: developer tools (`tools/dev/README.md`, `tools/browser/README.md`).
- `tests/`: Deno tests for the engine's logic, in folders that mirror `src/`
  (tests of several modules at once at the top), the network tests (`net/`)
  and the helpers all tests share (`support/`). The other folders' tests are in
  their own `tests/`.
- `docs/`: vision, plans, designs and audits ([docs/README.md](docs/README.md)).

`deno task` lists the commands, each with what it does. [AGENTS.md](AGENTS.md)
has the code style and Git workflow for contributors, human or not.

## License

Code: GNU GPL version 2 ([LICENSE](LICENSE)), as id Software released
[Quake's source](https://github.com/id-Software/Quake/blob/master/readme.txt)
under the GPL. For a game built on Icaro:

- **Your game's data may stay proprietary.** That covers your own maps, models,
  textures, sounds and music. Shipping a separate work alongside the engine
  doesn't by itself bring it under the GPL ([section 2](LICENSE), "mere
  aggregation").
- **Engine changes and any desktop build must offer source.** When you
  distribute a changed engine, or the engine in a compiled or packaged form (a
  desktop build, say), changed or not, offer its complete source under the GPL
  ([sections 2 and 3](LICENSE)). Copies of the unchanged source keep its notices
  and come with the licence ([section 1](LICENSE)).

The GPL covers the code only. LibreQuake has its own licences (BSD 3-clause art
and maps, GPL-2 QuakeC). id's Quake data, which players add themselves, has id's
terms, and its artwork and logo are id's art and marks. Quake's palette, which
Icaro's base ships, is public domain.
[THIRD_PARTY.md](THIRD_PARTY.md) lists these and the other code and data Icaro
ships or loads that it didn't write.

## Credits

- Original game by id Software ([source](https://github.com/id-Software/Quake))
- Original Three.js port (`three-quake`) by [@mrdoob](https://github.com/mrdoob)
  with [@claude](https://github.com/claude)
- Engine fixes and limit raises ported from
  [Ironwail](https://github.com/andrei-drexler/ironwail) by Andrei Drexler, and
  its ancestors [QuakeSpasm](https://sourceforge.net/projects/quakespasm/) and
  FitzQuake (GPL v2 or later)
