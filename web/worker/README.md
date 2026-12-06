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

- `../build/build.js`: fills `../dist/` from an allowlist and bundles the engine
  (`deno task client-build`, or `deno task client-build-game <game>` for a
  fork's game directory). It runs the steps; the rules are in three modules
  that `web/tests/client_build_test.js` drives:
  - `policy.js`: what may be deployed (the allowlist, the deny check, the
    `dist/` check);
  - `game_ship.js`: whether a fork's game directory may ship, and its paks;
  - `bundle.js`: Vite's inputs and output, source maps, `sw.js`, the page's
    game and `_headers`.
- `wrangler.jsonc`: the Worker, its assets folder (`../dist/`) and the Custom
  Domain.
- `src/worker.js` and `src/nonce.js`: the script that adds a nonce to the page's
  policy. It lives outside `dist/`, so it is never served.
- `../dist/`: build output, gitignored. Never edit it by hand. The desktop app
  runs it too.

Below, `dist/` is `web/dist/`, and `build.js`, `policy.js`, `game_ship.js` and
`bundle.js` are in `web/build/`.

## What gets deployed

`build.js` copies only files git tracks, from `web/` (`index.html`, `sw.js`,
`manifest.webmanifest` and `static/`, each to the same path in `dist/`),
`src/` and `LICENSE`. It fails if any of them
is a pak (no game data is copied), sits in a registered-data or music folder
(`hipnotic`, `rogue`, `rerelease`, `id1`, `mg1`, `mg3`, `dopa`, `ctf`,
`librequake`, `music`), or is a key, certificate, env file or dotfile. It then
checks what landed in `dist/` against the same rules. It refuses to run while a
client file, `base/` or `tools/formats/` has uncommitted changes, so a deploy is
what `HEAD` holds; `--allow-dirty` overrides that for a test deploy.
`web/tests/client_build_test.js` covers the rules and checks that every file `sw.js`
precaches and `index.html` links is on the allowlist. `web/static/llms.txt` (the
play surface, for agents on the page) is copied as it is, and the build fails
without it.

Two paks are always deployed, both Icaro's own: its base, at
`static/icaro/id1/pak0.pak`, and its engine pak, at `static/icaro/engine.pak`.
The build makes them from the tracked files in `base/` with
`deno task
base-build`'s code (no compiler: `progs.dat` is committed), and the
check on `dist/` allows those exact paths and no other pak, except a game
directory's below.

### A fork's game directory

A fork that makes its own game as a game directory over Icaro's base
([GAMEDEV.md](../../GAMEDEV.md)) ships it with:

```bash
deno task client-build-game <game>
```

It builds what `client-build` does, plus:

- **The game's paks**, from the data folder (`$ICARO_DATA`, else `~/.quake`),
  never from git: `<data>/icaro/<game>/pak0.pak`, `pak1.pak`, ... go to
  `dist/static/icaro/<game>/` under the same names, lower-cased. Nothing else in
  the folder ships (the build lists what it left out), so keep `progs.dat`,
  maps and the rest inside the paks. Each pak must be under 25 MiB.
- **The default game**: `dist/index.html` gets
  `<meta name="icaro-game" content="<game>">`, and a visit whose URL names
  neither `?base=` nor `?game=` (a bare visit, a `?map=` or `?room=` link)
  becomes `?base=icaro&game=<game>` before the page reads it
  (`URLCfg_DefaultGameSearch`). `?base=` or `?game=` still pick other content. The launcher
  (`?launcher=1`) then offers only the game's card; other content needs a
  link with its `?base=`.
- **Offline play**: `sw.js`'s `GAME_PAKS` lists the game's paks, which the
  worker keeps with Icaro's own (see "Headers and caching"), and `_headers`
  gives them the paks' `Content-Type`.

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
be anywhere, and is never skipped as cached. After it, a plain
`deno task client-build` runs again rather than reuse that `dist/` (it hashes
`dist/index.html` with its inputs).

`src/app/main.ts` and `src/` aren't copied. The build bundles them (see "The bundle"
below), and the bundle may be made only from files the allowlist selected.

Registered data never reaches the Worker: `.gitignore` keeps it out of git, the
build copies only tracked files, and the deny check runs twice. Never point
`assets.directory` anywhere but `dist/`, and never run wrangler from the
repository root.

## The bundle

Vite 8 (Rolldown, `vite.config.ts`) bundles `src/app/main.ts`, what it imports from
`src/` (Workers and AudioWorklets included) and the libraries in
`web/static/vendor/` and `node_modules/three` into content-hashed files in
`dist/assets/`. Run `npm ci` once first; `package-lock.json` pins Vite and
three. `deno task serve` runs Vite's dev server on the unbundled modules.

- **No import map.** The source `web/index.html` keeps its import map as the list of
  vendored libraries and their integrity hashes; the Vite plugin strips it, and
  the build fails if the built page still has one.
- **Workers.** The build fails unless Vite emitted `host_tick_worker`,
  `bgm_tracker_worklet` and `snd_waterfx_worklet` assets
  (`CLIENT_WORKER_ASSETS`), and if the page links an asset that isn't in
  `dist/`.
