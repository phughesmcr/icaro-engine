// The Electron desktop host's LibreQuake fetch (desktop/files.js): the pinned
// release URL, Range, and the page's install (LQ_Install) through the host,
// with its SHA-256 check. The release site is a stand-in; nothing is fetched.

import { assert } from "../../tests/support/assert.js";
import * as zip from "@zip.js/zip.js";
import { Desktop_Handler, Desktop_ReleaseURL } from "../files.js";
import { Desktop_StartHost } from "../host.js";
import {
  LQ_Error,
  LQ_Install,
  LQ_Installed,
} from "../../src/platform/browser/librequake.ts";
import {
  LQ_DOWNLOAD_BASE,
  LQ_RELEASES,
  UD_LQ_PREFIX,
} from "../../src/platform/librequake_release.ts";
import { FD_RELEASE_URL } from "../../gamedata/fetch_data.js";

const HOST = "127.0.0.1:41337";
const TOKEN = "t".repeat(64);
const ORIGIN = "http://" + HOST + "/";
const LITE_PATH = LQ_DOWNLOAD_BASE + LQ_RELEASES.lite.file;
const LITE_URL = FD_RELEASE_URL + LQ_RELEASES.lite.version + "/" +
  LQ_RELEASES.lite.file;

// A release site: answers every request with bytes (or from its Range) and
// records what was asked
function releaseSite(bytes) {
  const requests = [];
  const fetch = (url, init) => {
    requests.push({ url, method: init.method, range: init.headers.range });
    const start = init.headers.range === undefined ?
      0 :
      Number(/^bytes=(\d+)-$/.exec(init.headers.range)[1]);
    const headers = { "content-length": String(bytes.length - start) };
    if (start > 0) {
      headers["content-range"] = `bytes ${start}-${bytes.length - 1}/` +
        bytes.length;
    }
    return Promise.resolve(
      new Response(bytes.slice(start), {
        status: start > 0 ? 206 : 200,
        headers,
      }),
    );
  };
  return { fetch, requests };
}

function handlerFor(releaseFetch, roots = { dist: "/nonexistent" }) {
  return Desktop_Handler({
    host: HOST,
    roots,
    headers: [["X-Content-Type-Options", "nosniff"]],
    token: TOKEN,
    releaseFetch,
  });
}

// A request as the page's window sends it (the host adds the token)
function pageRequest(path, headers = {}, method = "GET") {
  return new Request(ORIGIN + path, {
    method,
    headers: { host: HOST, "x-icaro-token": TOKEN, ...headers },
  });
}

async function makeRelease() {
  const writer = new zip.ZipWriter(new zip.Uint8ArrayWriter());
  await writer.add(
    "lite/id1/pak0.pak",
    new zip.Uint8ArrayReader(new TextEncoder().encode("PACK")),
  );
  const bytes = await writer.close();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (b) => b.toString(16).padStart(2, "0"))
    .join("");
  const release = {
    ...LQ_RELEASES.lite,
    size: bytes.length,
    sha256,
    unpacked: 4,
  };
  return { bytes, release };
}

function memoryStore() {
  const files = new Map();
  return {
    kind: "memory",
    files,
    list: () =>
      Promise.resolve(
        [...files].map(([key, blob]) => ({ key, size: blob.size })),
      ),
    get: (key) => Promise.resolve(files.get(key) ?? null),
    put: (key, blob) => {
      files.set(key, blob);
      return Promise.resolve();
    },
    remove: (key) => {
      files.delete(key);
      return Promise.resolve();
    },
  };
}

// LQ_Install as the page runs it, with the host answering its requests
function installThroughHost(release, handler, store) {
  return LQ_Install(release, {
    store,
    url: ORIGIN + LITE_PATH,
    fetch: (url, init) =>
      handler(pageRequest(new URL(url).pathname.slice(1), init.headers)),
    zip,
    freeSpace: () => Promise.resolve(Infinity),
  });
}

Deno.test("desktop release: the host's URLs are the pinned release's", () => {
  for (const release of Object.values(LQ_RELEASES)) {
    const url = Desktop_ReleaseURL(LQ_DOWNLOAD_BASE + release.file);
    assert(
      url === FD_RELEASE_URL + release.version + "/" + release.file,
      release.variant + ": " + url,
    );
  }
  for (
    const path of [
      LQ_DOWNLOAD_BASE + "mod.zip",
      LQ_DOWNLOAD_BASE + "a/lite.zip",
      "static/librequake/v0.08/lite.zip",
      "lite.zip",
    ]
  ) {
    assert(Desktop_ReleaseURL(path) === null, path);
  }
});

