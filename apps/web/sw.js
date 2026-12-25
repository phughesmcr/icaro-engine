// @ts-check
// Icaro Engine service worker: offline play and instant repeat launches.
// Web-only addition with no Quake equivalent. apps/web/src/main.ts registers it.
// JavaScript, not TypeScript: the build copies this file and edits exact lines of it (tools/client-build/).
//
// What it caches, and how:
// - Music in static/music/ (a player's own static/music/trackNN.<ext>, in any
//   format the game plays, MUSIC_EXTENSIONS): cache first, in a cache of its
//   own. Tracker modules and umx are fetched whole by the engine and handled
//   the same way. Media elements read with Range and
//   cache.put rejects a 206, so a track that isn't cached streams from the
//   server unchanged while the worker fetches it whole, without Range, and
//   stores that. Its first play online therefore downloads it twice. Cached,
//   it is answered here: 200, or a 206 cut from the whole copy. A track
//   is cached once played, so one never played has no offline music.
//   Exception: a page that was open before the worker controlled it (a first
//   visit), or while a worker without a music cache did, is network first
//   until it is reloaded, because its music may already be loading with the
//   server's own responses (see SW_Music).
//   A track is not stored if it is larger than MUSIC_MAX_BYTES (a long WAV or
//   FLAC rip can be) or would leave less than MUSIC_RESERVE_BYTES of the
//   storage quota free; it still streams.
//   A rip replaced under the same name stays cached until the site's data is
//   cleared or MUSIC_CACHE_NAME is bumped.
// - Icaro's own two paks: the base, static/icaro/icaro/pak0.pak
//   (docs/wiki/base-content.md), and the engine pak, static/icaro/engine.pak,
//   and the paks of a game directory a
//   fork's build ships (GAME_PAKS, which tools/client-build/build.ts fills in
//   for client-build-game; empty otherwise): network first, as code is, in
//   a cache of their own that a deploy doesn't purge, so ?base=icaro still
//   starts offline after an update and every game keeps the
//   engine's files. Each is stored when the page loads it (the launcher
//   fetches them after its first paint), not on install. The worker
//   always asks the network for the whole file, also for a Range request: a
//   browser sends Accept-Encoding: identity with Range, so a ranged request
//   would bring the pak uncompressed, and the client Worker answers it with the
//   whole file anyway. Online, that 200 answers the Range request, as HTTP
//   allows. The engine asks for these two without Range. Offline, or after the
//   timeout below, the stored copy answers, a Range request with a 206 cut from
//   it.
// - Content-hashed Vite build assets in assets/ (matching
//   -<hash>.(js|css|wasm)): cache first (immutable). Each deploy writes a new
//   build id into CACHE_NAME, while repeat visits load instantly with zero
//   network round-trips. An older deploy's cache is kept while a page that was
//   open when this worker took over still is, since that page may yet ask for a
//   chunk of its own build that the server no longer has. The first page load
//   after they have all closed drops it (SW_DropOldCaches).
// - Everything else on this origin (index.html, src/, icons, loose
//   maps): network first, so a deploy reaches players on their next online
//   launch and every module of one load comes from the same version. A
//   successful response is copied into the cache; offline, the cached copy is
//   served. These fetches (and the install and cache-urls copies) use
//   cache: "no-cache", so the browser's HTTP cache is revalidated, not
//   trusted: a server that sends no Cache-Control (deno task serve, before it
//   sent one) lets Chromium keep a module heuristically fresh, and every local
//   checkout shares the 127.0.0.1:8137 origin, so an older checkout's module
//   could load against a newer one's. A request's own "reload" or "no-store"
//   is kept.
// - Music inside a pak needs no entry of its own: it is cached or stored when,
//   and only when, its whole pak is.
// - Not cached: other paks (the site serves none of id's; a player's own are kept
//   in browser storage by src/platform/browser/userdata.ts, and lazy paks are
// read with Range
//   requests), anything under static/librequake/ (the
//   LibreQuake download, 56 to 116 MB, which src/platform/browser/librequake.ts
// keeps in the
//   browser's storage itself), music in any other music/ directory (the
//   mission packs' and the rerelease's: their paks aren't cached, so an
//   offline launch can't use it) and any other request carrying a Range
//   header. Offline, these get a 404, which the pak loader treats as "no such
//   pak", so an offline launch still starts.
//
// On install it fetches the shell, but no pak: which paks a visit downloads
// is the page's to decide (apps/web/src/intro.ts: Icaro's own two
// after the launcher is drawn, unless the browser asks to save data; every
// other one only after a person acts). The first page load runs before
// this worker controls it, so once the page has loaded it posts the URLs it
// fetched (apps/web/src/main.ts, src/*, three's files) and the worker caches those
// too, music last. No file list is kept here, so new modules need no change to
// this file.
//
// Bump CACHE_NAME to drop everything cached by an older worker, once no page
// open since then is left. Music, the two paks and a game's GAME_PAKS survive
// that bump.

