// Loopback static file server for the Electron desktop host.
// Serves web/dist/ plus optional read-only -basedir game files
// and -lqmirror zips with HTTP Range support, strict extension allowlist,
// path-traversal rejection, realpath symlink containment, and Host/Origin/token
// validation. Without -lqmirror the two pinned LibreQuake zips are streamed
// from their GitHub release. Uses node:* modules so it runs natively in both Electron and Deno.

import { open, readdir, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  Desktop_IsAllowedGameFile,
  Desktop_IsPathWithinRoot,
  Desktop_ListingDir,
  DESKTOP_LOOSE_LISTING,
  Desktop_ParseRange,
  Desktop_SafePath,
} from "./paths.js";
import { Desktop_ValidateRequest } from "./security.js";

const CONTENT_TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  css: "text/css; charset=utf-8",
  wasm: "application/wasm",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  ogg: "audio/ogg",
  mp3: "audio/mpeg",
  txt: "text/plain; charset=utf-8",
};

const LQ_PREFIX = "static/librequake/v0.09-beta/";

// The release's zips as GitHub serves them (redirects to release-assets). The
// page can't read them cross-origin, so the host does; the page still checks
// their size and SHA-256 (src/platform/librequake_release.ts LQ_RELEASES).
// desktop/tests/desktop_test.js checks these agree with LQ_RELEASES.
const LQ_RELEASE_URL =
  "https://github.com/lavenderdotpet/LibreQuake/releases/download/v0.09-beta/";
const LQ_RELEASE_FILES = new Set(["full.zip", "lite.zip"]);

const joinPath = (dir, rel) => dir.replace(/[\\/]+$/, "") + "/" + rel;

/** The release URL of a pinned LibreQuake zip, or null for any other path. */
export function Desktop_ReleaseURL(path) {
  if (path.startsWith(LQ_PREFIX) === false) return null;
  const name = path.slice(LQ_PREFIX.length);
  return LQ_RELEASE_FILES.has(name) ? LQ_RELEASE_URL + name : null;
}

/**
 * Streams a release zip back to the page, passing its Range on so a paused
 * download resumes. releaseFetch follows GitHub's redirect.
 */
async function fetchRelease(url, request, headers, releaseFetch) {
  const ask = { "accept-encoding": "identity" };
  const range = request.headers.get("range");
  if (range !== null) ask.range = range;
  const out = new Headers(headers);
  let upstream;
  try {
    upstream = await releaseFetch(url, {
      method: request.method,
      headers: ask,
      cache: "no-store",
    });
  } catch (e) {
    console.warn("LibreQuake download failed: " + (e?.message ?? e));
    return new Response("Bad gateway\n", { status: 502, headers: out });
  }
  out.set("content-type", "application/zip");
  out.set("cache-control", "no-cache");
  for (const name of ["content-length", "content-range", "accept-ranges"]) {
    const value = upstream.headers.get(name);
    if (value !== null) out.set(name, value);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: out,
  });
}

// The most files, and folders deep, a listing goes
const LISTING_MAX_FILES = 20000;
const LISTING_MAX_DEPTH = 8;

/**
 * The body of dir's DESKTOP_LOOSE_LISTING, {"files": [[name, size], ...]}
 * with names relative to dir: each file under it a Quake folder may serve
 * (Desktop_IsAllowedGameFile), leaving out paks under a folder (never
 * mounted), dot files and symlinks, at most LISTING_MAX_FILES files and LISTING_MAX_DEPTH
 * folders deep. null when dir isn't a directory. The engine reads what it
 * lists (src/core/pak/pak_fs.ts), so a game directory's loose files come
 * before its paks without a request per file. Used by this host and by
 * vite.config.ts.
 */