Deno.test("desktop release: the handler streams the pinned zip and passes Range on", async () => {
  const bytes = new TextEncoder().encode("0123456789");
  const site = releaseSite(bytes);
  const handler = handlerFor(site.fetch);

  const whole = await handler(pageRequest(LITE_PATH));
  assert(whole.status === 200, "status " + whole.status);
  assert(await whole.text() === "0123456789", "body");
  assert(whole.headers.get("content-length") === "10", "length");
  assert(whole.headers.get("x-content-type-options") === "nosniff", "headers");

  const rest = await handler(pageRequest(LITE_PATH, { range: "bytes=4-" }));
  assert(rest.status === 206, "status " + rest.status);
  assert(await rest.text() === "456789", "resumed body");
  assert(rest.headers.get("content-range") === "bytes 4-9/10", "range");

  assert(site.requests.length === 2, "two requests");
  assert(site.requests.every((r) => r.url === LITE_URL), "pinned URL");
  assert(site.requests[1].range === "bytes=4-", "Range sent on");

  // nothing else, and no request without the launch token, reaches the site
  const other = await handler(pageRequest(LQ_DOWNLOAD_BASE + "mod.zip"));
  assert(other.status === 404, "other zip " + other.status);
  const noToken = await handler(
    new Request(ORIGIN + LITE_PATH, { headers: { host: HOST } }),
  );
  assert(noToken.status === 403, "no token " + noToken.status);
  const post = await handler(pageRequest(LITE_PATH, {}, "POST"));
  assert(post.status === 405, "POST " + post.status);
  assert(site.requests.length === 2, "no further requests");
});

Deno.test("desktop release: an unreachable site is a 502; -lqmirror replaces the site", async () => {
  const down = handlerFor(() => Promise.reject(new TypeError("offline")));
  const warn = console.warn;
  console.warn = () => {};
  try {
    const res = await down(pageRequest(LITE_PATH));
    assert(res.status === 502, "status " + res.status);
    await res.body?.cancel();
  } finally {
    console.warn = warn;
  }

  const mirror = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(mirror + "/lite.zip", "MIRRORED");
    const site = releaseSite(new Uint8Array(1));
    const handler = handlerFor(site.fetch, {
      dist: "/nonexistent",
      lqMirror: mirror,
    });
    const res = await handler(pageRequest(LITE_PATH));
    assert(await res.text() === "MIRRORED", "served from the mirror");
    const full = await handler(pageRequest(LQ_DOWNLOAD_BASE + "full.zip"));
    assert(full.status === 404, "not in the mirror " + full.status);
    await full.body?.cancel();
    assert(site.requests.length === 0, "the site isn't asked");
  } finally {
    await Deno.remove(mirror, { recursive: true });
  }
});

Deno.test("desktop release: the page installs through the host and its hash check passes", async () => {
  const { bytes, release } = await makeRelease();
  const site = releaseSite(bytes);
  const store = memoryStore();
  const manifest = await installThroughHost(
    release,
    handlerFor(site.fetch),
    store,
  );
  assert(manifest.sha256 === release.sha256, "manifest");
  assert(store.files.has(UD_LQ_PREFIX + "pak0.pak"), "pak stored");
  assert(site.requests[0].url === LITE_URL, "pinned URL");
});

Deno.test("desktop release: a zip with a bad hash from the site is refused and dropped", async () => {
  const { bytes, release } = await makeRelease();
  const bad = bytes.slice();
  bad[bad.length - 1] ^= 1;
  const store = memoryStore();
  let err = null;
  try {
    await installThroughHost(
      release,
      handlerFor(releaseSite(bad).fetch),
      store,
    );
  } catch (e) {
    err = e;
  }
  assert(err instanceof LQ_Error && err.kind === "hash", "refused: " + err);
  assert(store.files.size === 0, "nothing kept: " + [...store.files.keys()]);
  assert(await LQ_Installed(store) === null, "not installed");
});

Deno.test("desktop release: the host gives its server Electron's net.fetch", async () => {
  const dataDir = await Deno.makeTempDir();
  const asked = [];
  let releaseFetch = null;
  let host = null;
  try {
    host = await Desktop_StartHost({
      argv: [],
      distDir: dataDir,
      dataDir,
      electron: {
        ipcMain: { handle() {} },
        net: {
          fetch: (url) => {
            asked.push(url);
            return Promise.resolve(new Response("ok"));
          },
        },
        BrowserWindow: class {
          webContents = {
            session: { webRequest: { onBeforeSendHeaders() {} } },
            on() {},
            setWindowOpenHandler() {},
          };
          on() {}
          loadURL() {
            return Promise.resolve();
          }
        },
      },
      createServer: (options) => {
        releaseFetch = options.releaseFetch;
        return Promise.resolve({
          host: HOST,
          url: ORIGIN,
          close: () => Promise.resolve(),
        });
      },
    });
    const res = await handlerFor(releaseFetch)(pageRequest(LITE_PATH));
    assert(await res.text() === "ok", "answered by net.fetch");
    assert(asked.length === 1 && asked[0] === LITE_URL, "asked " + asked);
  } finally {
    if (host !== null) await host.shutdown();
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("desktop main: the entry module doesn't await the app's start", async () => {
  // Electron emits "ready" only once the entry module has loaded, so
  // `await Desktop_Main()` there opens no window at all
  const source = await Deno.readTextFile(
    new URL("../main.js", import.meta.url),
  );
  assert(!/await[\s(]*Desktop_Main\b/.test(source), "top-level await");
  assert(/\n {2}Desktop_Main\(\)\.catch\(/.test(source), "started and caught");
});