/** @typedef {{ waitUntil(work: Promise<unknown>): void }} ExtendableEvent */
/**
 * @typedef {ExtendableEvent & {
 *   readonly request: Request;
 *   readonly clientId: string;
 *   respondWith(response: Promise<Response>): void;
 * }} FetchEvent
 */
/** @typedef {ExtendableEvent & { readonly data: unknown }} WorkerMessageEvent */
/**
 * @typedef {{
 *   install: ExtendableEvent;
 *   activate: ExtendableEvent;
 *   fetch: FetchEvent;
 *   message: WorkerMessageEvent;
 * }} WorkerEvents
 */
/**
 * What this worker uses of a ServiceWorkerGlobalScope, which isn't
 * in the types that `deno task check` uses for the page and the tools.
 * @typedef {{
 *   readonly registration: {
 *     readonly scope: string;
 *     unregister(): Promise<boolean>;
 *   };
 *   readonly clients: {
 *     claim(): Promise<void>;
 *     matchAll(
 *       options?: { includeUncontrolled?: boolean },
 *     ): Promise<readonly { readonly id: string }[]>;
 *   };
 *   readonly navigator: {
 *     readonly storage?: {
 *       estimate?(): Promise<{ quota?: number; usage?: number }>;
 *     };
 *   };
 *   skipWaiting(): Promise<void>;
 *   addEventListener<T extends keyof WorkerEvents>(
 *     type: T,
 *     listener: (event: WorkerEvents[T]) => void,
 *   ): void;
 * }} ServiceWorkerScope
 */
/**
 * What the tests read.
 * @typedef {{
 *   SW_Route: typeof SW_Route;
 *   SW_CACHE_NAME: string;
 *   SW_MUSIC_CACHE_NAME: string;
 *   SW_MUSIC_EXTENSIONS: readonly string[];
 *   SW_BASE_CACHE_NAME: string;
 *   SW_BASE_PAK: string;
 *   SW_ENGINE_PAK: string;
 *   SW_GAME_PAKS: readonly string[];
 *   SW_SetNetworkTimeout: (ms: number) => void;
 * }} TestExports
 */
/**
 * How a GET is answered: a key of `handlers`.
 * @typedef {"icaropak" | "immutable" | "music" | "network" | "passthrough"} Route
 */

const worker =
  /** @type {ServiceWorkerScope & TestExports & Window & typeof globalThis} */ (self);

