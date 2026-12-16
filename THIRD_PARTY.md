# Third-party software and data

What Icaro Engine ships or loads that it didn't write, with each item's licence
and source. Icaro's own licence is in [LICENSE](LICENSE) (GNU GPL version 2);
[README.md](README.md#license) says what that means for games built on it. The
items below keep their own terms, and **some of them are not under the GPL or
any other open-source licence**.

This is a record of what the sources say, not legal advice. **Not confirmed**
marks what couldn't be checked.

- **Shipped** means a file or code in this repository, so also in the deployed
  client or the room image if their file lists include it
  ([tools/client-build/build.js](tools/client-build/build.js),
  [apps/room-server/Dockerfile](apps/room-server/Dockerfile)).
- **Loaded** means fetched or installed to run the game, a server or a tool, but
  not kept in this repository.
- Not listed: developers' own tools (the Deno CLI on their machine, git, Docker,
  Wrangler, GitHub Actions), and data a player adds. Registered Quake data, the
  mission packs, the 2021 rerelease and CD rips are gitignored and are neither
  committed nor shipped.

**To add an entry**, add a bullet to the section it belongs in, in this form, so
that two branches adding entries rarely touch the same lines:

```markdown
- **Name and version.** What it is and where Icaro uses it. Licence: [name](link
  to the licence text or statement). Source: [name](link).
```

## Game data

