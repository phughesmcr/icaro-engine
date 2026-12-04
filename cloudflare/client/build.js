// Builds dist/ for the icaro-client Worker (README.md): the browser client's
// files from an allowlist, never the working tree as a whole. Vite 8
// (Rolldown) bundles src/ (the entry src/app/main.ts and its Workers) and
// web/static/vendor/ into content-hashed assets under dist/assets/ and strips
// the dev-only import map from dist/index.html. The rest of web/ is copied to
// dist/ as it is laid out there (web/sw.js to dist/sw.js).
//
//   deno task client-build [--allow-dirty]
//
// Only files git tracks are copied or allowed into the bundle's source maps,
// so gitignored data (paks, CD rips, certs) can't get in, and every file that
// lands in dist/ goes through a deny check as a second guard, as
// tools/check_container_image.sh does for the room image. The build refuses to
// run while a client file has uncommitted changes, so dist/ is what HEAD holds;
// --allow-dirty overrides that.
//
// Two paks go in, both Icaro's own: its base (docs/base-content.md) and its
// engine pak (docs/design/intro-design-2026-12.md), which the build makes from
// the tracked files of base/ and writes to CLIENT_BASE_PAK and
// CLIENT_ENGINE_PAK. Neither is ever copied from the repository or the data
// folder.

import {
  Base_Build,
  BASE_PAK_PATH,
  Base_Progs,
} from "../../tools/base/build.js";
import {
  ENGINE_PAK_PATH,
  EnginePak_Build,
} from "../../tools/base/engine_pak.js";
import {
  LauncherArt_Build,
  LauncherArt_Paths,
} from "../../tools/base/launcher_art.js";

/**
 * The folder that holds what the site serves at its root: a file at
 * web/<path> lands at dist/<path> (Client_DistPath).
 */
export const CLIENT_WEB = "web/";

/** Files the build needs: the files the page loads, and web/static/llms.txt. */
export const CLIENT_FILES = [
  "web/index.html",
  "src/app/main.ts",
  "web/sw.js",
  "web/manifest.webmanifest",
  "LICENSE",
  // index.html links it (the play surface, for agents): a build without it fails
  "web/static/llms.txt",
];

/** Folders whose tracked files are copied whole or consumed by Vite. */
export const CLIENT_DIRS = ["src/", "web/static/"];

/**
 * The engine's entry point: its repository path, and the URL sw.js's SHELL
 * names it by before a build replaces it (web/index.html loads it as
 * ../src/app/main.ts, which the dev server serves at /src/app/main.ts).
 */
export const CLIENT_BUNDLE = "src/app/main.ts";

/** The .paks dist/ may hold, built here from base/, never copied. */
export const CLIENT_BASE_PAK = "static/" + BASE_PAK_PATH;
export const CLIENT_ENGINE_PAK = "static/" + ENGINE_PAK_PATH;
export const CLIENT_PAKS = [CLIENT_BASE_PAK, CLIENT_ENGINE_PAK];

/** What the paks are built from: their sources and their builders. */
export const CLIENT_PAK_DIRS = ["base/", "tools/base/"];

/**
 * The Content-Type _headers gives the paks. Cloudflare compresses a
 * response only when its type is on a fixed list, which has no
 * application/octet-stream; this is the list's type for opaque binary data.
 * The engine reads the bytes and ignores the type.
 */
export const CLIENT_PAK_TYPE = "application/x-protobuf";

/** Workers static assets refuse a file over 25 MiB. */
export const CLIENT_MAX_FILE_BYTES = 25 * 1024 * 1024;

// Folders that hold registered or commercial data, a player's CD rips, or
// LibreQuake, whose paks are over the asset size limit and are served from
// elsewhere (src/librequake.ts LQ_DOWNLOAD_BASE) (.gitignore, AGENTS.md "Game
// data"). Matched on any folder name in a path, in any case.
const DENIED_DIRS = new Set([
  "librequake",
  "hipnotic",
  "rogue",
  "rerelease",
  "id1",
  "mg1",
  "mg3",
  "dopa",
  "ctf",
  "music",
]);

const SECRET_FILE = /\.(pem|key|crt)$/i;
const ENV_FILE = /^(\.env(\..*)?|\.dev\.vars)$/;
const VITE_ASSET = /^assets\/[^/]+\.(js|js\.map|css|css\.map|wasm)$/;
const CACHE_NAME_RE = /(const CACHE_NAME = "icaro-v\d+)(";)/;