const CACHE_NAME = "icaro-v2";
const CACHE_PREFIX = "icaro-";
const MUSIC_CACHE_NAME = "icaro-music-v1";
// A whole CD track as 320 kbit/s MP3 is well under this; as WAV, one over
// about six minutes isn't
const MUSIC_MAX_BYTES = 64 * 1024 * 1024;
// Quota left for the game: a full origin couldn't cache a new deploy
const MUSIC_RESERVE_BYTES = 50 * 1024 * 1024;
const BASE_CACHE_NAME = "icaro-base-v1";
// Icaro's base pak under the scope (content/base/gen/build.js BASE_PAK_PATH)
const BASE_PAK = "static/icaro/icaro/pak0.pak";
// and its engine pak (content/base/gen/engine_pak.js ENGINE_PAK_PATH), kept with it
const ENGINE_PAK = "static/icaro/engine.pak";
// A game directory's paks under the scope, as a build for one names them
// (tools/client-build/join.ts Client_GameServiceWorker), kept with Icaro's. A pak
// the build didn't name (the engine's probe for the next one) isn't kept.
/** @type {string[]} */
const GAME_PAKS = [];

// A built client (tools/client-build/build.ts) replaces "apps/web/src/main.ts" here with
// Vite's content-hashed entry and preloaded assets from dist/index.html, and
// appends a build id to CACHE_NAME so older deploy caches purge on activate.
const SHELL = [
  "./",
  "index.html",
  "privacy/",
  // the launcher's link: a host with no directory index answers only this
  "privacy/index.html",
  // every bundled library's licence (tools/client-build/licences.ts)
  "static/licences.txt",
  "src/main.ts",
  "manifest.webmanifest",
  "static/icon.svg",
  "static/icon.png",
  "static/icon-192.png",
  "static/icon-maskable-512.png",
  "static/apple-touch-icon.png",
  // the launcher's backdrops and font (content/base/gen/launcher_art.js)
  "static/backdrop-wide.png",
  "static/backdrop-tall.png",
  "static/icaro.woff",
];

// The formats the game plays: the extensions of music_formats.ts MUSIC_HANDLERS,
// copied because this classic worker imports nothing (apps/web/tests/sw_test.js checks
// that the two agree)
const MUSIC_EXTENSIONS = [
  "ogg",
  "opus",
  "mp3",
  "flac",
  "wav",
  "it",
  "s3m",
  "xm",
  "mod",
  "umx",
];
// CD tracks as cd_audio.ts names them (cdAudioTrackURLs)
const TRACK_FILE = new RegExp(
  "/music/track\\d{2,}\\.(" + MUSIC_EXTENSIONS.join("|") + ")$",
  "i",
);
const OFFLINE_MUSIC_DIR = "static/music/";
// The LibreQuake download and a developer's unpacked copy
// (src/platform/librequake_release.ts)
const LIBREQUAKE_DIR = "static/librequake/";
const MEDIA_EXT = new RegExp(
  "\\.(" + MUSIC_EXTENSIONS.join("|") + "|m4a)$",
  "i",
);
// Vite content-hashed immutable bundles under <scope>assets/
const IMMUTABLE_ASSET = /^assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(js|css|wasm)$/;

function scopeURL() {
  return new URL(
    worker.registration !== undefined ?
      worker.registration.scope :
      worker.location.href,
  );
}

/** @param {URL} url */
function sameOrigin(url) {
  return url.origin === worker.location.origin;
}

// Whether a URL's path is one of Icaro's own two paks or a built game's
/** @param {URL} url */
function isIcaroPak(url) {
  const scope = scopeURL();
  return url.pathname === new URL(BASE_PAK, scope).pathname ||
    url.pathname === new URL(ENGINE_PAK, scope).pathname ||
    GAME_PAKS.some((path) => url.pathname === new URL(path, scope).pathname);
}

// The one cache key of an Icaro pak, whatever query it was asked with
/** @param {string} url */
function icaroPakKey(url) {
  return new URL(new URL(url).pathname, scopeURL()).href;
}

// How to answer a GET: 'icaropak', 'immutable', 'music', 'network',
// 'passthrough' or null (let the browser handle it). Exported for tests through worker.
/**
 * @param {Request} request
 * @returns {Route | null}
 */
