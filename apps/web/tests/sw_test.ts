/// <reference lib="dom" />
// Tests for sw.js, the offline service worker. It runs here against fake
// self, caches and fetch: the routing table, other paks passed through,
// Icaro's base pak kept for offline play, network-first code, music cached
// whole and served by Range, and the page's cache-urls message.

import { MUSIC_HANDLERS } from "../../../src/platform/browser/audio/music_formats.ts";
import {
  PAK_BASE_URL,
  PAK_ENGINE_URL,
} from "../../../src/platform/pak_prefetch.ts";
import { Client_ServiceWorker } from "../../../tools/client-build/bundle.ts";
import { Client_GameServiceWorker } from "../../../tools/client-build/join.ts";
import { required } from "../../../tests/support/required.ts";

const SW_SOURCE = await Deno.readTextFile(
  new URL("../sw.js", import.meta.url),
);
const ORIGIN = "https://play.example.test";
const SCOPE = ORIGIN + "/game/";

function fail(msg: string): never {
  throw new Error(msg);
}

/** What the worker reads of a request: a Request, or a navigation() */
interface WorkerRequest
  extends Pick<Request, "url" | "method" | "mode" | "headers"> {
  readonly cache?: RequestCache;
}

interface StoredResponse {
  body: Uint8Array<ArrayBuffer>;
  status: number;
  statusText: string;
  headers: [name: string, value: string][];
  redirected: boolean;
}

type CacheKey = string | { url: string };

class FakeCache {
  /** by URL */
  readonly entries = new Map<string, StoredResponse>();

  delete(key: CacheKey): Promise<boolean> {
    return Promise.resolve(this.entries.delete(FakeCache.keyOf(key)));
  }

  keys(): Promise<{ url: string }[]> {
    return Promise.resolve([...this.entries.keys()].map((url) => ({ url })));
  }

  static keyOf(key: CacheKey): string {
    return typeof key === "string" ? key : key.url;
  }

  match(key: CacheKey): Promise<Response | undefined> {
    const e = this.entries.get(FakeCache.keyOf(key));
    if (e === undefined) return Promise.resolve(undefined);
    const response = new Response(e.body, {
      status: e.status,
      statusText: e.statusText,
      headers: e.headers,
    });
    // a browser's cache keeps the mark of a followed redirect
    if (e.redirected) {
      Object.defineProperty(response, "redirected", { value: true });
    }
    return Promise.resolve(response);
  }

  async put(key: CacheKey, response: Response): Promise<void> {
    if (response.status === 206) throw new TypeError("partial response");
    const body = new Uint8Array(await response.arrayBuffer());
    this.entries.set(FakeCache.keyOf(key), {
      body,
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
      redirected: response.redirected,
    });
  }
}

class FakeCaches {
  readonly #byName = new Map<string, FakeCache>();

  open(name: string): Promise<FakeCache> {
    return Promise.resolve(
      this.#byName.getOrInsertComputed(name, () => new FakeCache()),
    );
  }

