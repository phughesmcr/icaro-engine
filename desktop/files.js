/**
 * The desktop build's static server: the built client, and optionally a
 * player's Quake folder on disk in place of the paks the page would fetch
 * from static/. Web-only, no C source. Spike prototype,
 * docs/desktop-spike.md.
 */

/** A Quake folder serves only these, whatever folder -basedir names */
const GAME_FILE = new RegExp(
  "\\.(pak|bsp|lit|vis|ent|mdl|spr|wav|ogg|mp3|dat|cfg|rc|lmp|wad|tga|png|" +
    "jpg|loc|way|nav|txt|json)$",
  "i",
);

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

/**
 * A request path as a relative file path, or null when it could leave the
 * folder it is joined to: no empty, dot or dot-dot segment, backslash, colon
 * or NUL, before or after percent-decoding.
 */
export function Desktop_SafePath(pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (path === "/") return "index.html";
  const parts = path.slice(1).split("/");
  for (const part of parts) {
    if (part === "" || part.startsWith(".") || /[\\:\0]/.test(part)) {
      return null;
    }
  }
  return parts.join("/");
}

const join = (dir, path) => dir.replace(/\/+$/, "") + "/" + path;

/**
 * The files that could answer path (a Desktop_SafePath result), first match
 * wins. roots is { dist, basedir, lqmirror }; the last two may be null.
 * With a basedir, static/pak<n>.pak is <basedir>/id1/pak<n>.pak, and anything
 * else under static/ that the build doesn't ship comes from <basedir>, then
 * from <basedir>/id1 (loose files).
 */
export function Desktop_Candidates(path, { dist, basedir, lqmirror }) {
  if (lqmirror !== null && path.startsWith(LQ_PREFIX)) {
    const name = path.slice(LQ_PREFIX.length);
    return name.endsWith(".zip") && !name.includes("/") ?
      [join(lqmirror, name)] :
      [];
  }
  const shipped = join(dist, path);
  if (basedir === null || path.startsWith("static/") === false) {
    return [shipped];
  }
  const rest = path.slice("static/".length);
  if (GAME_FILE.test(rest) === false) return [shipped];
  if (/^pak\d+\.pak$/i.test(rest)) return [join(basedir, "id1/" + rest)];
  return [shipped, join(basedir, rest), join(basedir, "id1/" + rest)];
}

/**
 * One byte range of a file of size bytes: { start, end } (inclusive), null to
 * send the whole file (no header, or one this doesn't read), or false when the
 * range starts past the end.
 */
export function Desktop_ParseRange(header, size) {
  if (header === null) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (m === null || (m[1] === "" && m[2] === "")) return null;
  let start;
  let end = size - 1;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
  } else {
    start = Number(m[1]);
    if (m[2] !== "") end = Math.min(end, Number(m[2]));
  }
  return start >= size || start > end ? false : { start, end };
}

/** The "/*" headers of a _headers file (cloudflare/client/build.js) */
export function Desktop_ParseHeaders(text) {
  const headers = [];
  let all = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("#") || line.trim() === "") continue;
    if (line.startsWith(" ") === false) {
      all = line.trim() === "/*";
      continue;
    }
    const colon = line.indexOf(":");
    if (all && colon > 0) {
      headers.push([
        line.slice(0, colon).trim(),
        line.slice(colon + 1).trim(),
      ]);
    }
  }
  return headers;
}

async function openFile(path) {
  try {
    const file = await Deno.open(path, { read: true });
    const info = await file.stat();
    if (info.isFile) return { file, size: info.size };
    file.close();
  } catch (e) {
    if (
      e instanceof Deno.errors.NotFound === false &&
      e instanceof Deno.errors.NotADirectory === false
    ) {
      throw e;
    }
  }
  return null;
}

/** A stream of length bytes of file from its position, closing it at the end */
function fileStream(file, length) {
  let left = length;
  return new ReadableStream({
    type: "bytes",
    async pull(controller) {
      const chunk = new Uint8Array(Math.min(left, 65536));
      const n = chunk.length > 0 ? await file.read(chunk) : null;
      if (n === null) {
        file.close();
        controller.close();
        return;
      }
      left -= n;
      controller.enqueue(chunk.subarray(0, n));
    },
    cancel() {
      file.close();
    },
  });
}

/**
 * The request handler for the page's origin. host is the one Host header
 * answered ("127.0.0.1:<port>"): a web page that points its own name at
 * 127.0.0.1 (DNS rebinding) must not read a player's game files.
 */
export function Desktop_Handler({ host, roots, headers }) {
  return async (request) => {
    if (request.headers.get("host") !== host) {
      return new Response("Wrong host\n", { status: 403 });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed\n", { status: 405 });
    }
    const path = Desktop_SafePath(new URL(request.url).pathname);
    if (path === null || path === "_headers") {
      return new Response("Not found\n", { status: 404 });
    }
    let found = null;
    for (const candidate of Desktop_Candidates(path, roots)) {
      found = await openFile(candidate);
      if (found !== null) break;
    }
    if (found === null) return new Response("Not found\n", { status: 404 });

    const { file, size } = found;
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    const out = new Headers(headers);
    out.set("content-type", CONTENT_TYPES[ext] ?? "application/octet-stream");
    out.set("cache-control", "no-cache");
    out.set("accept-ranges", "bytes");

    const range = Desktop_ParseRange(request.headers.get("range"), size);
    if (range === false) {
      file.close();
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
      file.close();
      return new Response(null, { status, headers: out });
    }
    await file.seek(start, Deno.SeekMode.Start);
    return new Response(fileStream(file, length), { status, headers: out });
  };
}
