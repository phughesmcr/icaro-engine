# Client Worker: the game page as static files

A Cloudflare Worker with static assets that serves the browser client at
`https://quake.anglezarke.games`. The lobby for rooms hosted in browsers is a
separate Worker (`../../lobby/worker/`), routed at `/mp/lobby` on the same hostname, so
the page's default lobby (`wss://<host>/mp/lobby`) needs no `?server=`. Nothing
here depends on a home machine.

Static asset requests are free and don't count towards the Workers request
allowance. A small script runs for the page itself (`/`) and nothing else (see
"Headers and caching"), so each page load is one Workers request: the Free
plan's 100,000 a day is far more than the game needs. Limits that matter: 25 MiB
per file and 20,000 files per version.

## Files

- `tools/client-build/build.js`: fills `apps/web/dist/` from an allowlist and bundles the engine
  (`deno task client-build`, or `deno task client-build-game <game>` for a
  fork's game directory). It runs the steps; the rest is in six modules
  that `apps/web/tests/client_build_test.js` drives:
  - `policy.js`: what may be deployed (the allowlist, the deny check, the
    `dist/` check);
  - `game_ship.js`: whether a fork's game directory may ship, and its paks;
  - `bundle.js`: Vite's inputs and output, source maps, `sw.js` and
    `_headers`;
  - `join.js`: adds a game to a finished engine build;
  - `game_settings.js`: checks a game's `icaro.json` and applies it to the page;
  - `licences.js`: the file of licence texts.
- `wrangler.jsonc`: the Worker, its assets folder (`apps/web/dist/`) and the Custom
  Domain.
- `src/worker.js` and `src/nonce.js`: the script that adds a nonce to the page's
  policy. It lives outside `dist/`, so it is never served.
- `apps/web/dist/`: build output, gitignored. Never edit it by hand.

Below, `dist/` is `apps/web/dist/`, and `build.js`, `policy.js`, `game_ship.js`,
`bundle.js`, `join.js` and `game_settings.js` are in `tools/client-build/`.

## What gets deployed

`build.js` copies only files git tracks, from `apps/web/` (`index.html`, `sw.js`,
`manifest.webmanifest`, `privacy/index.html` and `static/`, each to the same
path in `dist/`),
`src/` and `LICENSE`. It fails if any of them
is a pak (no game data is copied), sits in a registered-data or music folder
(`hipnotic`, `rogue`, `rerelease`, `id1`, `mg1`, `mg3`, `dopa`, `ctf`,
`librequake`, `music`), or is a key, certificate, env file or dotfile. It then
checks what landed in `dist/` against the same rules. It refuses to run while a
client file, `content/base/` or `tools/formats/` has uncommitted changes, so a deploy is
what `HEAD` holds; `--allow-dirty` overrides that for a test deploy.
It writes `static/licences.txt`, which the launcher links (`licences.js`), and fails
if a vendored or npm library has no licence file. A fork that changes the engine names
its own repository in `src/platform/source_url.ts`, which the launcher, the credits and
that file link.
`apps/web/tests/client_build_test.js` covers the rules and checks that every file `sw.js`
precaches and `index.html` links is on the allowlist. `apps/web/static/llms.txt` (the
play surface, for agents on the page) is copied as it is, and the build fails
without it.

Two paks are always deployed, both Icaro's own: its base, at
`static/icaro/icaro/pak0.pak`, and its engine pak, at `static/icaro/engine.pak`.
The build makes them from the tracked files in `content/base/` with
`deno task
base-build`'s code (no compiler: `progs.dat` is committed), and the
check on `dist/` allows those exact paths and no other pak, except a game
directory's below.

### A fork's game directory

A fork that makes its own game as a game directory over Icaro's base ships it
with:

```bash
deno task client-build-game <game>
```

It makes the engine build that `client-build` makes, then joins the game to it
(`join.js`). The second step needs only the finished folder and the game's folder, and
adds:

- **The game's paks**, from the data folder (`$ICARO_DATA`, else `~/.quake`),
  never from git: `<data>/icaro/<game>/pak0.pak`, `pak1.pak`, ... go to
  `dist/static/icaro/<game>/` under the same names, lower-cased. Nothing else in
  the folder ships (the build lists what it left out), so keep `progs.dat`,
  maps and the rest inside the paks. Each pak must be under 25 MiB. The game's
  `icaro.json` and the pictures it names are the exception (below).
- **The default game**: `dist/index.html` gets
  `<meta name="icaro-game" content="<game>">`, and a visit whose URL names
  neither `?base=` nor `?game=` (a bare visit, a `?map=` or `?room=` link)
  becomes `?base=icaro&game=<game>` before the page reads it
  (`urlCfgDefaultGameSearch`). `?base=` or `?game=` still pick other content. The launcher
  (`?launcher=1`) then offers only the game's Play; other content needs a
  link with its `?base=`.
- **Offline play**: `sw.js`'s `GAME_PAKS` lists the game's paks, which the
  worker keeps with Icaro's own (see "Headers and caching"), and `_headers`
  gives them the paks' `Content-Type`.

#### The game's own page: icaro.json

Without one, the page keeps Icaro's title, address and share card. With
`<data>/icaro/<game>/icaro.json`, the build gives the page the game's own:

```json
{
  "id": "swarm",
  "name": "Swarm",
  "shortName": "Swarm",
  "description": "Hold out with your friends, wave after wave.",
  "url": "https://swarm.example/",
  "contact": "mailto:someone@swarm.example",
  "firstMap": "arena",
  "players": { "default": 4, "max": 8 },
  "rooms": { "type": "coop", "hide": ["teamplay", "fraglimit", "timelimit"] },
  "lobby": "wss://swarm.example/mp/lobby",
  "icon": "icon.png",
  "shareImage": "share.png"
}
```

| Setting | Changes |
| --- | --- |
| `id` (required) | nothing; it must be `<game>` |
| `name` (required) | the title, share card, installed app, launcher, loading screen and privacy page |
| `shortName` | the installed app's short name; else `name` |
| `description` (required) | the page's description, share card, installed app, launcher and loading screen |
| `url` (required) | the canonical address and the share card. `https:`, the folder the page is served from, with no `?` or `#` |
| `contact` | the privacy page's Contact section (`https:` or `mailto:`); left out, the section goes |
| `icon` | the page's, app's and loading screen's icon: a PNG, 512 pixels square. Left out, Icaro's mark stays |
| `shareImage` | the share card's picture, a PNG. Left out, the icon; with neither, no picture |
| `style` | the launcher's and loading screen's look ([web](../../../docs/wiki/web.md#a-games-look)): `backdropWide`, `backdropTall`, `accent`, `font`, `loadingText` |
| `firstMap` | New Game, the page's first map, the room menu's first level and a dedicated server's map without `-map`: letters, digits and `_`, at most 32. Left out, `start`. The build stops unless the game's paks or Icaro's have `maps/<firstMap>.bsp`; it looks nowhere else |
| `players` | the room menu's first Max players (`default`) and its limit (`max`), 1 to 24; the menu always offers at least 2, and never more than 16, which is what a room hosted in a browser holds. `default` is also a dedicated server's `-maxclients`, unless one is given, and `max` caps the server's count then too, so `{"max": 2}` gives 2 |
| `rooms` | the room menu's first Game Type (`type`: `coop` or `deathmatch`) and the rows it leaves out (`hide`: `teamplay`, `fraglimit`, `timelimit`), which it sets to 0. `coop` is also a dedicated server's `-coop 1` unless `-coop` is given or `-map` lists several |
| `lobby` | where the page finds rooms: a `wss:` address ending in `/lobby`, with no user name, `?` or `#`. Left out, `/mp/lobby` on the page's own host |

`icon` and `shareImage` name files beside `icaro.json`, not paths, as do the
`style` files. Icaro's iOS
launch images are left out, so an installed game has none. The launcher's engine
source and licence links always stay.

The build writes `name` and `lobby` into `<meta name="icaro-name">` and
`<meta name="icaro-lobby">` (without its `/lobby`, as `?server=` takes it), which the engine reads from the page only, never
from a pak (`src/platform/page_settings.ts`). The player isn't asked about the
`lobby`; a `?server=` link that names another still is. The lobby is the maker's
to run: Icaro's deployed lobby refuses other sites' pages, through its
`LOBBY_ORIGINS` ([wrangler.jsonc](../../lobby/worker/wrangler.jsonc)).

The build also adds the file itself to the game's last pak, in place of any
`icaro.json` there, and the engine reads `firstMap`, `players` and `rooms`
from it (`src/platform/game_settings.ts`), so a room server run on the built
paks reads it too. Where no pak holds it, the room server reads a loose `icaro.json`
in the game's folder. A bad value there is ignored.

The engine also reads `touch`, the game's own touch buttons
([mobile](../../../docs/wiki/mobile.md#a-games-buttons)). `source`
([the design](../../../docs/design/shipping-a-game.md#the-settings-file)) is
checked, but nothing reads it yet, and the build says so. A setting that isn't
listed, a missing required one or a bad value stops the build.

The privacy page's other words stay, with the game's name for Icaro's. They
describe Icaro's own site: a game hosted elsewhere must check what they say about
Cloudflare and the lobby.

What it refuses, before it touches `dist/`:

- a game named like a folder of id's, commercial or LibreQuake's data, music,
  a mission pack or a reserved game directory (`id1`, `hipnotic`, `rogue`,
  `quoth`, `rerelease`, `mg1`, `mg3`, `dopa`, `ctf`, `librequake`, `music`,
  `icaro`, `splash`, `screenshots`), in any case, or a name `?game=` wouldn't
  take;
- a symlink for `<data>/icaro/`, the game's folder or anything in it, which
  could point at id's data;
- a folder without `pak0.pak`, a pak numbered past a gap (it would never
  load), and a file that isn't a pak;
- a pak holding any file (1 KiB or larger, under any name) that is also in a
  pak of id's or commercial data in the same data folder: the paks under
  `id1/`, `hipnotic/`, `rogue/`, `rerelease/`, `mg1/`, `mg3/`, `dopa/` and
  `ctf/`. Files of Icaro's own paks are allowed. LibreQuake's aren't compared:
  its licences let a game ship them, with their credits. A `.pak` there
  that can't be read (cut short, a bad directory, no permission) stops the
  build, since it couldn't be compared; only a file without a pak's `PACK`
  header is passed over.

The comparison only sees the data that is on the build machine, and only inside
paks: loose files in id's or commercial folders (an unpacked `id1/maps/`) aren't
read, so unpack nothing there you might copy into a game. Build where id's and the rerelease's data, if you have them, are in the
data folder. It reads the whole disk (`--allow-read`), since the data folder can
be anywhere, and is never skipped as cached.

A plain `deno task client-build` empties `dist/` first, so nothing of a game
stays in it. It then runs its cached step, `client-build-cached`: when no input has
changed and there is no new commit, Deno puts the last build's files back instead
of building. (The build takes only files git tracks and names the commit in
`static/licences.txt`, so the first build after a commit runs in full.) Don't run
that step by itself: Deno removes nothing when it puts files back.

`apps/web/src/main.ts` and `src/` aren't copied. The build bundles them (see "The bundle"
below), and the bundle may be made only from files the allowlist selected.

Registered data never reaches the Worker: `.gitignore` keeps it out of git, the
build copies only tracked files, and the deny check runs twice. Never point
`assets.directory` anywhere but `dist/`, and never run wrangler from the
repository root.

## The bundle

Vite 8 (Rolldown, `vite.config.ts`) bundles `apps/web/src/main.ts`, what it imports from
`src/` (Workers and AudioWorklets included) and the libraries in
`vendor/` and `node_modules/three` into content-hashed files in
`dist/assets/`. Run `deno install` once first; `deno.json` pins Vite and
three. `deno task serve` runs Vite's dev server on the unbundled modules.

- **No import map.** The source `apps/web/index.html` keeps its import map as the list of
  vendored libraries and their integrity hashes; the Vite plugin strips it, and
  the build fails if the built page still has one.
- **Workers.** The build fails unless Vite emitted every Worker and worklet in
  `CLIENT_WORKER_ASSETS` (`bundle.js`), and if the page links an asset that isn't in
  `dist/`.
- **Engine chunk.** `apps/web/src/main.ts` loads the engine (`apps/web/src/engine_start.ts`, with
  three.js) and the games (`src/games/client_registry.ts`) by dynamic `import()`
  after the intro page. Vite adds no preload for that, so the
  `icaro-engine-preload` plugin in `vite.config.ts` adds `modulepreload` links for
  whatever the entry imports that way to `dist/index.html`: the browser fetches them
  with the entry chunk, and the service worker's precache (next item) holds them.
- **Service worker.** `dist/sw.js` precaches the hashed entry, preload and
  Worker assets (but not the Worker of `?agent=` pages) in place of `apps/web/src/main.ts`, and its `CACHE_NAME` gets a 12-character
  build id, so each deploy has a cache of its own. The last one's is dropped once
  no page that was open when the new worker took over is left.
- **Caching.** `_headers` marks `/assets/*` immutable: a changed file gets a new
  name.
- **Source maps.** Each map names its sources by repository path, and may name
  only files the build selected or `node_modules/three`. Only developer tools
  ask for them, so they add nothing to a player's download.

## Deploy

```bash
deno task client-build
```

```bash
cd apps/edge/client && deno task wrangler deploy
```

Each deploy uploads only files that changed. Players get the new version on
their next load: `sw.js` fetches the page and code network-first, and keeps its
precache under a `CACHE_NAME` that names the build, so the new worker drops the
old build's cache when it activates. The only paks deployed are Icaro's own two,
its base and its engine pak, and a fork's game directory's when it builds with
`client-build-game` (see "What gets deployed"): LibreQuake and a player's own
data live in the player's browser storage.

LibreQuake's release zips are too big for static assets (25 MiB a file) and
aren't deployed here: `../librequake/` serves `/static/librequake/v0.09-beta/`
from R2 on a route in front of this Worker (see `docs/wiki/games.md#librequake`,
Hosting). Until it is deployed the intro page's download button reports the
download isn't available, and only a player's own Quake files (Options, Game
data) can be played.

### First deploy

The Custom Domain makes the Worker the hostname's origin and creates its DNS
record. Workers on routes run in front of it (Cloudflare's Custom Domains page,
"Interaction with Routes"), which is how the lobby's `/mp/lobby*` route gets its
path. Cloudflare can't create it while the hostname has another DNS record.
`quake.anglezarke.games` is set up this way already; for another hostname, change
it in both Workers' `wrangler.jsonc`, then:

1. In the dashboard (DNS, Records for the zone), delete any record the hostname
   has. If it served a site, that site is unreachable until step 2.
2. Run the two commands above. Wrangler creates the Custom Domain and its
   record.
3. Deploy the lobby (`../../lobby/worker/README.md`) and store its secrets
   (Turnstile, TURN). Its route needs the record from step 2.
4. Check that the page loads, and that `curl -i https://<hostname>/mp/lobby`
   answers 426 "WebSocket only" (the lobby Worker) rather than 404 (this Worker:
   the route isn't running). Then check that hosting a room works (the Turnstile
   widget's hostnames must include the hostname).

## Headers and caching

`build.js` writes `dist/_headers` (`bundle.js`), which Workers static assets apply to every
response (`Client_Headers`):

- `Content-Security-Policy`: scripts from this origin and Turnstile only. The
  build adds a SHA-256 hash for any inline script, but the built page has none.
  No framing (`frame-ancestors 'none'`), no
  plugins, no `<base>`. `connect-src` allows any `https:` or `wss:` host, since
  `?server=` may name any lobby. Inline styles are allowed (the `<style>` block,
  touch controls, the intro page).
- A nonce, on the page alone. Cloudflare's JavaScript Detections (on with Bot
  Fight Mode) injects an inline script into HTML that changes with every
  request, so no hash can cover it. When the policy's `script-src` holds a
  nonce, Cloudflare reads it and puts it on the scripts it injects. The Worker's
  script runs only for `/` (`run_worker_first`), takes the asset response with
  its `_headers`, and adds a fresh `'nonce-…'` to `script-src` (`src/nonce.js`).
  Without the nonce, the console
  shows a policy violation for Cloudflare's script and JavaScript Detections
  doesn't run.
- `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`,
  `Cross-Origin-Opener-Policy: same-origin`, a `Permissions-Policy` that turns
  off camera, microphone, geolocation, payment and USB, and
  `Strict-Transport-Security` for a year (this hostname only, no preload).

The policy was checked in a browser against `wrangler dev` (the `client-worker`
preview in `.claude/launch.json`), while the client still shipped id's shareware
pak: E1M1 loaded and rendered, the service worker registered and cached, and the
Turnstile widget rendered, with no policy violations. It hasn't been repeated
with LibreQuake, whose download was checked separately
(`docs/wiki/games.md#librequake`). `connect-src` refuses `ws://` lobbies, so this
page (deployed or under `wrangler dev`) can't reach a local lobby, neither the
`ws://127.0.0.1:4433` that a `localhost` page uses nor one `?server=` names. Use
`deno task serve` for local multiplayer work.

Caching is Cloudflare's default: no long-lived caching (`max-age=0`,
`must-revalidate`) and an `ETag`, so a repeat load costs a 304 per file. No
cross-origin isolation headers are set or needed (the engine doesn't use
`SharedArrayBuffer`).

Icaro's two paks, and a game directory's, are sent as
`Content-Type: application/x-protobuf` (also in `_headers`). They are no protobuf: Cloudflare compresses only a fixed list of
content types, `application/octet-stream` isn't on it and this one is. Under
`wrangler dev` the 825,015-byte pak came as 111,576 bytes of Brotli or 130,402
of gzip. The deployed edge hasn't been checked.

Static assets ignore `Range` and answer with the whole file (seen under
`wrangler dev`). A browser asks for no compression on a `Range` request, so the
page and `sw.js` both ask for Icaro's paks without one, and they come compressed
whether or not the worker controls the page yet. `sw.js` keeps them, and the
paks a game build lists in `GAME_PAKS`, in their own cache (`icaro-base-v1`)
and answers ranges from that copy offline. On activate it drops a pak in that
cache that the deploy no longer ships. The
LibreQuake zips' download needs a host that honours `Range` (see above).

With the default `html_handling`, `/index.html` redirects to `/`, and
`/privacy/index.html`, which the launcher links, to `/privacy/`. `sw.js`
precaches both spellings, and stores a redirected response as a plain one, so
that either opens offline.

## Not set up

- No CI deploy. A GitHub Actions job would need a `CLOUDFLARE_API_TOKEN` secret
  with Workers Scripts edit (and Zone, Workers Routes and DNS edit for the first
  deploy's Custom Domain) and a `CLOUDFLARE_ACCOUNT_ID` secret. Never commit
  either.
- The optional WAF rate-limiting rule on `/mp/lobby` (`../../lobby/worker/README.md`,
  "Abuse limits"); the lobby's own limits are in its code and config.

## Dashboard settings

Settings outside the repository that matter for this hostname:

- SSL/TLS, Edge Certificates: Always Use HTTPS on, minimum TLS version 1.2.
  (HSTS comes from `_headers`; leave the dashboard's HSTS off or set it the
  same.)
- Turnstile: the widget's hostnames must cover `quake.anglezarke.games`. An
  entry covers its subdomains, so `anglezarke.games` does. The lobby's
  `TURNSTILE_HOSTNAMES` stays the exact page hostname, which it compares with
  the one Siteverify reports.
- Billing: if the account has a payment method, a billing notification warns
  before TURN relay traffic passes the free allowance (not checked which
  notification types the account offers).
- API tokens: a deploy token scoped to this account's Workers (and the zone's
  Workers Routes for the first deploy), nothing wider.