function SW_Route(request) {
  if (request.method !== "GET") return null;

  const url = new URL(request.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  if (!sameOrigin(url)) return null;

  const scope = scopeURL();
  if (isIcaroPak(url)) return "icaropak";
  if (/\.pak$/i.test(url.pathname)) return "passthrough";
  if (url.pathname.startsWith(new URL(LIBREQUAKE_DIR, scope).pathname)) {
    return "passthrough";
  }
  if (TRACK_FILE.test(url.pathname)) {
    const dir = new URL(OFFLINE_MUSIC_DIR, scope).pathname;
    const cached = url.pathname.startsWith(dir) &&
      url.pathname.lastIndexOf("/") === dir.length - 1;
    return cached ? "music" : "passthrough";
  }

  if (request.headers.has("range")) return "passthrough";
  if (!url.pathname.startsWith(scope.pathname)) return null;
  if (IMMUTABLE_ASSET.test(url.pathname.slice(scope.pathname.length))) {
    return "immutable";
  }
  return "network";
}

// The answer for something we can't fetch and don't have. The engine's
// loaders take a 404 as "not there" and carry on.
function offlineResponse() {
  return new Response("", { status: 404, statusText: "Not available offline" });
}

// Cache key for a request: navigations drop the query (?room=, ?map= and
// the rest all load the same index.html)
/** @param {Request} request */
function cacheKey(request) {
  if (request.mode !== "navigate") return request.url;
  const url = new URL(request.url);
  url.search = "";
  url.hash = "";
  return url.href;
}

/**
 * @param {Cache} cache
 * @param {string} key
 * @param {Response} response
 */
async function putIfOk(cache, key, response) {
  // never cache opaque or partial responses
  if (
    response.status !== 200 ||
    (response.type !== "basic" && response.type !== "cors" &&
      response.type !== "default")
  ) {
    return;
  }
  try {
    // a browser refuses a redirected response for a navigation, and the site's
    // Worker redirects each index.html to its folder: store a copy without that
    await cache.put(
      key,
      response.redirected ? new Response(response.body, response) : response,
    );
  } catch {
    // over quota: the page still gets the response
  }
}

/** @type {RequestInit} */
const REVALIDATE = { cache: "no-cache" };

// fetch() options for this origin's own code: revalidate with the server (see
// the header), unless the request already skips the HTTP cache
/** @param {Request} request */
function revalidating(request) {
  return request.cache === "reload" || request.cache === "no-store" ?
    undefined :
    REVALIDATE;
}

// A server error (5xx) counts as a failed network where a copy is stored.
// Slow (not failed) network: after this long, a cached copy is served and
// the fetch finishes in the background to refresh the cache. On a link that
// hangs rather than fails, waiting for the browser's own timeout would hold
// up every module. A load that crosses a deploy at that moment can mix
// versions; the next launch is consistent again.
let networkTimeoutMs = 5000;

/** @param {Request} request */
async function SW_Network(request) {
  const cache = await caches.open(CACHE_NAME);
  const key = cacheKey(request);

  const network = fetch(request, revalidating(request)).then(
    async (response) => {
      await putIfOk(cache, key, response.clone());
      return response;
    },
  );

  let timer;
  /** @type {Promise<null>} */
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), networkTimeoutMs);
  });

  try {
    const first = await Promise.race([network, timeout]);
    if (first !== null && first.status < 500) return first;

    const cached = await cache.match(key);
    if (cached !== undefined) {
      network.catch(() => {});
      return cached;
    }

    return await network;
  } catch {
    const cached = await cache.match(key);
    if (cached !== undefined) return cached;
    if (request.mode === "navigate") {
      const shell = await cache.match(new URL("./", scopeURL()).href);
      if (shell !== undefined) return shell;
    }

    return offlineResponse();
  } finally {
    clearTimeout(timer);
  }
}

// An Icaro pak (see the header): network first, always whole. The page gets
// the response while a copy of it is stored.
/**
 * @param {Request} request
 * @param {FetchEvent} event
 */