- **Engine chunk.** `src/app/main.ts` loads the engine (`src/app/engine_start.ts`, with
  three.js) by dynamic `import()` after the intro page. Vite adds no preload for
  that, so the `icaro-engine-preload` plugin in `vite.config.ts` adds
  `modulepreload` links for it to `dist/index.html`: the browser fetches it with
  the entry chunk, and the service worker's precache (next item) holds it.
- **Service worker.** `dist/sw.js` precaches the hashed entry, preload and
  Worker assets in place of `src/app/main.ts`, and its `CACHE_NAME` gets a 12-character
  build id, so each deploy's caches replace the last one's on activate.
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
cd web/worker && npx wrangler deploy
```

Each deploy uploads only files that changed. Players get the new version on
their next load: `sw.js` fetches the page and code network-first, and keeps its
precache under a `CACHE_NAME` that names the build, so the new worker drops the
old build's cache when it activates. The only paks deployed are Icaro's own two,
its base and its engine pak, and a fork's game directory's when it builds with
`client-build-game` (see "What gets deployed"): LibreQuake and a player's own
data live in the player's browser storage.

LibreQuake's release zips are too big for static assets (25 MiB a file) and
aren't deployed here: `../../cloudflare/librequake/` serves `/static/librequake/v0.09-beta/`
from R2 on a route in front of this Worker (see `docs/librequake-content.md`,
Hosting). Until it is deployed the intro page's download button reports the
download isn't available, and only a player's own Quake files (Options, Game
data) can be played.

### First deploy

The Custom Domain makes the Worker the hostname's origin and creates its DNS
record. Workers on routes run in front of it (Cloudflare's Custom Domains page,
"Interaction with Routes"), which is how the lobby's `/mp/lobby*` route gets its
path. Cloudflare can't create it while the hostname has another record, such as
the CNAME a Cloudflare Tunnel adds. To move `quake.anglezarke.games` off a
tunnel:

1. Deploy the lobby with its route first (`../../lobby/worker/README.md`) and store its
   secrets (Turnstile, TURN). The route takes `/mp/lobby` from the tunnel at
   once.
2. In the dashboard (DNS, Records for `anglezarke.games`), delete the
   `quake.anglezarke.games` CNAME that points at the tunnel.
3. Run the two commands above. Wrangler creates the Custom Domain and its
   record. The site is unreachable between steps 2 and 3.
4. Check `https://quake.anglezarke.games/` loads, and that
   `curl -i https://quake.anglezarke.games/mp/lobby` answers 426 "WebSocket
   only" (the lobby Worker) rather than 404 (this Worker: the route isn't
   running). Then check that hosting a room works (the Turnstile widget's
   hostnames must include `quake.anglezarke.games`).
5. Remove the tunnel's ingress rules for the hostname, or the tunnel itself.

Rooms on the Deno lobby (`deno task lobby`) are no longer reachable from that
page once its `/mp/lobby` is the Worker's: it lists only rooms hosted in
browsers.

## Headers and caching

`build.js` writes `dist/_headers` (`bundle.js`), which Workers static assets apply to every
response (`Client_Headers`):

- `Content-Security-Policy`: scripts from this origin and Turnstile only, plus a
  SHA-256 hash of each inline script in `index.html` (the import map and the
  service worker's registration). The build computes those hashes, so editing
  either script needs no other change. No framing (`frame-ancestors 'none'`), no
  plugins, no `<base>`. `connect-src` allows any `https:` or `wss:` host, since
  `?server=` may name any lobby. Inline styles are allowed (the `<style>` block,
  touch controls, the intro page). LibreQuake's download needed no change:
  `connect-src` covers it and zip.js comes through the import map
  (`docs/librequake-content.md`).
- A nonce, on the page alone. Cloudflare's JavaScript Detections (on with Bot
  Fight Mode) injects an inline script into HTML that changes with every
  request, so no hash can cover it. When the policy's `script-src` holds a
  nonce, Cloudflare reads it and puts it on the scripts it injects. The Worker's
  script runs only for `/` (`run_worker_first`), takes the asset response with
  its `_headers`, and adds a fresh `'nonce-…'` to `script-src` (`src/nonce.js`).
  The hashes stay for the page's own scripts. Without the nonce, the console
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
(`docs/librequake-content.md`). `connect-src` refuses `ws://` lobbies, so this
page (deployed or under `wrangler dev`) can't reach a local lobby such as
`ws://127.0.0.1:4433`, even with `?server=`. Use `deno task serve` for local
multiplayer work.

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

With the default `html_handling`, `/index.html` redirects to `/`. `sw.js`
precaches both, so the cached `index.html` is a redirected response; only a
navigation to `/index.html` while offline would use it.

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
  Workers Routes for the first deploy), nothing wider. Once the tunnel is gone,
  delete it in the dashboard and its credentials file
  (`~/.cloudflared/<id>.json`): anyone holding that file can run the tunnel.