- **Quake shareware `pak0.pak` (v1.06).** No longer shipped. It was in the
  repository as `static/pak0.pak` (from
  [three-quake](https://github.com/mrdoob/three-quake)), the client and the room
  image until LibreQuake replaced it; it remains in the repository's git
  history, which was not rewritten. Copyright id Software, **proprietary, not
  GPL**:
  [Quake shareware Limited Use Software License Agreement](https://github.com/id-Software/Quake/blob/bf4ac424ce754894ac8f1dae6a3981954bc9852d/WinQuake/data/SLICNSE.TXT)
  (dated June 21, 1996). A player may still add their own copy, or registered
  Quake's paks, in Options, Game data; those stay in that player's browser.
- **LibreQuake v0.09-beta.** Loaded: the browser's default game data, a free
  replacement for id1's. [src/platform/browser/librequake.ts](src/platform/browser/librequake.ts) downloads the
  pinned `full.zip` or `lite.zip` (`LQ_RELEASES` in [src/platform/librequake_release.ts](src/platform/librequake_release.ts)) when a player asks for it and keeps the files,
  its `docs/` licence files included, in that player's browser storage.
  **Shipped in the game-room image:** `apps/room-server/Dockerfile` fetches `full.zip`
  (SHA-256 checked) while building and keeps `id1/pak0.pak`, `id1/pak1.pak` and
  the loose `id1/maps/`, with the zip's licence texts (`id1/docs/copying`,
  `id1/docs/misc-docs/copying` and `id1/docs/readme-important-licence-info`),
  which the BSD 3-clause licence asks a redistribution to reproduce;
  `tools/check_container_image.sh` fails if one is missing. The tests,
  benchmarks and servers use the same files, which `deno task fetch-data`
  (`tools/fetch_data.js`) puts in `librequake/` of the data folder outside the
  repository (`$ICARO_DATA`, else `~/.quake/`). Nothing of it is in this
  repository or the deployed client
  ([docs/librequake-content.md](docs/librequake-content.md) covers hosting).
  Licence: models, textures, sounds and maps under the BSD 3-clause licence
  (`docs/COPYING` in the zip); the QuakeC, `progs.dat` and `pop.lmp` under the
  GPL-2 (`docs/misc-docs/COPYING`), as the zip's
  `docs/README-IMPORTANT-LICENCE-INFO` says. Source:
  [lavenderdotpet/LibreQuake](https://github.com/lavenderdotpet/LibreQuake).
- **Quake's `gfx/palette.lmp`, in `content/base/gfx/`.** id Software's original
  palette, committed (768 bytes, SHA-256
  `6b20b5bc4ea965ef1852b05670d043ca16148a0ecad4e63028121c8aebc268fe`, the same
  bytes as `gfx/palette.lmp` in id's `id1/pak0.pak`) and written into Icaro's
  own base pak by `deno task base-build`
  ([docs/base-content.md](docs/base-content.md)). Quake content (textures,
  skins, fullbright and colour ranges) assumes it. The built client ships
  that pak (`static/icaro/id1/pak0.pak`, built by `deno task client-build`).
  Licence: public domain, as John Carmack stated
  ([archived post](https://web.archive.org/web/20251111090805/https://nitter.tiekoetter.com/ID_AA_Carmack/status/1858891526996169135)).

## Images, icons and fonts

All shipped in the repository or built into the client. None of them is id
Software's art.

- **The Icaro mark: `apps/web/static/icon.svg`.** The page icon, a sun above two raised
  wings. Drawn for Icaro; Icaro's own, under the repository's licence
  ([LICENSE](LICENSE)).
- **Other icons, launch images and the launcher's backdrops:**
  `static/icon.png`, `static/icon-192.png`, `static/icon-maskable-512.png`,
  `static/apple-touch-icon.png`, `static/splash/*.png` and
  `static/backdrop-{wide,tall}.png` are not in the repository: the build and the
  development server draw them
  ([content/base/gen/launcher_art.js](content/base/gen/launcher_art.js)) and the client
  ships them. The icons and launch images are renderings of `icon.svg`'s shapes
  (the maskable one scaled to fit the safe zone), under the same licence. The
  backdrops are the base's start room through the base's palette,
  `content/base/gfx/palette.lmp`, which is Quake's (above).
- **Menu label: `content/base/engine/menu/continue.txt`.** The main menu's Continue row,
  which Icaro adds above Quake's rows while in a game, in plain block letters
  drawn for Icaro as a text bitmap and built into the engine pak
  (`content/base/gen/engine_pak.js`). Icaro's own, under the repository's licence. The
  other menu rows and graphics come from the loaded game data.
- **The base pak's console art: `content/base/fonts/small.glyphs`, `content/base/gen/`.**
  Icaro's own 8x8 console font (printable ASCII, drawn as text bitmaps for this
  repository, not traced from or copied from id's, LibreQuake's or any other
  font) and the code that draws `conchars`' other glyphs, `conback`, `backtile`,
  `disc`, `net` and `turtle` ([docs/base-content.md](docs/base-content.md)).
  Icaro's own, under the repository's licence ([LICENSE](LICENSE)).
- **Fonts:** no third-party font is shipped or loaded. The page's own text uses
  the browser's fonts, and the game's lettering comes from the loaded game data
  or, in the base pak, from Icaro's own console font (see above).

## Ported and derived code

Shipped as JavaScript and TypeScript in `src/` and `apps/room-server/`. These
are ports and changes, so the files are not copies of the originals. A file's
header or a comment names what it follows; to list the files that cite the later
ports:

```bash
rg -il 'ironwail|quakespasm|fitzquake|johnfitz' src server
```

- **Quake (WinQuake, GLQuake and QuakeWorld), id Software.** The engine is a
  port of it. Licence:
  [GPL version 2 or later](https://github.com/id-Software/Quake/blob/bf4ac424ce754894ac8f1dae6a3981954bc9852d/WinQuake/common.c#L1-L19)
  (file headers; see also id's
  [readme](https://github.com/id-Software/Quake/blob/bf4ac424ce754894ac8f1dae6a3981954bc9852d/readme.txt)).
  Source: [id-Software/Quake](https://github.com/id-Software/Quake).
- **three-quake, mrdoob.** The Three.js port that Icaro was forked from, made
  with Claude. This repository's history includes three-quake's up to commit
  [`6d6177b`](https://github.com/mrdoob/three-quake/commit/6d6177b11f81f390d8e527dd5dd738d981eb13fa).
  Licence:
  [GPL version 2](https://github.com/mrdoob/three-quake/blob/6d6177b11f81f390d8e527dd5dd738d981eb13fa/LICENSE)
  (its README says "Code: GPL v2"). Source:
  [mrdoob/three-quake](https://github.com/mrdoob/three-quake).
- **Ironwail, Andrei Drexler and its other authors.** Fixes, limits and whole
  features: the headers of `fog.ts`, `sky.ts`, `md5_mesh.ts`,
  `entity_alpha.ts`, `screen_warp.ts`, `gamma.ts`, `image.ts`,
  `qc_sprintf.ts`, `default_cfg.ts`, `unicode_translit.js`, `output.ts` and
  `waterfx_worklet.ts` cite it, as do comments elsewhere. Licence:
  [GPL version 2 or later](https://github.com/andrei-drexler/ironwail/blob/3fa96fe3a2119b17c7be4f7b747ea3e7c3c455aa/Quake/gl_fog.c#L1-L23)
  (file headers;
  [LICENSE.txt](https://github.com/andrei-drexler/ironwail/blob/3fa96fe3a2119b17c7be4f7b747ea3e7c3c455aa/LICENSE.txt)).
  Source: [andrei-drexler/ironwail](https://github.com/andrei-drexler/ironwail).
- **QuakeSpasm, and FitzQuake before it.** `image.ts` ports its TGA loader,
  `gamma.ts` its gamma and contrast shader, `default_cfg.ts` carries its
  `default.cfg` (by way of Ironwail), and comments elsewhere cite its changes
  and FitzQuake's (John Fitzgibbons), some of which credit MarkV. Licence:
  [GPL version 2 or later](https://github.com/sezero/quakespasm/blob/13f16f2b28f288ba29a0222c28bcf1e41d60cc5a/Quake/image.c#L1-L21)
  (file headers, which name FitzQuake's authors too). Source:
  [QuakeSpasm](https://sourceforge.net/projects/quakespasm/)
  ([sezero/quakespasm](https://github.com/sezero/quakespasm)).
- **QuakeSpasm `snd_umx.c`, O. Sezer.** `umx.ts` ports its Unreal UMX
  container parser (which its header says is partly based on Andy Ward's Unreal
  Media Ripper), and `cd_audio.ts` follows `bgmusic.c` for the music formats,
  their search order and the `music` commands. Licence:
  [GPL version 2 or later](https://github.com/sezero/quakespasm/blob/13f16f2b28f288ba29a0222c28bcf1e41d60cc5a/Quake/snd_umx.c#L1-L22)
  (file header). Source:
  [sezero/quakespasm](https://github.com/sezero/quakespasm).
- **Quakespasm-Spiked, Spike.** `alias.ts` and `brush.ts` cite it for two features (holey
  alias skins and the water visibility check), `server_builtins.ts` for `infokey` and
  the numbers of builtins #79 and #80, `physics.ts` and `builtins/core.ts` for
  rotating pushers only after `DP_SV_ROTATINGBMODEL` is asked for, and
  `server_init.ts` for the `sv_aim` default; `fte.ts` and `client/net/parse/` for
  reading demos with FTE protocol extensions; `world.ts` credits Spike for a fix
  taken by way of Ironwail. Licence:
  [GPL version 2 or later](https://github.com/Shpoike/Quakespasm/blob/4c0c55f7830715cf8670f586c7be01ebce262d23/Quake/gl_model.c#L1-L22)
  (file headers). Source:
  [Shpoike/Quakespasm](https://github.com/Shpoike/Quakespasm).
- **FTEQW, the FTE team.** `builtins/core.ts` ports its `Q_ftoa` and the
  `ftos` and `vtos` number formats, with the `pr_brokenfloatconvert` cvar.
  `stain.ts` and the particle code port its lightmap stains.
  `iqm.ts` and `skeleton.ts` port its IQM model loader (with its
  `FTE_EVENT` list) and bone matrices; `skeleton.ts` and
  `skeleton_object.ts` port its skeleton objects and model events.
  Licence:
  [GPL version 2 or later](https://github.com/fte-team/fteqw/blob/f09ac7cccd2d713ddf881d3f1324703082c2cfe4/engine/common/common.c#L1-L19)
  (file headers). Source:
  [fte-team/fteqw](https://github.com/fte-team/fteqw).
- **DarkPlaces `sprintf`.** `qc_sprintf.ts` ports Ironwail's
  `PF_sprintf_internal`, which its header traces to DarkPlaces' `VM_sprintf`.
  Licence: DarkPlaces'
  [`prvm_cmds.c`](https://github.com/DarkPlacesEngine/darkplaces/blob/6d754e4372fea51fd97689231ecd2ebcbb4c9ad7/prvm_cmds.c#L1-L6)
  has no licence block of its own, only a note that the same copyright as in
  `pr_cmds` applies (id's
  [`pr_cmds.c`](https://github.com/id-Software/Quake/blob/bf4ac424ce754894ac8f1dae6a3981954bc9852d/WinQuake/pr_cmds.c)
  is GPL version 2 or later). Source:
  [DarkPlacesEngine/darkplaces](https://github.com/DarkPlacesEngine/darkplaces).
- **Unidecode tables.** `unicode_translit.js` is the table from Ironwail's
  [`unicode_translit.h`](https://github.com/andrei-drexler/ironwail/blob/3fa96fe3a2119b17c7be4f7b747ea3e7c3c455aa/Quake/unicode_translit.h),
  which is generated with the Python `unidecode` package. Licence:
  [GPL version 2 or later](https://github.com/avian2/unidecode/blob/158ec2c7e7b5d4bc7894cb2a99e050cdf3229c48/README.rst#copyright)
  (original tables copyright Sean M. Burke, later additions Tomaž Šolc). Source:
  [avian2/unidecode](https://github.com/avian2/unidecode).

## Libraries the page loads

`apps/web/index.html`'s import map loads these with integrity hashes, and [sw.js](apps/web/sw.js)
caches them in the player's browser. They are published builds copied into
[vendor/](vendor/README.md), each beside its licence texts, so
this repository and the client redistribute them. Under Deno, `three` is the
same npm package (`npm:three`), and zip.js comes from jsDelivr.

- **Three.js 0.187.0** (`three`, `three/webgpu`, `three/tsl`). The renderer
  (`WebGPURenderer` with WebGL2 fallback and TSL `NodeMaterial`). Installed from
  npm (`deno.json`) and bundled & tree-shaken by Vite 8
  (Rolldown). Licence:
  [MIT](https://github.com/mrdoob/three.js/blob/r187/LICENSE). Source:
  [mrdoob/three.js](https://github.com/mrdoob/three.js/tree/r187).
- **Miski 1.0.0-beta.7** (`@phughesmcr/miski`, `@phughesmcr/miski/quake-compat`),
  with its dependencies `@phughesmcr/partitionedbuffer` 0.5.0,
  `@phughesmcr/bitpool` 0.9.1 and `@phughesmcr/booleanarray` 0.13.0, by
  P. Hughes. The edict table's word block and slot allocation
  (`src/vm/edict.ts` `prAllocEdicts`, `edAlloc`), on the page, in the server Worker and in the room server.
  JSR packages, installed through JSR's npm registry (`.npmrc`, `deno.json`)
  and bundled by Vite. Licence: MIT (each package's `LICENSE`). Source:
  [phughesmcr/Miski](https://github.com/phughesmcr/Miski),
  [phughesmcr/PartitionedBuffer](https://github.com/phughesmcr/PartitionedBuffer),
  [phughesmcr/bitpool](https://github.com/phughesmcr/bitpool),
  [phughesmcr/booleanarray](https://github.com/phughesmcr/booleanarray).
- **lean-qr 2.7.4** (`lean-qr`), by David Evans. Makes the invite screen's QR
  code (`src/ui/menu/invite.ts`) in the page; it sends nothing. Installed from
  npm (`deno.json`) and bundled by Vite. Licence:
  [MIT](https://github.com/davidje13/lean-qr/blob/main/LICENSE). Source:
  [davidje13/lean-qr](https://github.com/davidje13/lean-qr).
- **nipplejs 1.0.4.** The touch move stick. Licence:
  [MIT](vendor/nipplejs-1.0.4/LICENSE). Source:
  [yoannmoinet/nipplejs](https://github.com/yoannmoinet/nipplejs/tree/v1.0.4).
- **zip.js 2.25.1** (`zip-core-external.min.js`, and `zip-module.wasm` for
  browsers that can't inflate natively). Unpacks LibreQuake's download; imported
  only when a download is unpacked. Licence:
  [BSD 3-clause](vendor/zip.js-2.25.1/LICENSE). The wasm is built from
  [zlib-streams](https://github.com/gildas-lormeau/zlib-streams):
  [BSD 3-clause, zlib and Chromium's BSD licence](vendor/zip.js-2.25.1/LICENSE-zlib-streams).
  **Not confirmed:** which commit zip.js built it from. Source:
  [gildas-lormeau/zip.js](https://github.com/gildas-lormeau/zip.js).
- **libopenmpt 0.8.10, from chiptune3 0.8.10** (`libopenmpt.worklet.js`, an
  Emscripten build with the WebAssembly inlined). Plays tracker music (`.mod`,
  `.s3m`, `.xm`, `.it`, and the module in a `.umx`) through
  [src/platform/browser/audio/bgm_tracker.ts](src/platform/browser/audio/bgm_tracker.ts); imported only when such a file is
  found. Icaro loads only this file, not chiptune3's player. Licences:
  libopenmpt is
  [BSD 3-clause](vendor/chiptune3-0.8.10/LICENSE-libopenmpt); chiptune3's
  own code, which includes the polyfills at the top of the file, is
  [MIT](vendor/chiptune3-0.8.10/LICENSE) and says the compiled libopenmpt
  keeps the OpenMPT BSD licence. Compiled in with it:
  - from libopenmpt's source: [miniz](https://github.com/richgel999/miniz)
    ([MIT](vendor/chiptune3-0.8.10/LICENSE-miniz)), an adaptation of
    [TinyFFT](https://github.com/ryuhei-mori/tinyfft)
    ([BSD 2-clause](vendor/chiptune3-0.8.10/LICENSE-tinyfft)),
    [minimp3](https://github.com/lieff/minimp3)
    ([CC0](https://github.com/lieff/minimp3/blob/master/LICENSE)),
    [stb_vorbis](https://github.com/nothings/stb) (public domain, or MIT) and
    the Opal OPL3 emulator (public domain, by Shayde/Reality). The build reports
    no mpg123, libvorbis or zlib, so no LGPL code.
  - from Emscripten: its runtime and JavaScript glue
    ([MIT or NCSA](vendor/chiptune3-0.8.10/LICENSE-emscripten)), the
    [musl](vendor/chiptune3-0.8.10/LICENSE-musl) C library (MIT), the
    dlmalloc allocator (public domain; Emscripten's default) and LLVM's libc++
    and other runtime libraries
    ([Apache 2.0 with the LLVM exception](vendor/chiptune3-0.8.10/LICENSE-llvm)).
    **Not confirmed:** which Emscripten release built the file.

  Source: [OpenMPT](https://lib.openmpt.org/libopenmpt/) and
  [DrSnuggles/chiptune](https://github.com/DrSnuggles/chiptune).

## Hosted services

Code and services from other hosts that the game calls. Icaro ships none of
them.

- **Cloudflare Turnstile `api.js`.** The page loads it from
  `challenges.cloudflare.com` to check a player before creating a room, and the
  lobbies call Turnstile's Siteverify. Proprietary: no open-source licence
  found. Terms: whatever the site owner agreed with Cloudflare (**not
  confirmed** which document); data handling:
  [Turnstile Privacy Addendum](https://www.cloudflare.com/turnstile-privacy-policy/).
  Source: [Turnstile docs](https://developers.cloudflare.com/turnstile/).
- **Cloudflare STUN and TURN.** Browser-hosted rooms use them to connect
  players; they are network services, with no code to ship. Terms: Cloudflare's.
  Source:
  [Cloudflare TURN docs](https://developers.cloudflare.com/realtime/turn/).

## Servers, packages and tools

npm and JSR package versions are pinned in [deno.lock](deno.lock), the one
lockfile for the workspace (the root and `apps/room-server/`). None of these packages is
in this repository or the client. `apps/room-server/game_server.ts` imports no npm
package but Miski (above).

- **MCP TypeScript SDK: `@modelcontextprotocol/server` and
  `@modelcontextprotocol/core` 2.5.0.** Loaded by `apps/headless/agent_mcp.ts` only.
  Licence:
  [Apache-2.0](https://registry.npmjs.org/@modelcontextprotocol/server/2.5.0)
  per the packages' metadata; the repository's
  [LICENSE](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/LICENSE)
  says it is moving from MIT, and some contributions remain MIT. The Apache
  Foundation reports that the FSF
  [doesn't consider Apache-2.0 compatible with GPL version 2](https://www.apache.org/licenses/GPL-compatibility.html),
  only with version 3. Source:
  [modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk).
- **zod 4.6.7.** Loaded by `apps/headless/agent_mcp.ts`, and a dependency of the MCP
  SDK. Licence: [MIT](https://github.com/colinhacks/zod/blob/v4.6.7/LICENSE).
  Source: [colinhacks/zod](https://github.com/colinhacks/zod).
- **`@opentelemetry/api` 1.9.1.** A dependency of the MCP SDK; Icaro leaves the
  SDK's telemetry off. Licence:
  [Apache-2.0](https://registry.npmjs.org/@opentelemetry/api/1.9.1) per the
  package's metadata. Source:
  [open-telemetry/opentelemetry-js](https://github.com/open-telemetry/opentelemetry-js).
- **`@babel/parser` 8.1.7,** with `@babel/types` 8.1.6,
  `@babel/helper-string-parser` 8.1.5 and `@babel/helper-validator-identifier`
  8.1.5. Loaded by `tools/layer_graph.js`, `tests/support/import_graph.ts` and
  `apps/room-server/tests/dedicated_server_graph_test.js`. Licence:
  [MIT](https://github.com/babel/babel/blob/v8.1.7/LICENSE). Source:
  [babel/babel](https://github.com/babel/babel).
- **Deno 2.9.9 and the room image's base.** The image built from
  [apps/room-server/Dockerfile](apps/room-server/Dockerfile) starts from
  `denoland/deno:debian-2.9.9`, so whoever publishes that image also ships Deno,
  tini and Debian packages. Licences: Deno
  [MIT](https://github.com/denoland/deno/blob/v2.9.9/LICENSE.md), tini
  [MIT](https://github.com/krallin/tini/blob/master/LICENSE), and each Debian
  package its own (`/usr/share/doc/*/copyright` in the image). **Not
  confirmed:** the licences of the components built into the Deno binary.
  Source: [denoland/deno_docker](https://github.com/denoland/deno_docker).
- **Electron** left this tree. The branch `archive/desktop-electron` keeps
  the host. Its MIT and Chromium notices stay on that branch.
- **Gymnasium and NumPy, versions not pinned.** Python packages that only
  [tools/agent/icaro_env.py](tools/agent/icaro_env.py) imports. Installing them
  brings their own dependencies, which aren't listed here. Licences: Gymnasium
  [MIT](https://github.com/Farama-Foundation/Gymnasium/blob/main/LICENSE), NumPy
  [BSD-3-Clause](https://github.com/numpy/numpy/blob/main/LICENSE.txt), with
  bundled parts under other permissive licences
  ([package metadata](https://pypi.org/pypi/numpy/json)). Sources:
  [Farama-Foundation/Gymnasium](https://github.com/Farama-Foundation/Gymnasium),
  [numpy/numpy](https://github.com/numpy/numpy).