async function SW_IcaroPak(request, event) {
  const key = icaroPakKey(request.url);
  const stored = async () => {
    try {
      const cache = await caches.open(BASE_CACHE_NAME);
      const cached = await cache.match(key);
      if (cached === undefined) return null;
      return await SW_RangeResponse(cached, request.headers.get("range"));
    } catch {
      return null; // unreadable cache
    }
  };

  // the URL, not the request, so no Range header goes with it
  const init = revalidating(request) ?? { cache: request.cache };
  const network = fetch(request.url, init).then((response) => {
    if (response.status === 200) {
      const copy = response.clone();
      event.waitUntil(
        caches.open(BASE_CACHE_NAME)
          .then((cache) => putIfOk(cache, key, copy))
          .catch(() => {}),
      );
    }
    return response;
  });

  let timer;
  /** @type {Promise<null>} */
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), networkTimeoutMs);
  });

  try {
    const first = await Promise.race([network, timeout]);
    if (first !== null && first.status < 500) return first;

    const cached = await stored();
    if (cached !== null) {
      network.catch(() => {});
      return cached;
    }

    return await network;
  } catch {
    return await stored() ?? offlineResponse();
  } finally {
    clearTimeout(timer);
  }
}

/** @param {Request} request */
async function SW_Passthrough(request) {
  try {
    return await fetch(request);
  } catch {
    return offlineResponse();
  }
}

// The answer to a request from a whole cached track: the cached 200, or for
// a single byte range a 206 (416 if it starts past the end). A Range header
// we don't understand, several ranges included, is ignored, as HTTP allows.
/**
 * @param {Response} cached
 * @param {string | null} range
 */
async function SW_RangeResponse(cached, range) {
  const match = range === null ? null : /^bytes=(\d*)-(\d*)$/.exec(range);
  if (match === null || (match[1] === "" && match[2] === "")) return cached;

  const blob = await cached.blob();
  const size = blob.size;
  let start;
  let end = size - 1;
  if (match[1] === "") {
    // bytes=-n: the last n bytes
    start = Math.max(size - Number(match[2]), 0);
  } else {
    start = Number(match[1]);
    if (match[2] !== "") {
      // last byte before first: invalid, so ignored
      if (Number(match[2]) < start) {
        return new Response(blob, { headers: cached.headers });
      }

      end = Math.min(Number(match[2]), end);
    }
  }

  if (start >= size) {
    return new Response(null, {
      status: 416,
      statusText: "Range Not Satisfiable",
      headers: { "Content-Range": `bytes */${size}` },
    });
  }

  const headers = new Headers(cached.headers);
  headers.delete("content-encoding"); // the cached body is already decoded
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(end - start + 1));
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    statusText: "Partial Content",
    headers,
  });
}

// Whether a track of this many bytes may be stored
/** @param {number} size */
async function SW_MusicFits(size) {
  if (size > MUSIC_MAX_BYTES) return false;

  const storage = worker.navigator?.storage;
  if (storage?.estimate === undefined) return true; // cache.put enforces quota
  const { quota, usage } = await storage.estimate();
  if (quota === undefined || usage === undefined) return true;
  return quota - usage - size >= MUSIC_RESERVE_BYTES;
}

/** @param {string} url */
async function SW_FetchTrack(url) {
  const cache = await caches.open(MUSIC_CACHE_NAME);
  if (await cache.match(url) !== undefined) return;

  // no-store: the Cache API copy is the one kept, and this fetch doesn't
  // wait on the HTTP cache entry the media element is writing
  const response = await fetch(url, { cache: "no-store" });
  // a server that answers a missing file with an HTML page and a 200
  const type = response.headers.get("content-type") ?? "";
  if (response.status !== 200 || type.startsWith("text/html")) {
    await response.body?.cancel();
    return;
  }

  const length = response.headers.get("content-length");
  if (length !== null) {
    if (await SW_MusicFits(Number(length))) {
      await putIfOk(cache, url, response);
    } else {
      unfitTracks.add(url);
      await response.body?.cancel();
    }

    return;
  }

  // the size is known only once the body has arrived
  const blob = await response.blob();
  if (!await SW_MusicFits(blob.size)) {
    unfitTracks.add(url);
    return;
  }

  await putIfOk(cache, url, new Response(blob, { headers: response.headers }));
}