/** The path in dist/ (and on the site) of a selected repository file. */
export function Client_DistPath(path) {
  return path.startsWith(CLIENT_WEB) ? path.slice(CLIENT_WEB.length) : path;
}

/** Whether a repository path is on the allowlist (before the deny check). */
export function Client_Allowed(path) {
  if (CLIENT_FILES.includes(path)) return true;
  return CLIENT_DIRS.some((dir) => path.startsWith(dir));
}

/**
 * Why a path must never be deployed, or null if it may be. The allowlist
 * decides what is copied; this catches what should never have got onto it.
 */
export function Client_DenyReason(path) {
  if (path.length === 0 || path.startsWith("/") || path.includes("\\")) {
    return "not a relative repository path";
  }
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return "not a normalised path";
  }
  const name = parts[parts.length - 1];
  if (/\.pak$/i.test(name)) return "a pak (no game data is deployed)";
  for (const dir of parts.slice(0, -1)) {
    if (DENIED_DIRS.has(dir.toLowerCase())) {
      return "registered data or CD rips (" + dir + "/)";
    }
  }
  if (SECRET_FILE.test(name) || ENV_FILE.test(name)) {
    return "a key, certificate or env file";
  }
  if (parts.some((part) => part.startsWith("."))) return "a dotfile";
  return null;
}

/**
 * The files to deploy from git's list of tracked paths: { files, denied,
 * missing }. denied lists allowlisted paths that failed the deny check, with
 * the reason; missing lists CLIENT_FILES that git doesn't track. The build
 * goes ahead only when both are empty.
 */
export function Client_SelectFiles(tracked) {
  const files = [];
  const denied = [];
  for (const path of tracked) {
    if (Client_Allowed(path) === false) continue;
    const reason = Client_DenyReason(path);
    if (reason !== null) denied.push({ path, reason });
    else files.push(path);
  }
  files.sort();
  const missing = CLIENT_FILES.filter((path) => files.includes(path) === false);
  return { files, denied, missing };
}

/**
 * Paths found in dist/ that shouldn't be there: denied, or not among the
 * selected files. CLIENT_PAKS, by those exact paths, are the only exceptions to
 * the deny check. A count mismatch with no stray means a selected file is
 * missing, which the caller reports.
 */
export function Client_CheckDist(landed, files) {
  const selected = new Set(files);
  return landed.filter((path) =>
    selected.has(path) === false ||
    (CLIENT_PAKS.includes(path) === false && Client_DenyReason(path) !== null)
  );
}

// The tracked files under base/, as tools/base/sources.js Base_ReadSources
// returns them (so a stray file in a checkout can't get in)
async function baseSources(tracked, read) {
  const sources = new Map();
  for (const path of tracked) {
    if (path.startsWith("base/") === false) continue;
    const name = path.slice("base/".length);
    // as tools/base/sources.js Base_ReadSources
    if (name.split("/").some((part) => part.startsWith("."))) continue;
    sources.set(name, await read(path));
  }
  return sources;
}

/**
 * The base pak's bytes, built from the tracked files under base/ with the
 * committed progs.dat. read(path) resolves to a repository file's bytes.
 */
export async function Client_BasePak(tracked, read) {
  const sources = await baseSources(tracked, read);
  return Base_Build(sources, Base_Progs(sources));
}

/** The engine pak's bytes, built from the same tracked files. */
export async function Client_EnginePak(tracked, read) {
  return EnginePak_Build(await baseSources(tracked, read));
}

/**
 * The launcher's art, built from the same tracked files: each path in dist/
 * with its bytes.
 */
export async function Client_Art(tracked, read) {
  const sources = await baseSources(tracked, read);
  return LauncherArt_Paths().map((
    path,
  ) => [path, LauncherArt_Build(path, sources)]);
}

/**
 * Whether a selected file is consumed by Vite (or replaced by its output)
 * rather than copied raw into dist/.
 */
export function Client_IsBundleInput(path) {
  return path === CLIENT_BUNDLE || path === CLIENT_WEB + "index.html" ||
    path.startsWith("src/") || path.startsWith(CLIENT_WEB + "static/vendor/");
}

/** Whether a path emitted by Vite is allowed in dist/. */
export function Client_IsViteAsset(path) {
  if (Client_DenyReason(path) !== null) return false;
  return path === "index.html" || VITE_ASSET.test(path);
}

/** Node arguments to run the local Vite 8 production build. */
export function Client_ViteArgs() {
  return [
    "node_modules/vite/bin/vite.js",
    "build",
    "--config",
    "vite.config.ts",
  ];
}

