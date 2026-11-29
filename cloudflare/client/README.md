# Client Worker: the game page as static files

A Cloudflare Worker with static assets that serves the browser client at
`https://quake.anglezarke.games`. The lobby for rooms hosted in browsers is a
separate Worker (`../lobby/`), routed at `/mp/lobby` on the same hostname, so
the page's default lobby (`wss://<host>/mp/lobby`) needs no `?server=`. Nothing
here depends on a home machine.

Static asset requests are free and don't count towards the Workers request
allowance. A small script runs for the page itself (`/`) and nothing else (see
"Headers and caching"), so each page load is one Workers request: the Free
plan's 100,000 a day is far more than the game needs. Limits that matter: 25 MiB
per file and 20,000 files per version.

## Files

- `build.js`: fills `dist/` from an allowlist and bundles the engine
  (`deno task client-build`).
- `wrangler.jsonc`: the Worker, its assets folder (`dist/`) and the Custom
  Domain.
- `src/worker.js` and `src/nonce.js`: the script that adds a nonce to the page's
  policy. It lives outside `dist/`, so it is never served.
- `dist/`: build output, gitignored. Never edit it by hand.

## What gets deployed

`build.js` copies only files git tracks, from `index.html`, `main.js`, `sw.js`,
`manifest.webmanifest`, `LICENSE`, `src/` and `static/`. It fails if any of them
is a pak (no game data is deployed), sits in a registered-data or music folder
(`hipnotic`, `rogue`, `rerelease`, `id1`, `mg1`, `mg3`, `dopa`, `ctf`,
`librequake`, `music`), or is a key, certificate, env file or dotfile. It then
checks what landed in `dist/` against the same rules. It refuses to run while a
client file has uncommitted changes, so a deploy is what `HEAD` holds;
`--allow-dirty` overrides that for a test deploy. `tests/client_build_test.js`
covers the rules and checks that every file `sw.js` precaches and `index.html`
links is on the allowlist.

`main.js` and `src/` aren't copied. The build bundles them (see "The bundle"
below), and the bundle may be made only from files the allowlist selected.

Registered data never reaches the Worker: `.gitignore` keeps it out of git, the
build copies only tracked files, and the deny check runs twice. Never point
`assets.directory` anywhere but `dist/`, and never run wrangler from the
repository root.

## The bundle

`deno bundle --minify` (experimental in Deno 2.9.8) turns `main.js` and what it
imports from `src/` into one `dist/main.js`. The first run on a machine may need
the network, for Deno to fetch the esbuild it uses. `deno task serve` is
unchanged: it serves the modules as they are in the repository.

- **Libraries stay outside.** Every specifier in `index.html`'s import map is
  `--external`, so the page loads the files in `static/vendor/` as before. With
  Deno 2.9.8, putting `three` inside saved nothing on a first load (396 KB
  brotli in one file against 400 KB in three, compressed locally). Outside, a
  deploy that changes the engine leaves `three`'s 153 KB in players' caches, and
  the import map's integrity hashes still cover it.
- **No config file.** The build passes `--no-config`, because `deno.json` maps
  `three` to the server's shim. A bare import that `index.html` doesn't map
  fails the build, and so does a bundler warning.
- **Workers.** The bundler doesn't emit `src/host_tick_worker.js`. The build
  copies it to `dist/`'s root, where the bundle looks for it. It fails if the
  bundle loads a file that isn't there, or uses `import.meta` any other way, so
  a new Worker must be added to `CLIENT_WORKERS`.
- **Integrity.** The built `index.html` has the bundle's SHA-384 on the script
  tag that loads it, so the page runs no other bytes.
- **Versioned URL.** That tag, and the precache list in `dist/sw.js`, name
  `main.js?v=<part of the hash>`. `sw.js` caches by URL, so a page never gets
  the bundle cached for another build, which the integrity would block. It can't
  check that itself: in Chromium, the request a worker sees for the script has
  no integrity.
- **Source map.** `dist/main.js.map` holds the sources, named by repository
  path. Only developer tools ask for it, so it adds nothing to a player's
  download. `dist/src/` isn't shipped.

## Deploy

```bash
deno task client-build
```

```bash
cd cloudflare/client && npx wrangler deploy
```

Each deploy uploads only files that changed. Players get the new version on
their next load: `sw.js` fetches the page and code network-first, and keeps its
precache until its `CACHE_NAME` changes. No pak is deployed: LibreQuake and a
player's own data live in the player's browser storage. Until `CACHE_NAME`
changes, `sw.js`'s cache also keeps files that are no longer used: each earlier
build's bundle, and the `src/` files of the unbundled client.

LibreQuake's release zips are too big for static assets (25 MiB a file) and
aren't deployed here: `../librequake/` serves `static/librequake/v0.09-beta/`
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

1. Deploy the lobby with its route first (`../lobby/README.md`) and store its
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

`build.js` writes `dist/_headers`, which Workers static assets apply to every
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

Static assets ignore `Range` and answer with the whole file. No pak is deployed
here, so that matters only for whatever serves LibreQuake's zips (see above):
its download needs Range.

With the default `html_handling`, `/index.html` redirects to `/`. `sw.js`
precaches both, so the cached `index.html` is a redirected response; only a
navigation to `/index.html` while offline would use it.

## Not set up

- No CI deploy. A GitHub Actions job would need a `CLOUDFLARE_API_TOKEN` secret
  with Workers Scripts edit (and Zone, Workers Routes and DNS edit for the first
  deploy's Custom Domain) and a `CLOUDFLARE_ACCOUNT_ID` secret. Never commit
  either.
- The optional WAF rate-limiting rule on `/mp/lobby` (`../lobby/README.md`,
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