// url -> the fetch in progress: a media element sends several requests for
// one track
/** @type {Map<string, Promise<void>>} */
const trackFetches = new Map();
// Tracks that didn't fit, not fetched again until the worker restarts: without
// a Content-Length, finding that out downloads the whole file
/** @type {Set<string>} */
const unfitTracks = new Set();

// Store a whole track. Never rejects: a track that can't be stored (offline,
// over quota) is tried again the next time it is requested.
/**
 * @param {string} url
 * @returns {Promise<void>}
 */
function SW_CacheTrack(url) {
  if (unfitTracks.has(url)) return Promise.resolve();

  let pending = trackFetches.get(url);
  if (pending === undefined) {
    pending = SW_FetchTrack(url)
      .catch(() => {})
      .finally(() => trackFetches.delete(url));
    trackFetches.set(url, pending);
  }

  return pending;
}

// The pages whose music may be loading with the network's own responses, as a
// list of client ids. Kept in the music cache: the browser stops idle workers,
// and a CACHE_NAME bump must not forget it.
const CLAIMED_KEY = "sw-claimed-pages";
/** @type {Promise<Set<string>> | null} */
let claimedPages = null;

/** @returns {Promise<Set<string>>} */
async function SW_ReadClaimedPages() {
  const cache = await caches.open(MUSIC_CACHE_NAME);
  const saved = await cache.match(new URL(CLAIMED_KEY, scopeURL()).href);
  return new Set(saved === undefined ? [] : await saved.json());
}

function SW_ClaimedPages() {
  claimedPages ??= SW_ReadClaimedPages().catch(() => new Set());
  return claimedPages;
}

// Called on activate, before clients.claim(). Pages already listed stay listed
// while they are open; pages without a worker now are added.
async function SW_NoteClaimedPages() {
  const controlled = new Set(
    (await worker.clients.matchAll()).map((client) => client.id),
  );
  const open = await worker.clients.matchAll({ includeUncontrolled: true });
  const before = await SW_ReadClaimedPages();
  const pages = new Set(
    open.map((client) => client.id).filter((id) =>
      before.has(id) || !controlled.has(id)
    ),
  );
  claimedPages = Promise.resolve(pages);

  const cache = await caches.open(MUSIC_CACHE_NAME);
  await cache.put(
    new URL(CLAIMED_KEY, scopeURL()).href,
    new Response(JSON.stringify([...pages])),
  );
}

/** @param {Request} request */
async function SW_CachedTrack(request) {
  try {
    const cache = await caches.open(MUSIC_CACHE_NAME);
    const cached = await cache.match(request.url);
    if (cached !== undefined) {
      return await SW_RangeResponse(cached, request.headers.get("range"));
    }
  } catch {
    // unreadable cache: stream it
  }

  return null;
}

// Chromium fails a media element (PIPELINE_ERROR_READ) that got some of a
// track from the network's own response and a later range from one built
// here, which has no URL. So each page gets one kind:
// - normally cache first, and a streamed response is passed on as a new
//   Response, because the track may be cached while it plays;
// - a claimed page, whose media element may have started before this worker
//   did, gets the network's response itself, and the cache only if the
//   network fails.
/**
 * @param {Request} request
 * @param {FetchEvent} event
 */