/**
 * map with each source named by its repository path: the bundler writes paths
 * relative to mapURL, which name the build machine's folders when that is
 * outside the repository. Throws if a source isn't one of inputs (or Vite's
 * empty browser external stub), so nothing git doesn't track gets into the
 * bundle.
 */
export function Client_SourceMap(map, mapURL, rootURL, inputs) {
  const paths = new Map(
    inputs.map((path) => [new URL(path, rootURL).href, path]),
  );
  const threePrefix = new URL("node_modules/three/", rootURL).href;
  const sources = map.sources.map((source) => {
    if (
      source === "__vite-browser-external" ||
      source.endsWith("/__vite-browser-external")
    ) {
      return "__vite-browser-external";
    }
    const resolved = new URL(source, mapURL).href;
    const path = paths.get(resolved);
    if (path !== undefined) {
      return path;
    }
    if (resolved.startsWith(threePrefix)) {
      const rel = "node_modules/three/" + resolved.slice(threePrefix.length);
      if (Client_DenyReason(rel) === null) return rel;
    }
    throw new Error(
      "the bundle holds a file the build didn't select: " +
        source,
    );
  });
  return { ...map, sources };
}

/**
 * Paths under assets/ that a built index.html loads on startup (module scripts
 * and modulepreload links). Throws if none are found.
 */
export function Client_IndexAssets(indexHtml) {
  const assets = [];
  for (const m of indexHtml.matchAll(/<(script|link)\b([^>]*)>/gi)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    let match = null;
    if (tag === "script") {
      match = /\bsrc="(?:\.\/)?(assets\/[^"]+)"/i.exec(attrs);
    } else if (/\brel="modulepreload"/i.test(attrs)) {
      match = /\bhref="(?:\.\/)?(assets\/[^"]+)"/i.exec(attrs);
    }
    if (match !== null && assets.includes(match[1]) === false) {
      assets.push(match[1]);
    }
  }
  if (assets.length === 0) {
    throw new Error("built index.html loads no assets/ scripts");
  }
  return assets;
}

/** text with its one occurrence of find replaced. */
function replaceOnce(text, find, replacement, what) {
  const parts = text.split(find);
  if (parts.length !== 2) throw new Error(what);
  return parts.join(replacement);
}

/**
 * sw.js updated for a production build: replaces CLIENT_BUNDLE in SHELL with the
 * content-hashed entry/preload assets, and appends buildId to CACHE_NAME so
 * stale deploy caches are purged automatically on activate.
 */
export function Client_ServiceWorker(sw, assets, buildId) {
  if (Array.isArray(assets) === false || assets.length === 0) {
    throw new Error("sw.js needs at least one built asset to precache");
  }
  if (typeof buildId !== "string" || /^[a-z0-9_-]+$/i.test(buildId) === false) {
    throw new Error("invalid buildId: " + String(buildId));
  }
  const replacement = "\n" +
    assets.map((url) => '  "' + url + '",').join("\n") +
    "\n";
  const withShell = replaceOnce(
    sw,
    '\n  "' + CLIENT_BUNDLE + '",\n',
    replacement,
    "sw.js doesn't precache " + CLIENT_BUNDLE + " once",
  );
  if (CACHE_NAME_RE.test(withShell) === false) {
    throw new Error("sw.js has no CACHE_NAME declaration");
  }
  return withShell.replace(CACHE_NAME_RE, "$1-" + buildId + "$2");
}

/** Hex SHA-256 of bytes. */
export async function Client_Sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The headers file Workers static assets read from the assets folder. */
export const CLIENT_HEADERS_FILE = "_headers";

// Sources the page needs beyond its own origin: the Turnstile widget's script
// and iframe (src/turnstile.ts). connect-src stays open to any https: or wss:
// host because ?server= may name any lobby, and WebTransport connects over
// https:. Styles allow inline: index.html has a <style> block, and touch
// controls style their elements. 'wasm-unsafe-eval' lets the page compile
// WebAssembly (libopenmpt and zip.js); it doesn't allow eval() or new
// Function() for JavaScript.
const CSP_SCRIPT_HOSTS = ["https://challenges.cloudflare.com"];
const CSP_FRAME_HOSTS = ["https://challenges.cloudflare.com"];

/** The inline <script> bodies in an HTML page, as written. */
export function Client_InlineScripts(html) {
  const scripts = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(m[1])) continue;
    scripts.push(m[2]);
  }
  return scripts;
}