  keys(): Promise<string[]> {
    return Promise.resolve([...this.#byName.keys()]);
  }

  delete(name: string): Promise<boolean> {
    return Promise.resolve(this.#byName.delete(name));
  }
}

/** The server's files: path -> body text */
type Files = Record<string, string>;

interface FakeNet {
  files: Files;
  /** false makes every fetch reject */
  online: boolean;
  /** the server answers everything with a 503 */
  down: boolean;
  /** fetches wait until release() answers them */
  hang: boolean;
  waiting: (() => void)[];
  /** set on every 200; null removes one */
  headers: Record<string, string | null>;
  requests: { url: string; range: string | null; cache: RequestCache }[];
  fetch(input: string | WorkerRequest, init?: RequestInit): Promise<Response>;
  release(): void;
  answer(request: WorkerRequest): Response;
}

function makeNet(files: Files): FakeNet {
  const net: FakeNet = {
    files,
    online: true,
    down: false,
    hang: false,
    waiting: [],
    headers: {},
    requests: [],
    fetch(input, init) {
      const request = typeof input === "string" ? new Request(input) : input;
      net.requests.push({
        url: request.url,
        range: request.headers.get("range"),
        // the HTTP cache mode the fetch would use
        cache: init?.cache ?? request.cache ?? "default",
      });
      if (!net.online) return Promise.reject(new TypeError("Failed to fetch"));
      if (net.hang) {
        return new Promise((resolve) =>
          net.waiting.push(() => resolve(net.answer(request)))
        );
      }
      return Promise.resolve(net.answer(request));
    },
    release() {
      net.hang = false;
      for (const go of net.waiting.splice(0)) go();
    },
    answer(request) {
      if (net.down) return new Response("down", { status: 503 });
      const path = new URL(request.url).pathname;
      if (!Object.hasOwn(files, path)) {
        return new Response("missing", { status: 404 });
      }
      // like a real server, a Range request gets a 206
      const range = /^bytes=(\d+)-(\d*)$/.exec(
        request.headers.get("range") ?? "",
      );
      if (range !== null) {
        const end = range[2] === "" ? undefined : Number(range[2]) + 1;
        return new Response(files[path].slice(Number(range[1]), end), {
          status: 206,
        });
      }
      const headers = new Headers({
        "content-length": String(files[path].length),
      });
      for (const [name, value] of Object.entries(net.headers)) {
        if (value === null) headers.delete(name);
        else headers.set(name, value);
      }
      return new Response(files[path], { status: 200, headers });
    },
  };
  return net;
}

/** How SW_Route says to answer a request; null leaves it to the browser */
type Route =
  | "icaropak"
  | "immutable"
  | "music"
  | "network"
  | "passthrough"
  | null;

/** The worker's global scope, as far as sw.js uses it */
interface FakeScope {
  readonly location: URL;
  readonly registration: {
    readonly scope: string;
    unregistered: boolean;
    unregister(): Promise<boolean>;
  };
  readonly clients: {
    claim(): Promise<void>;
    matchAll(
      options?: { includeUncontrolled?: boolean },
    ): Promise<{ id: string }[]>;
  };
  navigator?: {
    storage: { estimate(): Promise<{ quota: number; usage: number }> };
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: string, fn: (event: object) => void): void;
}

/** What sw.js puts on self for these tests */
interface WorkerExports {
  readonly SW_Route: (request: WorkerRequest) => Route;
  readonly SW_CACHE_NAME: string;
  readonly SW_MUSIC_CACHE_NAME: string;
  readonly SW_BASE_CACHE_NAME: string;
  readonly SW_MUSIC_EXTENSIONS: string[];
  readonly SW_GAME_PAKS: string[];
  readonly SW_SetNetworkTimeout: (ms: number) => void;
}

const isString = (v: unknown) => typeof v === "string";
const isFunction = (v: unknown) => typeof v === "function";
const isStrings = (v: unknown) => Array.isArray(v) && v.every(isString);
const EXPORT_CHECKS: Record<keyof WorkerExports, (v: unknown) => boolean> = {
  SW_Route: isFunction,
  SW_CACHE_NAME: isString,
  SW_MUSIC_CACHE_NAME: isString,
  SW_BASE_CACHE_NAME: isString,
  SW_MUSIC_EXTENSIONS: isStrings,
  SW_GAME_PAKS: isStrings,
  SW_SetNetworkTimeout: isFunction,
};

function assertExports(
  self: FakeScope,
): asserts self is FakeScope & WorkerExports {
  for (const [name, check] of Object.entries(EXPORT_CHECKS)) {
    if (!check(Reflect.get(self, name))) fail("sw.js sets no self." + name);
  }
}

function loadWorker(
  files: Files,
  caches = new FakeCaches(),
  source = SW_SOURCE,
) {
  const listeners = new Map<string, (event: object) => void>();
  // client ids
  const windows: { open: string[]; controlled: string[] } = {
    open: [],
    controlled: [],
  };
  const self: FakeScope = {
    location: new URL(SCOPE + "sw.js"),
    registration: {
      scope: SCOPE,
      unregistered: false,
      unregister() {
        this.unregistered = true;
        return Promise.resolve(true);
      },
    },
    clients: {
      claim: () => {
        windows.controlled = [...windows.open];
        return Promise.resolve();
      },
      matchAll: (options) =>
        Promise.resolve(
          (options?.includeUncontrolled === true ?
            windows.open :
            windows.controlled)
            .map((id) => ({ id })),
        ),
    },
    skipWaiting: () => Promise.resolve(),
    addEventListener: (type, fn) => {
      listeners.set(type, fn);
    },
  };
  const net = makeNet({ ...files }); // tests change files; keep FILES as written
  new Function("self", "caches", "fetch", source)(self, caches, net.fetch);
  assertExports(self);
  const background: Promise<unknown>[] = []; // fetch events' waitUntil promises

  // Resolves to the worker's Response, or null if it didn't respond
  const offer = (
    request: WorkerRequest,
    clientId = "page",
  ): Promise<Response | null> => {
    const answers: Promise<Response>[] = [];
    required(listeners.get("fetch"), "a fetch listener")({
      request,
      clientId,
      waitUntil: (p: Promise<unknown>) => {
        background.push(p);
      },
      respondWith: (p: Promise<Response>) => {
        answers.push(p);
      },
    });
    return Promise.resolve(answers.at(-1) ?? null);
  };

  return {
    self,
    caches,
    net,
    windows,
    background,
    settle: () => Promise.all(background.splice(0)),
    async lifecycle(
      type: "install" | "activate" | "message",
      extra: { data?: unknown } = {},
    ) {
      const waits: Promise<unknown>[] = [];
      required(listeners.get(type), type + " listener")({
        waitUntil: (p: Promise<unknown>) => {
          waits.push(p);
        },
        ...extra,
      });
      await Promise.all(waits);
    },
    offer,
    /** The worker's Response to a request it must answer */
    async fetch(request: WorkerRequest, clientId?: string): Promise<Response> {
      return required(
        await offer(request, clientId),
        "an answer to " + request.url,
      );
    },
  };
}
type LoadedWorker = ReturnType<typeof loadWorker>;

// Deno's Request refuses mode 'navigate'; the worker reads only these fields
function navigation(url: string): WorkerRequest {
  return { url, method: "GET", mode: "navigate", headers: new Headers() };
}

const FILES: Files = {
  "/game/": "<html>shell</html>",
  "/game/index.html": "<html>shell</html>",
  "/game/src/main.ts": "main",
  "/game/manifest.webmanifest": "{}",
  "/game/static/pak0.pak": "PACK-from-an-old-deploy",
  "/game/src/host.js": "host",
  "/game/src/late.js": "late",
  "/game/static/maps/mymap.bsp": "bsp",
};

Deno.test("sw: caches music in every format the game plays", () => {
  const w = loadWorker(FILES);
  const exts = MUSIC_HANDLERS.map((h) => h.ext);
  const copied = w.self.SW_MUSIC_EXTENSIONS.join(" ");
  if (copied !== exts.join(" ")) fail("sw.js's list differs: " + copied);
  for (const ext of exts) {
    const url = SCOPE + "static/music/track02." + ext;
    const route = w.self.SW_Route(new Request(url));
    if (route !== "music") fail(ext + " routed " + route);
  }
});

Deno.test("sw: routes each kind of request", () => {
  const w = loadWorker(FILES);
  const route = (url: string, init?: RequestInit) =>
    w.self.SW_Route(new Request(url, init));
  const range = { headers: { Range: "bytes=0-11" } };

  const cases: [url: string, init: RequestInit | undefined, route: Route][] = [
    // Icaro's two paks, at the URLs the app mounts, are the only ones the
    // worker keeps
    [SCOPE + PAK_BASE_URL, range, "icaropak"],
    [SCOPE + PAK_BASE_URL, undefined, "icaropak"],
    [SCOPE + PAK_ENGINE_URL, undefined, "icaropak"],
    [SCOPE + "static/engine.pak", undefined, "passthrough"],
    [ORIGIN + "/static/icaro/engine.pak", undefined, "passthrough"],
    [SCOPE + "static/icaro/icaro/pak1.pak", undefined, "passthrough"],
    [SCOPE + "static/icaro/pak0.pak", undefined, "passthrough"],
    [SCOPE + "static/icaro/icaro/PAK0.PAK", undefined, "passthrough"],
    [ORIGIN + "/static/icaro/icaro/pak0.pak", undefined, "passthrough"],
    // no other pak is cached, id1's pak0 included
    [SCOPE + "static/pak0.pak", range, "passthrough"],
    [SCOPE + "static/pak0.pak", undefined, "passthrough"],
    [SCOPE + "static/pak1.pak", range, "passthrough"],
    [SCOPE + "static/rerelease/id1/pak0.pak", range, "passthrough"],
    // LibreQuake's download and a developer's unpacked copy: never cached
    [SCOPE + "static/librequake/v0.09-beta/full.zip", undefined, "passthrough"],
    [SCOPE + "static/librequake/id1/maps/lqdm1.bsp", undefined, "passthrough"],
    // the vendored libraries are this origin's files
    [
      SCOPE + "static/vendor/zip.js-2.25.1/zip-module.wasm",
      undefined,
      "network",
    ],
    [
      SCOPE + "static/vendor/chiptune3-0.8.10/libopenmpt.worklet.js",
      undefined,
      "network",
    ],
    [
      SCOPE + "static/music/track02.ogg",
      { headers: { Range: "bytes=0-" } },
      "music",
    ],
    [SCOPE + "static/music/track11.MP3", undefined, "music"],
    // other game directories' music is never cached, with Range or without
    [SCOPE + "static/hipnotic/music/track02.ogg", undefined, "passthrough"],
    [SCOPE + "static/rerelease/id1/music/track02.ogg", range, "passthrough"],
    [SCOPE + "static/music/x/music/track02.ogg", undefined, "passthrough"],
    [ORIGIN + "/static/music/track02.ogg", undefined, "passthrough"],
    // not a CD track: handled as before
    [SCOPE + "sound/music/theme.wav", undefined, "network"],
    [SCOPE + "static/clip.ogg", range, "passthrough"],
    [SCOPE + "src/host.js", undefined, "network"],
    [SCOPE + "?room=abc", undefined, "network"],
    [ORIGIN + "/elsewhere/x.js", undefined, null],
    [SCOPE + "src/host.js", { method: "POST", body: "x" }, null],
    // Vite content-hashed immutable build assets
    [SCOPE + "assets/index-D-h1HY7r.js", undefined, "immutable"],
    [SCOPE + "assets/three-PpZa2nll.js", undefined, "immutable"],
    [SCOPE + "assets/zip-module-CIooyN6H.wasm", undefined, "immutable"],
    [SCOPE + "assets/style-AbCdEf12.css", undefined, "immutable"],
    // Unhashed assets, short hashes, sourcemaps, and Range requests are not immutable
    [SCOPE + "assets/unhashed.js", undefined, "network"],
    [SCOPE + "assets/short-abc.js", undefined, "network"],
    [SCOPE + "assets/index-D-h1HY7r.js.map", undefined, "network"],
    [SCOPE + "assets/index-D-h1HY7r.js", range, "passthrough"],
    // other origins are left to the browser
    [
      "https://cdn.jsdelivr.net/npm/chiptune3@0.8.10/libopenmpt.worklet.js",
      undefined,
      null,
    ],
    ["https://challenges.cloudflare.com/turnstile/v0/api.js", undefined, null],
  ];

  for (const [url, init, expected] of cases) {
    const got = route(url, init);
    if (got !== expected) {
      fail(`${url} ${JSON.stringify(init)}: expected ${expected}, got ${got}`);
    }
  }
});

Deno.test("sw: install precaches the shell but no pak, and an offline launch still loads", async () => {
  const w = loadWorker(FILES);
  await w.lifecycle("install");
  await w.lifecycle("activate");

  // a bot loading the page runs the install too (apps/web/src/intro.ts)
  const paks = w.net.requests.filter((r) => /\.pak$/i.test(r.url));
  if (paks.length !== 0) fail("install fetched " + paks.map((r) => r.url));

  // any other pak is never cached, id1's pak0 included: offline it is a 404,
  // which comAddPakSequence takes as "no such pak"
  await w.fetch(
    new Request(SCOPE + "static/pak0.pak", {
      headers: { Range: "bytes=0-11" },
    }),
  );
  w.net.online = false;
  const pak = await w.fetch(
    new Request(SCOPE + "static/pak0.pak", {
      headers: { Range: "bytes=0-11" },
    }),
  );
  if (pak.status !== 404) fail("pak0 offline status " + pak.status);

  // pak1 isn't there offline either
  const pak1 = await w.fetch(
    new Request(SCOPE + "static/pak1.pak", {
      headers: { Range: "bytes=0-11" },
    }),
  );
  if (pak1.status !== 404) fail("pak1 offline status " + pak1.status);

  // A shared room link opens the cached shell
  const nav = await w.fetch(navigation(SCOPE + "?room=abc"));
  if (nav.status !== 200 || await nav.text() !== "<html>shell</html>") {
    fail("offline navigation");
  }

  const main = await w.fetch(new Request(SCOPE + "src/main.ts"));
  if (await main.text() !== "main") fail("offline src/main.ts");

  const unknown = await w.fetch(new Request(SCOPE + "src/never_loaded.js"));
  if (unknown.status !== 404) {
    fail("uncached module offline should 404, got " + unknown.status);
  }
});

Deno.test("sw: a page the host redirects still opens offline", async () => {
  const w = loadWorker({
    ...FILES,
    "/game/privacy/index.html": "privacy",
  });
  // as fetch() answers where the host sends index.html to its folder
  const answer = w.net.answer;
  w.net.answer = (request) =>
    Object.defineProperty(answer(request), "redirected", { value: true });
  await w.lifecycle("install");
  w.net.online = false;
  for (const path of ["privacy/index.html", "index.html"]) {
    const page = await w.fetch(navigation(SCOPE + path));
    // a browser fails a navigation answered with a redirected response
    if (page.status !== 200 || page.redirected) {
      fail(path + " offline: " + page.status + " " + page.redirected);
    }
  }
});

Deno.test("sw: code is network first, and the cache follows the server", async () => {
  const w = loadWorker(FILES);
  let r = await w.fetch(new Request(SCOPE + "src/host.js"));
  if (await r.text() !== "host") fail("first fetch");

  w.net.files["/game/src/host.js"] = "host v2";
  r = await w.fetch(new Request(SCOPE + "src/host.js"));
  if (await r.text() !== "host v2") fail("online fetch must reach the server");

  w.net.online = false;
  r = await w.fetch(new Request(SCOPE + "src/host.js"));
  if (await r.text() !== "host v2") {
    fail("offline must serve the last copy fetched");
  }

  // A 404 is never cached
  w.net.online = true;
  r = await w.fetch(new Request(SCOPE + "static/maps/missing.bsp"));
  if (r.status !== 404) fail("missing map status");
  const cache = await w.caches.open(w.self.SW_CACHE_NAME);
  if (cache.entries.has(SCOPE + "static/maps/missing.bsp")) {
    fail("404 was cached");
  }
});

Deno.test("sw: cache-urls caches what the page loaded, skipping foreign URLs and other paks", async () => {
  const w = loadWorker(FILES);
  await w.lifecycle("message", {
    data: {
      type: "cache-urls",
      urls: [
        SCOPE + "src/late.js",
        SCOPE + "static/pak1.pak",
        "https://example.com/tracker.js",
        42,
        "not a url",
      ],
    },
  });

  const cache = await w.caches.open(w.self.SW_CACHE_NAME);
  if (!cache.entries.has(SCOPE + "src/late.js")) fail("src/late.js not cached");
  for (const key of cache.entries.keys()) {
    const host = URL.canParse(key) ? new URL(key).hostname : "";
    if (key.includes("pak1") || host === "example.com") {
      fail("cached " + key);
    }
  }

  // Junk messages are ignored. A Set can be posted, and iterates as a list does.
  const urls = [SCOPE + "src/host.js"];
  const stored = cache.entries.size;
  for (
    const data of [
      null,
      "cache-urls",
      {},
      { type: "cache-urls" },
      { type: "cache-urls", urls: new Set(urls) },
      { urls },
      { type: "other", urls },
    ]
  ) {
    await w.lifecycle("message", { data });
    if (cache.entries.size !== stored) fail("cached for " + Deno.inspect(data));
  }
  await w.lifecycle("message", { data: { type: "cache-urls", urls } });
  if (!cache.entries.has(urls[0])) fail("a real message was ignored");
});

// Chromium keeps a response without Cache-Control heuristically fresh, so
// this origin's code must revalidate or a stale module answers "network first"
Deno.test("sw: this origin's code revalidates the HTTP cache; other fetches keep their mode", async () => {
  const w = loadWorker({
    ...FILES,
    "/game/static/music/track02.ogg": "0123456789",
  });
  const modes = () => {
    const seen: Record<string, RequestCache> = {};
    for (const r of w.net.requests.splice(0)) {
      const key = r.url + (r.range === null ? "" : " " + r.range);
      seen[key] = r.cache;
    }
    return seen;
  };
  const expect = (
    seen: Record<string, RequestCache>,
    url: string,
    mode: RequestCache,
  ) => {
    if (seen[url] !== mode) {
      fail(url + " fetched with cache " + seen[url] + ", expected " + mode);
    }
  };

  await w.lifecycle("install");
  let seen = modes();
  for (
    const path of ["", "index.html", "src/main.ts", "manifest.webmanifest"]
  ) {
    expect(seen, SCOPE + path, "no-cache");
  }

  await w.lifecycle("message", {
    data: {
      type: "cache-urls",
      urls: [SCOPE + "src/late.js"],
    },
  });
  seen = modes();
  expect(seen, SCOPE + "src/late.js", "no-cache");

  await w.fetch(new Request(SCOPE + "src/host.js"));
  await w.fetch(navigation(SCOPE + "?room=abc"));
  // a page's own no-store or hard reload is stronger, and kept
  await w.fetch(new Request(SCOPE + "src/fresh.js", { cache: "no-store" }));
  await w.fetch(new Request(SCOPE + "src/reload.js", { cache: "reload" }));
  await w.fetch(new Request(SCOPE + "static/pak0.pak"));
  await w.fetch(
    new Request(SCOPE + "static/music/track02.ogg", {
      headers: { Range: "bytes=0-" },
    }),
  );
  await w.settle();
  seen = modes();
  expect(seen, SCOPE + "src/host.js", "no-cache");
  expect(seen, SCOPE + "?room=abc", "no-cache");
  expect(seen, SCOPE + "src/fresh.js", "no-store");
  expect(seen, SCOPE + "src/reload.js", "reload");
  expect(seen, SCOPE + "static/pak0.pak", "default");
  expect(seen, SCOPE + "static/music/track02.ogg bytes=0-", "default");
  // the whole track the worker stores skips the HTTP cache altogether
  expect(seen, SCOPE + "static/music/track02.ogg", "no-store");
});

const BASE_URL = SCOPE + "static/icaro/icaro/pak0.pak";
const BASE_FILES: Files = {
  ...FILES,
  "/game/static/icaro/icaro/pak0.pak": "PACK-icaro-base",
};
const baseProbe = () =>
  new Request(BASE_URL, { headers: { Range: "bytes=0-3" } });

Deno.test("sw: the base pak loaded once answers its requests offline", async () => {
  const w = loadWorker(BASE_FILES);
  await w.lifecycle("install");
  if (w.net.requests.some((r) => r.url === BASE_URL)) {
    fail("install fetched the base pak");
  }

  // as comFetchPak asks first, by Range: the worker fetches the whole file
  // (a ranged request would come uncompressed) and answers with it
  await expectResponse(await w.fetch(baseProbe()), 200, "PACK-icaro-base");
  const sent = required(w.net.requests.at(-1));
  if (sent.range !== null || sent.cache !== "no-cache") {
    fail("sent " + JSON.stringify(sent));
  }
  await w.settle();

  // a deploy: the old code cache goes, the pak stays
  await w.lifecycle("activate");
  w.net.online = false;
  await expectResponse(await w.fetch(baseProbe()), 206, "PACK", {
    "content-range": "bytes 0-3/15",
    "content-length": "4",
  });
  await expectResponse(
    await w.fetch(new Request(BASE_URL)),
    200,
    "PACK-icaro-base",
  );
});

Deno.test("sw: the base pak is network first, and offline without a copy is a 404", async () => {
  const w = loadWorker(BASE_FILES);
  await (await w.fetch(new Request(BASE_URL))).text();
  await w.settle();
  w.net.files["/game/static/icaro/icaro/pak0.pak"] = "PACK-newer";
  await expectResponse(
    await w.fetch(new Request(BASE_URL)),
    200,
    "PACK-newer",
  );

  const fresh = loadWorker(BASE_FILES);
  fresh.net.online = false;
  const missing = await fresh.fetch(baseProbe());
  if (missing.status !== 404) fail("status " + missing.status);
});

Deno.test("sw: the engine pak is kept beside the base pak, each by its own path", async () => {
  const engineURL = SCOPE + "static/icaro/engine.pak";
  const w = loadWorker({
    ...BASE_FILES,
    "/game/static/icaro/engine.pak": "PACK-icaro-engine",
  });
  // one asked for by the page, one loaded before the worker
  await (await w.fetch(new Request(engineURL))).text();
  await w.lifecycle("message", {
    data: { type: "cache-urls", urls: [BASE_URL] },
  });
  await w.settle();
  w.net.online = false;
  await expectResponse(
    await w.fetch(new Request(engineURL)),
    200,
    "PACK-icaro-engine",
  );
  await expectResponse(
    await w.fetch(new Request(BASE_URL)),
    200,
    "PACK-icaro-base",
  );
});

// sw.js as a build for the game directory "mygame" writes it
// (tools/client-build/build.ts client-build-game)
const GAME_PAKS = [
  "static/icaro/mygame/pak0.pak",
  "static/icaro/mygame/pak1.pak",
];
const GAME_SW_SOURCE = Client_GameServiceWorker(
  Client_ServiceWorker(SW_SOURCE, ["assets/index-abcdefgh.js"], "engine"),
  "test",
  GAME_PAKS,
);

Deno.test("sw: a built game's paks are kept as Icaro's are, and no others", () => {
  const plain = loadWorker(FILES);
  const built = loadWorker(FILES, new FakeCaches(), GAME_SW_SOURCE);
  if (plain.self.SW_GAME_PAKS.length !== 0) fail("sw.js lists game paks");
  const cases: [url: string, before: Route, after: Route][] = [
    [SCOPE + GAME_PAKS[0], "passthrough", "icaropak"],
    [SCOPE + GAME_PAKS[1], "passthrough", "icaropak"],
    // the engine's probe for one more pak, which 404s
    [SCOPE + "static/icaro/mygame/pak2.pak", "passthrough", "passthrough"],
    [SCOPE + "static/icaro/other/pak0.pak", "passthrough", "passthrough"],
    [SCOPE + "static/mygame/pak0.pak", "passthrough", "passthrough"],
    [SCOPE + PAK_BASE_URL, "icaropak", "icaropak"],
  ];
  for (const [url, before, after] of cases) {
    const got = [plain, built].map((w) => w.self.SW_Route(new Request(url)));
    if (got[0] !== before || got[1] !== after) {
      fail(url + ": " + got.join(", "));
    }
  }
});

Deno.test("sw: a built game's pak plays offline, and activate drops one no longer shipped", async () => {
  const pak0 = "/game/" + GAME_PAKS[0];
  const files = { ...FILES, [pak0]: "PACK-mygame" };
  const w = loadWorker(files, new FakeCaches(), GAME_SW_SOURCE);
  await w.fetch(new Request(SCOPE + GAME_PAKS[0]));
  await w.settle();
  w.net.online = false;
  const offline = await w.fetch(new Request(SCOPE + GAME_PAKS[0]));
  if (offline.status !== 200 || await offline.text() !== "PACK-mygame") {
    fail("game pak offline: " + offline.status);
  }

  const base = await w.caches.open(w.self.SW_BASE_CACHE_NAME);
  await base.put(SCOPE + PAK_BASE_URL, new Response("PACK-base"));
  // an older deploy's pak2.pak, and another game's
  await base.put(
    SCOPE + "static/icaro/mygame/pak2.pak",
    new Response("PACK-old"),
  );
  await base.put(SCOPE + "static/icaro/other/pak0.pak", new Response("PACK"));
  await w.lifecycle("activate");
  const kept = (await base.keys()).map((r) => r.url).sort();
  const want = [SCOPE + PAK_BASE_URL, SCOPE + GAME_PAKS[0]].sort();
  if (kept.join() !== want.join()) fail("kept " + kept.join(", "));
});

Deno.test("sw: activate drops other icaro caches only", async () => {
  const w = loadWorker(FILES);
  await w.caches.open("icaro-other-deploy");
  await w.caches.open("someone-else");
  await w.lifecycle("activate");
  const names = await w.caches.keys();
  if (names.includes("icaro-other-deploy")) fail("other deploy's cache kept");
  if (!names.includes("someone-else")) fail("foreign cache deleted");
});

// An old deploy's worker with a tab open, then the next deploy's activates.
// The tab's build is no longer on the server.
async function deployOverTab() {
  const chunk = SCOPE + "assets/server_worker-OldBuild.js";
  const old = "icaro-v2-oldbuild1234";
  const w = loadWorker(FILES);
  await (await w.caches.open(old)).put(chunk, new Response("old chunk"));
  w.windows.open = ["old-tab"];
  w.windows.controlled = ["old-tab"];
  await w.lifecycle("install");
  await w.lifecycle("activate");
  const pageLoaded = (worker: LoadedWorker) =>
    worker.lifecycle("message", { data: { type: "cache-urls", urls: [] } });
  return { w, chunk, old, pageLoaded };
}

Deno.test("sw: a tab open across a deploy still gets its build's chunks", async () => {
  const { w, chunk, old, pageLoaded } = await deployOverTab();
  await expectResponse(
    await w.fetch(new Request(chunk), "old-tab"),
    200,
    "old chunk",
  );

  // another page loads the new build beside it, and the worker restarts
  w.windows.open = ["old-tab", "new-tab"];
  const restarted = loadWorker(FILES, w.caches);
  restarted.windows.open = w.windows.open;
  await pageLoaded(restarted);
  if (!(await w.caches.keys()).includes(old)) fail("dropped under an open tab");

  // the old tab has closed: the next page load drops its build
  restarted.windows.open = ["new-tab"];
  await pageLoaded(restarted);
  if ((await w.caches.keys()).includes(old)) fail("kept with no tab to use it");
});

Deno.test("sw: a second deploy keeps every build a tab may still run", async () => {
  const { w, chunk, old, pageLoaded } = await deployOverTab();
  const next = loadWorker(
    FILES,
    w.caches,
    Client_ServiceWorker(SW_SOURCE, ["assets/index-abcdefgh.js"], "next"),
  );
  next.windows.open = ["old-tab", "new-tab"];
  await next.lifecycle("activate");
  await expectResponse(
    await next.fetch(new Request(chunk), "old-tab"),
    200,
    "old chunk",
  );

  next.windows.open = ["reloaded"];
  await pageLoaded(next);
  const names = await w.caches.keys();
  if (names.includes(old) || names.includes(w.self.SW_CACHE_NAME)) {
    fail("old builds kept: " + names.join(", "));
  }
  if (!names.includes(next.self.SW_CACHE_NAME)) fail("own cache dropped");
});

Deno.test("sw: an unchanged chunk a new page takes from an old build outlives it", async () => {
  const { w, chunk, pageLoaded } = await deployOverTab();
  await w.fetch(new Request(chunk), "new-tab");
  w.windows.open = ["new-tab"];
  await pageLoaded(w);
  w.net.online = false;
  await expectResponse(await w.fetch(new Request(chunk)), 200, "old chunk");
});

Deno.test("sw: with no room to note the open tabs, old builds go at once", async () => {
  const w = loadWorker(FILES);
  await w.caches.open("icaro-v2-oldbuild1234");
  w.windows.open = ["old-tab"];
  const own = await w.caches.open(w.self.SW_CACHE_NAME);
  own.put = () =>
    Promise.reject(new DOMException("full", "QuotaExceededError"));
  await w.lifecycle("activate");
  if ((await w.caches.keys()).includes("icaro-v2-oldbuild1234")) {
    fail("a full origin kept an old build");
  }
});

Deno.test("sw: a server error falls back to the stored copy, if there is one", async () => {
  const w = loadWorker(BASE_FILES);
  await w.fetch(new Request(SCOPE + "src/host.js"));
  await (await w.fetch(new Request(BASE_URL))).text();
  await w.settle();

  w.net.down = true;
  await expectResponse(
    await w.fetch(new Request(SCOPE + "src/host.js")),
    200,
    "host",
  );
  await expectResponse(
    await w.fetch(new Request(BASE_URL)),
    200,
    BASE_FILES["/game/static/icaro/icaro/pak0.pak"],
  );
  await expectResponse(
    await w.fetch(new Request(SCOPE + "src/late.js")),
    503,
    "down",
  );
});

Deno.test("sw: a hanging network falls back to the cached copy after the timeout", async () => {
  const w = loadWorker(FILES);
  await w.fetch(new Request(SCOPE + "src/host.js")); // cached now
  w.self.SW_SetNetworkTimeout(20);

  w.net.hang = true;
  const r = await w.fetch(new Request(SCOPE + "src/host.js"));
  if (await r.text() !== "host") {
    fail("hanging fetch should serve the cached copy");
  }

  // Nothing cached: keep waiting for the network
  let settled = false;
  const pending = w.fetch(new Request(SCOPE + "src/late.js")).then((resp) => {
    settled = true;
    return resp;
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  if (settled) fail("an uncached module must wait for the network");
  w.net.release();
  if (await (await pending).text() !== "late") {
    fail("late module after release");
  }
});

const TRACK_PATH = "/game/static/music/track02.ogg";
const TRACK_URL = ORIGIN + TRACK_PATH;
const TRACK = "0123456789";
const MUSIC_FILES: Files = { ...FILES, [TRACK_PATH]: TRACK };

function trackRequest(range?: string): Request {
  return new Request(
    TRACK_URL,
    range === undefined ? undefined : { headers: { Range: range } },
  );
}

async function musicEntries(w: LoadedWorker) {
  const cache = await w.caches.open(w.self.SW_MUSIC_CACHE_NAME);
  return cache.entries;
}

async function expectResponse(
  response: Response,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): Promise<void> {
  const got = await response.text();
  if (response.status !== status || got !== body) {
    fail(`expected ${status} "${body}", got ${response.status} "${got}"`);
  }
  for (const [name, value] of Object.entries(headers)) {
    if (response.headers.get(name) !== value) {
      fail(`${name}: expected ${value}, got ${response.headers.get(name)}`);
    }
  }
}

Deno.test("sw: an uncached track streams by Range and is fetched whole behind it", async () => {
  const w = loadWorker(MUSIC_FILES);
  await expectResponse(await w.fetch(trackRequest("bytes=0-3")), 206, "0123");
  await w.settle();

  const ranges = w.net.requests.map((r) => r.range);
  if (JSON.stringify(ranges) !== '["bytes=0-3",null]') {
    fail("expected the page's Range request, then a whole fetch: " + ranges);
  }
  const entry = (await musicEntries(w)).get(TRACK_URL);
  if (entry === undefined || entry.status !== 200) fail("track not cached");
  const main = await w.caches.open(w.self.SW_CACHE_NAME);
  if (main.entries.size !== 0) fail("music went into the main cache");

  // cached: no more requests, online or not
  await expectResponse(await w.fetch(trackRequest("bytes=4-")), 206, "456789");
  if (w.net.requests.length !== 2) fail("a cached track reached the network");
});

Deno.test("sw: a cached track answers Range requests offline", async () => {
  const w = loadWorker(MUSIC_FILES);
  w.net.headers = { "content-type": "audio/ogg" };
  await w.fetch(trackRequest("bytes=0-"));
  await w.settle();
  w.net.online = false;

  const cases = [
    ["bytes=0-", "0123456789", "bytes 0-9/10"],
    ["bytes=0-1", "01", "bytes 0-1/10"], // Safari's probe
    ["bytes=3-6", "3456", "bytes 3-6/10"],
    ["bytes=8-500", "89", "bytes 8-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=-500", "0123456789", "bytes 0-9/10"],
  ];
  for (const [range, body, contentRange] of cases) {
    await expectResponse(await w.fetch(trackRequest(range)), 206, body, {
      "content-range": contentRange,
      "content-length": String(body.length),
      "content-type": "audio/ogg",
      "accept-ranges": "bytes",
    });
  }

  for (const range of ["bytes=10-", "bytes=-0"]) {
    await expectResponse(await w.fetch(trackRequest(range)), 416, "", {
      "content-range": "bytes */10",
    });
  }

  // no Range, or one that is ignored: the whole track
  const whole = [undefined, "bytes=0-1,4-5", "bytes=6-3", "bytes=-", "x=1-2"];
  for (const range of whole) {
    await expectResponse(await w.fetch(trackRequest(range)), 200, TRACK);
  }
});

// The fake network's responses by the Range asked for, to tell them from ones the
// worker built
function spyNetwork(w: LoadedWorker) {
  const sent = new Map<string | null, Response>();
  const answer = w.net.answer;
  w.net.answer = (request) => {
    const response = answer(request);
    sent.set(request.headers.get("range"), response);
    return response;
  };
  return sent;
}

// A browser's network response has a URL, and clone() keeps it
function withURL(response: Response, url: string): Response {
  return Object.defineProperties(response, {
    url: { value: url },
    clone: {
      value: () => withURL(Response.prototype.clone.call(response), url),
    },
  });
}

Deno.test("sw: a streamed track is passed on as the worker's own Response", async () => {
  // Chromium can't mix the network's response with ones cut from the cache
  const w = loadWorker(MUSIC_FILES);
  const answer = w.net.answer;
  w.net.answer = (request) => withURL(answer(request), request.url);
  const got = await w.fetch(trackRequest("bytes=0-3"));
  if (got.url !== "") fail("the network's response was passed through");
  await expectResponse(got, 206, "0123");
});

Deno.test("sw: a page claimed mid-load is network first until reloaded", async () => {
  const w = loadWorker(MUSIC_FILES);
  w.windows.open = ["first-visit"];
  await w.lifecycle("activate");
  // opened since, then this worker's next version activates
  w.windows.open = ["first-visit", "updated"];
  w.windows.controlled = ["first-visit", "updated"];
  await w.lifecycle("activate");

  const sent = spyNetwork(w);
  const range = () => trackRequest("bytes=0-3");
  const got = await w.fetch(range(), "first-visit");
  if (got !== sent.get("bytes=0-3")) {
    fail("claimed page: not the network's own response");
  }
  await w.settle();
  if (!(await musicEntries(w)).has(TRACK_URL)) fail("track not cached");

  // cached now, and still from the network
  await w.fetch(range(), "first-visit");
  await w.settle();
  const ranged = w.net.requests.filter((r) => r.range !== null).length;
  if (ranged !== 2) fail("claimed page served from the cache while online");

  for (const id of ["updated", "next-load"]) {
    await w.fetch(range(), id);
  }
  if (w.net.requests.filter((r) => r.range !== null).length !== 2) {
    fail("other pages must be cache first");
  }

  // a restarted worker remembers, and so does the next version's activate
  const restarted = loadWorker(MUSIC_FILES, w.caches);
  restarted.windows.open = ["first-visit"];
  restarted.windows.controlled = ["first-visit"];
  await restarted.lifecycle("activate");
  const again = loadWorker(MUSIC_FILES, w.caches);
  await again.fetch(range(), "first-visit");
  if (again.net.requests.length === 0) fail("claimed page forgotten");

  // offline, the cache is all there is
  again.net.online = false;
  await expectResponse(await again.fetch(range(), "first-visit"), 206, "0123");
});

Deno.test("sw: ?sw=off unregisters and leaves requests to the network", async () => {
  const w = loadWorker(FILES);
  await w.lifecycle("install");
  await w.lifecycle("activate");

  // other queries still load the cached shell
  if (await w.offer(navigation(SCOPE + "?room=abc")) === null) {
    fail("?room= not answered");
  }
  if (w.self.registration.unregistered) fail("unregistered too soon");

  if (await w.offer(navigation(SCOPE + "?sw=off")) !== null) {
    fail("?sw=off answered by the worker");
  }
  await w.settle();
  if (!w.self.registration.unregistered) fail("not unregistered");
  // the page it opens is still controlled until it closes: its scripts and
  // later navigations come from the network, not a cache that may be broken
  if (await w.offer(new Request(SCOPE + "src/main.ts")) !== null) {
    fail("src/main.ts answered after ?sw=off");
  }
  if (await w.offer(navigation(SCOPE)) !== null) {
    fail("navigation answered after ?sw=off");
  }
});

Deno.test("sw: with a saved list, an uncontrolled page is noted before claim", async () => {
  // e.g. registered again after ?sw=off, which leaves the caches
  const w = loadWorker(MUSIC_FILES);
  await w.lifecycle("activate"); // saves an empty list
  w.windows.open = ["returned"];
  await w.lifecycle("activate");
  const sent = spyNetwork(w);
  const got = await w.fetch(trackRequest("bytes=0-3"), "returned");
  if (got !== sent.get("bytes=0-3")) fail("not the network's own response");
});

Deno.test("sw: one whole fetch per track, however many requests", async () => {
  const w = loadWorker(MUSIC_FILES);
  await Promise.all([
    w.fetch(trackRequest("bytes=0-")),
    w.fetch(trackRequest("bytes=5-")),
  ]);
  await w.settle();
  const whole = w.net.requests.filter((r) => r.range === null);
  if (whole.length !== 1) fail("whole fetches: " + whole.length);
});

Deno.test("sw: a missing or offline track is a 404 and is not cached", async () => {
  const w = loadWorker(MUSIC_FILES);
  const missing = new Request(SCOPE + "static/music/track03.ogg", {
    headers: { Range: "bytes=0-" },
  });
  if ((await w.fetch(missing)).status !== 404) fail("missing track status");
  if (w.background.length !== 0) fail("a 404 started a whole fetch");

  w.net.online = false;
  if ((await w.fetch(trackRequest("bytes=0-"))).status !== 404) {
    fail("uncached track offline");
  }

  // a server that answers a missing file with its index page
  w.net.online = true;
  w.net.headers = { "content-type": "text/html" };
  await w.fetch(trackRequest("bytes=0-"));
  await w.settle();
  if ((await musicEntries(w)).size !== 0) fail("cached an HTML page");
});

Deno.test("sw: a track that doesn't fit streams but isn't stored", async () => {
  const MB = 1024 * 1024;
  const noLength = { "content-length": null };
  const room = { quota: 100 * MB, usage: MB };
  // leaves the reserve free for an empty file, not for the 10-byte track
  const full = { quota: 100 * MB, usage: 50 * MB - 5 };
  const cases: [
    name: string,
    headers: FakeNet["headers"],
    estimate: { quota: number; usage: number } | null,
    stored: number,
  ][] = [
    ["over the per-track cap", { "content-length": String(65 * MB) }, null, 0],
    ["would eat the reserve", {}, full, 0],
    ["no content-length, no room", noLength, full, 0],
    ["room", {}, room, 1],
    ["no content-length, room", noLength, room, 1],
  ];
  for (const [name, headers, estimate, stored] of cases) {
    const w = loadWorker(MUSIC_FILES);
    w.net.headers = headers;
    if (estimate !== null) {
      w.self.navigator = {
        storage: { estimate: () => Promise.resolve(estimate) },
      };
    }
    await expectResponse(await w.fetch(trackRequest("bytes=0-1")), 206, "01");
    await w.settle();
    const entries = await musicEntries(w);
    if (entries.size !== stored) fail(`${name}: ${entries.size} stored`);

    // neither a stored track nor one that didn't fit is downloaded again
    await w.fetch(trackRequest("bytes=2-3"));
    await w.settle();
    const whole = w.net.requests.filter((r) => r.range === null).length;
    if (whole !== 1) fail(`${name}: ${whole} whole fetches`);
  }
});

Deno.test("sw: a full origin fails neither music nor code", async () => {
  const w = loadWorker(MUSIC_FILES);
  for (const name of [w.self.SW_CACHE_NAME, w.self.SW_MUSIC_CACHE_NAME]) {
    const cache = await w.caches.open(name);
    cache.put = () =>
      Promise.reject(new DOMException("full", "QuotaExceededError"));
  }

  await expectResponse(await w.fetch(trackRequest("bytes=0-1")), 206, "01");
  await w.settle();
  const code = await w.fetch(new Request(SCOPE + "src/host.js"));
  await expectResponse(code, 200, "host");
});

Deno.test("sw: cached music survives a new game cache", async () => {
  const w = loadWorker(MUSIC_FILES);
  await w.caches.open(w.self.SW_MUSIC_CACHE_NAME);
  await w.caches.open("icaro-music-v0");
  await w.lifecycle("activate");
  const names = await w.caches.keys();
  if (!names.includes(w.self.SW_MUSIC_CACHE_NAME)) fail("music cache dropped");
  if (names.includes("icaro-music-v0")) fail("old music cache kept");
});

Deno.test("sw: cache-urls stores music that started before the worker", async () => {
  const rerelease = "/game/static/rerelease/id1/music/track02.ogg";
  const w = loadWorker({
    ...MUSIC_FILES,
    [rerelease]: "registered",
    "/game/static/clip.ogg": "clip",
  });
  await w.lifecycle("message", {
    data: {
      type: "cache-urls",
      urls: [TRACK_URL, ORIGIN + rerelease, SCOPE + "static/clip.ogg"],
    },
  });
  const keys = [...(await musicEntries(w)).keys()];
  if (keys.length !== 1 || keys[0] !== TRACK_URL) fail("cached " + keys);
  const main = await w.caches.open(w.self.SW_CACHE_NAME);
  if (main.entries.size !== 0) fail("media in the main cache");
});

Deno.test("sw: content-hashed assets are cache-first (immutable) and stale deploy caches purge on activate", async () => {
  const assetPath = "/game/assets/index-D-h1HY7r.js";
  const assetURL = ORIGIN + assetPath;
  const w = loadWorker({ ...FILES, [assetPath]: "bundle-v1" });

  // First fetch populates the cache from the network
  let r = await w.fetch(new Request(assetURL));
  await expectResponse(r, 200, "bundle-v1");
  if (w.net.requests.length !== 1) fail("expected 1 initial network fetch");

  // Even online with changed server bytes, cached immutable asset does not hit network
  w.net.files[assetPath] = "mutated-never-seen";
  r = await w.fetch(new Request(assetURL));
  await expectResponse(r, 200, "bundle-v1");
  if (w.net.requests.length !== 1) {
    fail("immutable asset hit the network on repeat fetch");
  }

  // Offline hit still serves cached copy
  w.net.online = false;
  r = await w.fetch(new Request(assetURL));
  await expectResponse(r, 200, "bundle-v1");

  // Offline miss returns 404
  const miss = await w.fetch(
    new Request(SCOPE + "assets/missing-AbCdEf12.js"),
  );
  if (miss.status !== 404) fail("offline immutable miss status " + miss.status);

  // Online 404 is not cached
  w.net.online = true;
  const missingOnline = await w.fetch(
    new Request(SCOPE + "assets/missing-AbCdEf12.js"),
  );
  if (missingOnline.status !== 404) fail("online missing asset status");
  const cache = await w.caches.open(w.self.SW_CACHE_NAME);
  if (cache.entries.has(SCOPE + "assets/missing-AbCdEf12.js")) {
    fail("404 immutable asset was cached");
  }

  // cache-urls caches immutable assets without forcing no-cache revalidation
  const chunkPath = "/game/assets/three-PpZa2nll.js";
  w.net.files[chunkPath] = "three-chunk";
  w.net.requests.splice(0);
  await w.lifecycle("message", {
    data: { type: "cache-urls", urls: [ORIGIN + chunkPath] },
  });
  if (!cache.entries.has(ORIGIN + chunkPath)) {
    fail("cache-urls did not cache immutable asset");
  }
  if (w.net.requests.length !== 1 || w.net.requests[0].cache !== "default") {
    fail(
      "immutable cache-urls should not force no-cache: " +
        JSON.stringify(w.net.requests),
    );
  }

  // Activation purges prior build-versioned caches while keeping music
  await w.caches.open("icaro-v2-oldbuild1234");
  await w.caches.open(w.self.SW_MUSIC_CACHE_NAME);
  await w.lifecycle("activate");
  const names = await w.caches.keys();
  if (names.includes("icaro-v2-oldbuild1234")) {
    fail("stale build cache was not purged on activate");
  }
  if (!names.includes(w.self.SW_MUSIC_CACHE_NAME)) {
    fail("music cache dropped on activate");
  }
});