async function SW_Music(request, event) {
  const claimed = (await SW_ClaimedPages()).has(event.clientId);
  if (!claimed) {
    const cached = await SW_CachedTrack(request);
    if (cached !== null) return cached;
  }

  let response;
  try {
    response = await fetch(request);
  } catch {
    const cached = claimed ? await SW_CachedTrack(request) : null;
    return cached ?? offlineResponse();
  }

  if (response.status !== 200 && response.status !== 206) return response;

  event.waitUntil(SW_CacheTrack(request.url));
  if (claimed) return response;

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

// The caches of earlier deploys that are still kept
async function SW_OldCaches() {
  return (await caches.keys()).filter((name) =>
    name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME &&
    name !== MUSIC_CACHE_NAME && name !== BASE_CACHE_NAME
  );
}

// The pages that may run an earlier deploy's build: those open when this
// worker took over, as a list of client ids in its own cache (the browser stops
// idle workers). There is a list only while there are old caches.
const OLD_PAGES_KEY = "sw-old-pages";

// Called on activate: notes the open pages, and drops the old caches if there
// are none
async function SW_NoteOldPages() {
  const old = await SW_OldCaches();
  if (old.length === 0) return;

  try {
    const open = await worker.clients.matchAll({ includeUncontrolled: true });
    const cache = await caches.open(CACHE_NAME);
    await cache.put(
      new URL(OLD_PAGES_KEY, scopeURL()).href,
      new Response(JSON.stringify(open.map((client) => client.id))),
    );
  } catch {
    // no room for the list: the old caches are what fills it
    for (const name of old) await caches.delete(name);
    return;
  }
  await SW_DropOldCaches();
}

// Drops the old caches once every noted page has closed. Also called when a
// page has loaded.
async function SW_DropOldCaches() {
  const cache = await caches.open(CACHE_NAME);
  const key = new URL(OLD_PAGES_KEY, scopeURL()).href;
  const saved = await cache.match(key);
  if (saved === undefined) return;

  /** @type {string[]} */
  const noted = await saved.json();
  const open = await worker.clients.matchAll({ includeUncontrolled: true });
  if (open.some((client) => noted.includes(client.id))) return;

  for (const name of await SW_OldCaches()) await caches.delete(name);
  await cache.delete(key);
}

// A build asset from an earlier deploy's cache: the hash in its name makes it
// the right one, whichever deploy stored it
/** @param {string} url */
async function SW_OldAsset(url) {
  for (const name of await SW_OldCaches()) {
    const cached = await (await caches.open(name)).match(url);
    if (cached !== undefined) return cached;
  }
  return null;
}

// Content-hashed build assets (assets/*-<hash>.{js,css,wasm}) are immutable:
// serve cache-first without hitting the network, and populate on first fetch.
/** @param {Request} request */
async function SW_Immutable(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request.url);
  if (cached !== undefined) return cached;

  const old = await SW_OldAsset(request.url);
  if (old !== null) {
    // this build may use the same chunk, and the old cache won't last
    await putIfOk(cache, request.url, old.clone());
    return old;
  }

  try {
    const response = await fetch(request);
    await putIfOk(cache, request.url, response.clone());
    return response;
  } catch {
    return offlineResponse();
  }
}

// Store an Icaro pak, if the page loaded it before this worker controlled it
/** @param {string} url */
async function SW_CacheIcaroPak(url) {
  try {
    const cache = await caches.open(BASE_CACHE_NAME);
    if (await cache.match(url) !== undefined) return;
    await putIfOk(cache, url, await fetch(url, REVALIDATE));
  } catch {
    // offline or over quota: it will be cached when next fetched
  }
}

/**
 * @type {Record<
 *   Route,
 *   (request: Request, event: FetchEvent) => Promise<Response>
 * >}
 */
const handlers = {
  icaropak: SW_IcaroPak,
  immutable: SW_Immutable,
  music: SW_Music,
  network: SW_Network,
  passthrough: SW_Passthrough,
};