export async function Desktop_ListLooseFiles(dir) {
  try {
    if ((await stat(dir)).isDirectory() === false) return null;
  } catch {
    return null;
  }
  const files = [];
  const walk = async (rel, depth) => {
    let entries;
    try {
      entries = await readdir(joinPath(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= LISTING_MAX_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const name = rel === "" ? entry.name : rel + "/" + entry.name;
      if (entry.isDirectory()) {
        if (depth < LISTING_MAX_DEPTH) await walk(name, depth + 1);
      } else if (
        entry.isFile() && Desktop_IsAllowedGameFile(name) &&
        (rel === "" || /\.pak$/i.test(name) === false) &&
        name !== DESKTOP_LOOSE_LISTING
      ) {
        try {
          files.push([name, (await stat(joinPath(dir, name))).size]);
        } catch {
          // gone since the folder was read
        }
      }
    }
  };
  await walk("", 0);
  return JSON.stringify({ files });
}

/**
 * The listing of a -basedir game directory (Desktop_ListingDir's dir, "" for
 * id1): <basedir>/<dir>, or <basedir>/id1 for id1, when it is a directory
 * inside basedir; else null. A game directory is never id1's subfolder
 * (static/maps/ is id1's maps, not a game called maps).
 */
async function basedirListing(dir, basedir) {
  const candidates = [joinPath(basedir, dir === "" ? "id1" : dir)];
  let realRoot;
  try {
    realRoot = await realpath(basedir);
  } catch {
    return null;
  }
  for (const candidate of candidates) {
    let real;
    try {
      real = await realpath(candidate);
    } catch {
      continue;
    }
    if (Desktop_IsPathWithinRoot(real, realRoot) === false) continue;
    const body = await Desktop_ListLooseFiles(real);
    if (body !== null) return body;
  }
  return null;
}

/**
 * Candidate { filePath, rootDir } entries that could answer path (a
 * Desktop_SafePath result), first match wins. Each entry carries its owning
 * rootDir so symlink containment is enforced per root.
 */
export function Desktop_CandidateEntries(path, roots) {
  const dist = roots.dist;
  const basedir = roots.basedir ?? null;
  const lqMirror = roots.lqMirror ?? null;

  if (lqMirror !== null && path.startsWith(LQ_PREFIX)) {
    const name = path.slice(LQ_PREFIX.length);
    return name.endsWith(".zip") && !name.includes("/") ?
      [{ filePath: joinPath(lqMirror, name), rootDir: lqMirror }] :
      [];
  }
  const shipped = { filePath: joinPath(dist, path), rootDir: dist };
  if (basedir === null || path.startsWith("static/") === false) {
    return [shipped];
  }
  const rest = path.slice("static/".length);
  if (Desktop_IsAllowedGameFile(rest) === false) return [shipped];
  if (/^pak\d+\.pak$/i.test(rest)) {
    return [{ filePath: joinPath(basedir, "id1/" + rest), rootDir: basedir }];
  }
  return [
    shipped,
    { filePath: joinPath(basedir, rest), rootDir: basedir },
    { filePath: joinPath(basedir, "id1/" + rest), rootDir: basedir },
  ];
}

async function openContainedFile(filePath, rootDir) {
  let realRoot;
  let realFile;
  try {
    realRoot = await realpath(rootDir);
    realFile = await realpath(filePath);
  } catch (e) {
    const code = e?.code;
    if (
      code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP" ||
      code === "EACCES"
    ) {
      return null;
    }
    throw e;
  }

  // Reject symlinks that resolve outside the allowed root directory.
  if (Desktop_IsPathWithinRoot(realFile, realRoot) === false) {
    return null;
  }

  let handle = null;
  try {
    handle = await open(realFile, "r");
    const info = await handle.stat();
    if (info.isFile()) return { handle, size: info.size };
    await handle.close();
    return null;
  } catch (e) {
    if (handle !== null) await handle.close().catch(() => {});
    const code = e?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw e;
  }
}

/** Streams length bytes of a Node FileHandle starting at offset, closing on end/cancel. */
function fileStream(handle, startOffset, length) {
  let pos = startOffset;
  let left = length;
  let closed = false;
  const closeOnce = () => {
    if (closed) return;
    closed = true;
    handle.close().catch(() => {});
  };

  return new ReadableStream({
    type: "bytes",
    async pull(controller) {
      if (left <= 0) {
        closeOnce();
        controller.close();
        return;
      }
      const chunk = new Uint8Array(Math.min(left, 65536));
      try {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, pos);
        if (bytesRead <= 0) {
          closeOnce();
          controller.close();
          return;
        }
        pos += bytesRead;
        left -= bytesRead;
        controller.enqueue(chunk.subarray(0, bytesRead));
      } catch (e) {
        closeOnce();
        controller.error(e);
      }
    },
    cancel() {
      closeOnce();
    },
  });
}

/**
 * Portable Fetch Request -> Response handler for the desktop loopback origin.
 * Enforces Host/Origin/token validation, method allowlist, path-traversal
 * defense, realpath symlink containment, and HTTP Range responses.
 * releaseFetch (a fetch) answers the pinned LibreQuake zips when there is no
 * -lqmirror; without it they are 404.
 */
export function Desktop_Handler(
  { host, roots, headers, token = null, releaseFetch = null },
) {
  return async (request) => {
    const check = Desktop_ValidateRequest(request, { host, token });
    if (check.ok === false) {
      return new Response(check.reason + "\n", { status: check.status });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed\n", { status: 405 });
    }
    const path = Desktop_SafePath(new URL(request.url).pathname);
    if (path === null || path === "_headers") {
      return new Response("Not found\n", { status: 404 });
    }

    const mirror = roots.lqMirror ?? null;
    const releaseURL = mirror === null ? Desktop_ReleaseURL(path) : null;
    if (releaseURL !== null && releaseFetch !== null) {
      return await fetchRelease(releaseURL, request, headers, releaseFetch);
    }

    // A -basedir game directory's loose files (DESKTOP_LOOSE_LISTING): any
    // folder there is a game directory, as in Quakespasm-Spiked
    const listingDir = Desktop_ListingDir(path);
    const basedir = roots.basedir ?? null;
    if (listingDir !== null && basedir !== null) {
      const body = await basedirListing(listingDir, basedir);
      if (body !== null) {
        const out = new Headers(headers);
        out.set("content-type", CONTENT_TYPES.json);
        out.set("cache-control", "no-cache");
        return new Response(request.method === "HEAD" ? null : body, {
          status: 200,
          headers: out,
        });
      }
    }

    let found = null;
    for (const entry of Desktop_CandidateEntries(path, roots)) {
      found = await openContainedFile(entry.filePath, entry.rootDir);
      if (found !== null) break;
    }
    if (found === null) return new Response("Not found\n", { status: 404 });

    const { handle, size } = found;
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    const out = new Headers(headers);
    out.set("content-type", CONTENT_TYPES[ext] ?? "application/octet-stream");
    out.set("cache-control", "no-cache");
    out.set("accept-ranges", "bytes");

    const range = Desktop_ParseRange(request.headers.get("range"), size);
    if (range === false) {
      await handle.close();
      out.set("content-range", "bytes */" + size);
      return new Response(null, { status: 416, headers: out });
    }
    const start = range === null ? 0 : range.start;
    const length = range === null ? size : range.end - start + 1;
    if (range !== null) {
      out.set("content-range", `bytes ${start}-${range.end}/${size}`);
    }
    out.set("content-length", String(length));
    const status = range === null ? 200 : 206;
    if (request.method === "HEAD") {
      await handle.close();
      return new Response(null, { status, headers: out });
    }
    return new Response(fileStream(handle, start, length), {
      status,
      headers: out,
    });
  };
}

/**
 * Starts a loopback-only Node http.Server backed by Desktop_Handler.
 * Returns { server, host, port, url, close }.
 */
export async function Desktop_CreateNodeServer({
  port = 0,
  roots,
  headers,
  token = null,
  releaseFetch = null,
}) {
  let handleRequest = null;

  const server = createServer(async (req, res) => {
    try {
      const reqHeaders = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") reqHeaders.set(k, v);
        else if (Array.isArray(v)) reqHeaders.set(k, v.join(", "));
      }
      const url = "http://" + (req.headers.host ?? "127.0.0.1") +
        (req.url ?? "/");
      const webReq = new Request(url, {
        method: req.method ?? "GET",
        headers: reqHeaders,
      });
      const webRes = await handleRequest(webReq);
      const outHeaders = {};
      for (const [k, v] of webRes.headers.entries()) {
        outHeaders[k] = v;
      }
      res.writeHead(webRes.status, outHeaders);
      if (webRes.body === null) {
        res.end();
        return;
      }
      // pipeline waits for drain, and if the client goes away it destroys
      // the source, which cancels the body and closes its file handle.
      await pipeline(Readable.fromWeb(webRes.body), res);
    } catch {
      if (res.destroyed === true || res.writableEnded === true) return;
      if (res.headersSent === false) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      }
      res.end("Internal server error\n");
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr !== null ? addr.port : 0;
  const host = "127.0.0.1:" + actualPort;
  handleRequest = Desktop_Handler({
    host,
    roots,
    headers,
    token,
    releaseFetch,
  });

  return {
    server,
    host,
    port: actualPort,
    url: "http://" + host + "/",
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}