/** CSP source for a script body: 'sha256-<base64>'. */
export async function Client_ScriptHash(text) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return "'sha256-" + btoa(String.fromCharCode(...digest)) + "'";
}

/**
 * The _headers file for dist/: security headers on every response (with a
 * Content-Security-Policy whose script-src hashes any inline script in
 * indexHtml — none in the Vite production output), immutable caching for
 * content-hashed Vite bundles under /assets/*, and a compressible
 * Content-Type for the paks (CLIENT_PAK_TYPE).
 */
export async function Client_Headers(indexHtml) {
  const hashes = [];
  for (const script of Client_InlineScripts(indexHtml)) {
    hashes.push(await Client_ScriptHash(script));
  }
  const csp = [
    "default-src 'self'",
    ["script-src 'self' 'wasm-unsafe-eval'", ...CSP_SCRIPT_HOSTS, ...hashes]
      .join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self' https: wss:",
    ["frame-src", ...CSP_FRAME_HOSTS].join(" "),
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return [
    "# Generated by build.js: edit it there, not here",
    "/*",
    "  Content-Security-Policy: " + csp,
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  Cross-Origin-Opener-Policy: same-origin",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "  Strict-Transport-Security: max-age=31536000",
    "",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
    ...CLIENT_PAKS.flatMap((path) => [
      "/" + path,
      "  Content-Type: " + CLIENT_PAK_TYPE,
      "",
    ]),
  ].join("\n");
}

async function git(root, args) {
  const out = await new Deno.Command("git", {
    args,
    cwd: root,
    stderr: "inherit",
  })
    .output();
  if (out.success === false) {
    throw new Error("git " + args.join(" ") + " failed");
  }
  return new TextDecoder().decode(out.stdout);
}

function fail(message) {
  console.error("client-build: " + message);
  Deno.exit(1);
}

async function listDist(dist, prefix, out) {
  for await (const entry of Deno.readDir(new URL(prefix, dist))) {
    const path = prefix + entry.name;
    if (entry.isDirectory) await listDist(dist, path + "/", out);
    else out.push(path);
  }
  return out;
}

/** Throws if dist/ has a file over the asset limit; returns its size. */
async function checkSize(url, path) {
  const size = (await Deno.stat(url)).size;
  if (size > CLIENT_MAX_FILE_BYTES) {
    fail(path + " is " + size + " bytes, over the 25 MiB asset limit");
  }
  return size;
}

/**
 * Runs Vite 8 into dist/, verifies every emitted file is allowed, and checks
 * and normalizes every source map against inputs. Returns the sorted list of
 * Vite-emitted paths relative to dist/.
 */
async function bundle(root, dist, inputs) {
  const out = await new Deno.Command("node", {
    args: Client_ViteArgs(),
    cwd: root,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const stdout = new TextDecoder().decode(out.stdout);
  const stderr = new TextDecoder().decode(out.stderr);
  if (out.success === false) {
    fail("vite build failed:\n" + stdout + stderr);
  }

  const emitted = (await listDist(dist, "", [])).sort();
  const invalid = emitted.filter((path) => Client_IsViteAsset(path) === false);
  if (invalid.length > 0) {
    fail("vite emitted disallowed files: " + invalid.join(", "));
  }
  if (emitted.includes("index.html") === false) {
    fail("vite did not emit index.html");
  }

  for (const path of emitted) {
    if (path.endsWith(".map") === false) continue;
    const mapURL = new URL(path, dist);
    const map = Client_SourceMap(
      JSON.parse(await Deno.readTextFile(mapURL)),
      mapURL,
      root,
      inputs,
    );
    await Deno.writeTextFile(mapURL, JSON.stringify(map));
  }
  return emitted;
}

async function main() {
  const root = new URL("../../", import.meta.url);
  const dist = new URL("./dist/", import.meta.url);
  const allowDirty = Deno.args.includes("--allow-dirty");

  const tracked = (await git(root, ["ls-files", "-z"])).split("\0")
    .filter((path) => path.length > 0);
  const { files, denied, missing } = Client_SelectFiles(tracked);
  if (denied.length > 0) {
    fail(
      "refusing to deploy:\n" +
        denied.map((d) => "  " + d.path + ": " + d.reason).join("\n"),
    );
  }
  if (missing.length > 0) fail("not tracked by git: " + missing.join(", "));

  if (allowDirty === false) {
    const dirty = await git(root, [
      "status",
      "--porcelain",
      "--untracked-files=no",
      "--",
      ...CLIENT_FILES,
      ...CLIENT_DIRS,
      ...CLIENT_PAK_DIRS,
    ]);
    if (dirty.length > 0) {
      fail(
        "client files have uncommitted changes (commit them, or pass " +
          "--allow-dirty):\n" + dirty,
      );
    }
  }

  try {
    await Deno.remove(dist, { recursive: true });
  } catch (e) {
    if ((e instanceof Deno.errors.NotFound) === false) throw e;
  }

  // Run Vite first (emptyOutDir: true), then copy non-bundled static assets
  const bundleInputs = files.filter(Client_IsBundleInput);
  const viteFiles = await bundle(root, dist, bundleInputs);

  const copies = files.filter((path) => Client_IsBundleInput(path) === false);
  for (const path of copies) {
    const from = new URL(path, root);
    const to = new URL(Client_DistPath(path), dist);
    await Deno.mkdir(new URL(".", to), { recursive: true });
    try {
      await Deno.copyFile(from, to);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) fail(path + " is missing");
      throw e;
    }
  }

  // after Vite, which empties dist/
  const read = (path) => Deno.readFile(new URL(path, root));
  const pak = await Client_BasePak(tracked, read);
  const enginePak = await Client_EnginePak(tracked, read);
  const art = await Client_Art(tracked, read);
  for (
    const [path, bytes] of [
      [CLIENT_BASE_PAK, pak],
      [CLIENT_ENGINE_PAK, enginePak],
      ...art,
    ]
  ) {
    const url = new URL(path, dist);
    await Deno.mkdir(new URL(".", url), { recursive: true });
    await Deno.writeFile(url, bytes);
  }

  const page = await Deno.readTextFile(new URL("index.html", dist));
  if (/<script\s+type="importmap"/i.test(page)) {
    fail("built index.html still contains an import map");
  }
  const indexAssets = Client_IndexAssets(page);
  for (const asset of indexAssets) {
    if (viteFiles.includes(asset) === false) {
      fail("built index.html references missing asset: " + asset);
    }
  }
  const hostTickAssets = viteFiles.filter((path) =>
    /^assets\/host_tick_worker-.*\.js$/.test(path)
  );
  if (hostTickAssets.length === 0) {
    fail("vite did not emit host_tick_worker asset");
  }
  const trackerWorkletAssets = viteFiles.filter((path) =>
    /^assets\/bgm_tracker_worklet-.*\.js$/.test(path)
  );
  if (trackerWorkletAssets.length === 0) {
    fail("vite did not emit bgm_tracker_worklet asset");
  }
  // the underwater sound filter, so it also works offline
  const waterfxWorkletAssets = viteFiles.filter((path) =>
    /^assets\/snd_waterfx_worklet-.*\.js$/.test(path)
  );
  const precacheAssets = [
    ...indexAssets,
    ...hostTickAssets,
    ...trackerWorkletAssets,
    ...waterfxWorkletAssets,
  ];
  const buildId = (await Client_Sha256(
    new TextEncoder().encode(page + "\n" + viteFiles.join("\n")),
  )).slice(0, 12);

  const swURL = new URL("sw.js", dist);
  await Deno.writeTextFile(
    swURL,
    Client_ServiceWorker(
      await Deno.readTextFile(swURL),
      precacheAssets,
      buildId,
    ),
  );
  await Deno.writeTextFile(
    new URL(CLIENT_HEADERS_FILE, dist),
    await Client_Headers(page),
  );

  // Check what actually landed in dist/, not just what was meant to
  const expected = [
    ...copies.map(Client_DistPath),
    ...viteFiles,
    CLIENT_HEADERS_FILE,
    ...CLIENT_PAKS,
    ...LauncherArt_Paths(),
  ];
  const landed = (await listDist(dist, "", [])).sort();
  const strays = Client_CheckDist(landed, expected);
  if (strays.length > 0 || landed.length !== expected.length) {
    fail("dist/ doesn't match the allowlist: " + strays.join(", "));
  }

  let bytes = 0;
  for (const path of landed) {
    bytes += await checkSize(new URL(path, dist), path);
  }
  console.log(
    "client-build: " + landed.length + " files, " +
      (bytes / (1024 * 1024)).toFixed(1) +
      " MiB in cloudflare/client/dist/ (build " + buildId + "), " +
      CLIENT_BASE_PAK + " " + pak.byteLength + " bytes, " +
      CLIENT_ENGINE_PAK + " " + enginePak.byteLength + " bytes",
  );
}

if (import.meta.main) await main();