// Cache the URLs a page reports it loaded (see the header). Each URL is
// fetched on its own, so one failure doesn't drop the rest.
/** @param {readonly unknown[]} urls */
async function SW_CacheURLs(urls) {
  const cache = await caches.open(CACHE_NAME);
  const tracks = [];
  for (const raw of urls) {
    if (typeof raw !== "string") continue;
    let request;
    try {
      request = new Request(raw);
    } catch {
      continue;
    }

    const route = SW_Route(request);
    if (route === "icaropak") {
      await SW_CacheIcaroPak(icaroPakKey(request.url));
      continue;
    }

    if (route === "music") {
      tracks.push(request.url);
      continue;
    }

    if (route !== "network" && route !== "immutable") continue;
    // other media the page streamed
    if (MEDIA_EXT.test(new URL(request.url).pathname)) continue;
    if (await cache.match(request.url) !== undefined) continue;

    try {
      // Non-immutable files revalidate to avoid stale HTTP cache entries;
      // content-hashed assets are immutable and may reuse the HTTP cache.
      const init = route === "immutable" ? undefined : REVALIDATE;
      await putIfOk(cache, request.url, await fetch(request, init));
    } catch {
      // offline or blocked: it will be cached when next fetched
    }
  }

  // last: big, and the code matters more
  for (const url of tracks) await SW_CacheTrack(url);
}

worker.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const scope = scopeURL();
    for (const path of SHELL) {
      const url = new URL(path, scope).href;
      try {
        await putIfOk(cache, url, await fetch(url, REVALIDATE));
      } catch {
        // a missing icon must not block offline play
      }
    }

    await worker.skipWaiting();
  })());
});

worker.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    await SW_NoteOldPages();
    // a game's pak this deploy no longer ships (a dropped pak2.pak, or
    // another game's) mustn't answer offline
    try {
      const cache = await caches.open(BASE_CACHE_NAME);
      for (const request of await cache.keys()) {
        if (isIcaroPak(new URL(request.url)) === false) {
          await cache.delete(request);
        }
      }
    } catch {
      // unreadable cache: a stale pak stays until the next activate
    }

    try {
      await SW_NoteClaimedPages();
    } catch {
      // storage refused: claim anyway
    }

    await worker.clients.claim();
  })());
});

// ?sw=off on a navigation turns the worker off here as well as in apps/web/src/main.ts:
// a broken cached shell or entry module could otherwise keep the way out from
// running. The worker unregisters and leaves the requests it sees after that
// to the network (until the browser stops it: a restarted worker has
// forgotten, but is gone once the page closes); its caches stay, for a later
// registration.
let swOff = false;

worker.addEventListener("fetch", (event) => {
  if (swOff === true) return;
  const request = event.request;
  if (
    request.mode === "navigate" &&
    new URL(request.url).searchParams.get("sw") === "off"
  ) {
    swOff = true;
    event.waitUntil(worker.registration.unregister());
    return;
  }
  const route = SW_Route(request);
  if (route === null) return;
  event.respondWith(handlers[route](request, event));
});

worker.addEventListener("message", (event) => {
  const data = event.data;
  if (
    data === null || typeof data !== "object" ||
    !("type" in data) || data.type !== "cache-urls" ||
    !("urls" in data) || !Array.isArray(data.urls)
  ) {
    return;
  }
  const { urls } = data;
  // a page has loaded: the ones from before this worker may have closed
  event.waitUntil(
    SW_DropOldCaches().catch(() => {}).then(() => SW_CacheURLs(urls)),
  );
});

// For tests (apps/web/tests/sw_test.js)
worker.SW_Route = SW_Route;
worker.SW_CACHE_NAME = CACHE_NAME;
worker.SW_MUSIC_CACHE_NAME = MUSIC_CACHE_NAME;
worker.SW_MUSIC_EXTENSIONS = MUSIC_EXTENSIONS;
worker.SW_BASE_CACHE_NAME = BASE_CACHE_NAME;
worker.SW_BASE_PAK = BASE_PAK;
worker.SW_ENGINE_PAK = ENGINE_PAK;
worker.SW_GAME_PAKS = GAME_PAKS;
/** @param {number} ms */
worker.SW_SetNetworkTimeout = (ms) => {
  networkTimeoutMs = ms;
};
