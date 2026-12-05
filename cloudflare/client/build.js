// Builds dist/ for the icaro-client Worker (README.md): the browser client's
// files from an allowlist, never the working tree as a whole. Vite 8
// (Rolldown) bundles src/ (the entry src/app/main.ts and its Workers) and
// web/static/vendor/ into content-hashed assets under dist/assets/ and strips
// the dev-only import map from dist/index.html. The rest of web/ is copied to
// dist/ as it is laid out there (web/sw.js to dist/sw.js).
//
//   deno task client-build [--allow-dirty]
//   deno task client-build-game <game> [--allow-dirty]
//
// Only files git tracks are copied or allowed into the bundle's source maps,
// so gitignored data (paks, CD rips, certs) can't get in, and every file that
// lands in dist/ goes through a deny check as a second guard, as
// tools/check_container_image.sh does for the room image. The build refuses to
// run while a client file has uncommitted changes, so dist/ is what HEAD holds;
// --allow-dirty overrides that.
//
// Two paks always go in, both Icaro's own: its base (docs/base-content.md) and
// its engine pak (docs/design/intro-design-2026-12.md), which the build makes
// from the tracked files of base/ and writes to CLIENT_BASE_PAK and
// CLIENT_ENGINE_PAK. Neither is ever copied from the repository or the data
// folder.
//
// --game <game> (client-build-game) also ships a fork's own game directory
// (GAMEDEV.md): the paks of <data>/icaro/<game>/, the one thing ever copied
// from the data folder, to static/icaro/<game>/pakN.pak (Client_GamePakPath),
// and names the game in dist/index.html so the page plays it by default
// (Client_GamePage). Client_GameDenyReason refuses the names of id's,
// commercial and LibreQuake's folders and the reserved ones; Client_GamePaks
// takes only pak0.pak, pak1.pak, ... in order, never a symlink; and
// Client_CommercialMatches refuses a pak holding a file of id's or commercial
// data found in the same data folder (CLIENT_COMMERCIAL_DIRS). Loose files in
// the game directory don't ship.

import { COM_GameDirIsValid } from "../../src/platform/sys.ts";
import { URLCFG_MISSION_PACKS } from "../../src/platform/browser/url_config.ts";
import { DataDir_Get } from "../../server/data_dir.ts";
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

// The data folder names the build guards against, one row each (.gitignore,
// AGENTS.md "Game data"). Every one is refused as a folder anywhere in a
// deployed path (Client_DenyReason) and as a game directory's name
// (Client_GameDenyReason), in any case. commercial marks id's or other
// commercial data, whose paks a game's may not repeat a file of
// (Client_CommercialMatches); LibreQuake isn't commercial (its licences let a
// game ship its files) but its paks are over the asset size limit and are
// served from elsewhere (src/librequake.ts LQ_DOWNLOAD_BASE), and music/ holds
// a player's CD rips.
const DATA_DIRS = Object.freeze([
  { name: "id1", commercial: true },
  { name: "hipnotic", commercial: true },
  { name: "rogue", commercial: true },
  { name: "rerelease", commercial: true },
  { name: "mg1", commercial: true },
  { name: "mg3", commercial: true },
  { name: "dopa", commercial: true },
  { name: "ctf", commercial: true },
  { name: "librequake", commercial: false },
  { name: "music", commercial: false },
]);
const DENIED_DIRS = new Set(DATA_DIRS.map((row) => row.name));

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
 * selected files. paks (CLIENT_PAKS, and a game's Client_GamePakPath paths),
 * by those exact paths, are the only exceptions to the deny check. A count
 * mismatch with no stray means a selected file is missing, which the caller
 * reports.
 */
export function Client_CheckDist(landed, files, paks = CLIENT_PAKS) {
  const selected = new Set(files);
  return landed.filter((path) =>
    selected.has(path) === false ||
    (paks.includes(path) === false && Client_DenyReason(path) !== null)
  );
}

/**
 * The game named by --game <game> in args (the build's command line), or null
 * without --game. Throws if --game isn't followed by a name.
 */
export function Client_GameArg(args) {
  const at = args.indexOf("--game");
  if (at === -1) return null;
  const game = args[at + 1];
  if (game === undefined || game.startsWith("--")) {
    throw new Error("--game needs a game directory's name");
  }
  return game;
}

/** Where a game directory's paks go in dist/, beside Icaro's base. */
export const CLIENT_GAME_ROOT = "static/icaro/";

/** The path in dist/ (and on the site) of a game's pak number index. */
export function Client_GamePakPath(game, index) {
  return CLIENT_GAME_ROOT + game + "/pak" + index + ".pak";
}

/**
 * Why game can't be deployed as a game directory, or null if it may be: a
 * name the engine takes as a game directory (COM_GameDirIsValid, which also
 * refuses the reserved ones), and none of DATA_DIRS or the mission packs'
 * ?game= reads as a flag (URLCFG_MISSION_PACKS), in any case.
 */
export function Client_GameDenyReason(game) {
  if (COM_GameDirIsValid(game) === false) {
    return "not a game directory name (1 to 32 letters, digits, _ and -, " +
      "not a reserved one)";
  }
  const lower = game.toLowerCase();
  if (DENIED_DIRS.has(lower)) {
    return "registered data or CD rips (" + game + ")";
  }
  if (URLCFG_MISSION_PACKS.includes(lower)) {
    return "a mission pack's name (" + game + ")";
  }
  return null;
}

/**
 * The paks to ship from a game directory's listing, entries as Deno.readDir
 * gives them ({ name, isFile, isDirectory, isSymlink }): { paks, skipped,
 * error }. paks are the names of pak0.pak, pak1.pak, ... in order (in any
 * case, as COM_AddPakSequence tries both), skipped what else is there, which
 * doesn't ship. error is set for a symlink, a missing pak0.pak, or a pak that
 * would never load because one before it is missing.
 */
export function Client_GamePaks(entries) {
  const byIndex = new Map();
  const skipped = [];
  for (const entry of entries) {
    if (entry.isSymlink === true) {
      return { paks: [], skipped, error: entry.name + " is a symlink" };
    }
    const m = /^pak(0|[1-9][0-9]*)\.pak$/i.exec(entry.name);
    if (m === null || entry.isFile !== true) {
      skipped.push(entry.name);
      continue;
    }
    const index = Number(m[1]);
    if (byIndex.has(index)) {
      return {
        paks: [],
        skipped,
        error: "two paks numbered " + index + ": " + byIndex.get(index) +
          " and " + entry.name,
      };
    }
    byIndex.set(index, entry.name);
  }
  const paks = [];
  while (byIndex.has(paks.length)) paks.push(byIndex.get(paks.length));
  if (paks.length === 0) {
    return { paks, skipped, error: "no pak0.pak" };
  }
  if (byIndex.size !== paks.length) {
    const stray = [...byIndex.values()].filter((n) =>
      paks.includes(n) === false
    );
    return {
      paks: [],
      skipped,
      error: stray.join(", ") + " would never load: pak" + paks.length +
        ".pak is missing",
    };
  }
  skipped.sort();
  return { paks, skipped, error: null };
}

const PAK_HEADER_BYTES = 12;
const PAK_ENTRY_BYTES = 64;
const PAK_NAME_BYTES = 56;

/** Whether header (a pak's first 12 bytes, or more) starts with "PACK". */
export function Client_IsPak(header) {
  return header.byteLength >= PAK_HEADER_BYTES &&
    String.fromCharCode(header[0], header[1], header[2], header[3]) === "PACK";
}

/**
 * A pak's directory from its 12-byte header, the directory's bytes (null to
 * get only where it is) and the file's size: { dirofs, dirlen, entries }, each
 * entry { name, offset, size }. Throws on anything that isn't a pak whose
 * entries all lie inside the file.
 */
export function Client_PakDirectory(header, dir, fileSize) {
  if (Client_IsPak(header) === false) throw new Error("not a pak");
  const view = new DataView(header.buffer, header.byteOffset, 12);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);
  if (
    dirofs < PAK_HEADER_BYTES || dirlen < 0 || dirlen % PAK_ENTRY_BYTES !== 0 ||
    dirofs + dirlen > fileSize
  ) {
    throw new Error("not a pak (bad directory)");
  }
  if (dir === null) return { dirofs, dirlen, entries: [] };
  const dv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const entries = [];
  for (let pos = 0; pos + PAK_ENTRY_BYTES <= dirlen; pos += PAK_ENTRY_BYTES) {
    let name = "";
    for (let i = 0; i < PAK_NAME_BYTES && dir[pos + i] !== 0; i++) {
      name += String.fromCharCode(dir[pos + i]);
    }
    const offset = dv.getInt32(pos + PAK_NAME_BYTES, true);
    const size = dv.getInt32(pos + PAK_NAME_BYTES + 4, true);
    if (offset < 0 || size < 0 || offset + size > fileSize) {
      throw new Error("not a pak (" + name + " lies outside it)");
    }
    entries.push({ name, offset, size });
  }
  return { dirofs, dirlen, entries };
}

/** The directory of a pak held whole in bytes (Client_PakDirectory). */
export function Client_PakEntries(bytes) {
  const { dirofs, dirlen } = Client_PakDirectory(bytes, null, bytes.byteLength);
  return Client_PakDirectory(
    bytes,
    bytes.subarray(dirofs, dirofs + dirlen),
    bytes.byteLength,
  ).entries;
}

/**
 * The folders under the data folder whose paks hold id's or other commercial
 * data (DATA_DIRS rows marked commercial): a game's paks may not repeat a file
 * of theirs (Client_CommercialMatches).
 */
export const CLIENT_COMMERCIAL_DIRS = Object.freeze(
  DATA_DIRS.filter((row) => row.commercial).map((row) => row.name),
);

/**
 * Files smaller than this aren't compared: a few bytes of config could match
 * by chance.
 */
export const CLIENT_MATCH_MIN_BYTES = 1024;

/**
 * Where a game's paks repeat a file of id's or commercial data: a list of
 * "<game pak>: <entry> is <commercial pak>: <entry>". game is [{ path, bytes
 * }]; commercial is [{ path, entries, read(entry) }] with read resolving to an
 * entry's bytes (the paks found under CLIENT_COMMERCIAL_DIRS); own holds the
 * bytes of Icaro's own paks, whose files a game may repeat. Files are matched
 * by size, then SHA-256, whatever their names.
 */
export async function Client_CommercialMatches(game, commercial, own) {
  const bySize = new Map();
  for (const pak of commercial) {
    for (const entry of pak.entries) {
      if (entry.size < CLIENT_MATCH_MIN_BYTES) continue;
      const list = bySize.get(entry.size);
      if (list === undefined) bySize.set(entry.size, [{ pak, entry }]);
      else list.push({ pak, entry });
    }
  }
  const owned = new Set();
  for (const bytes of own) {
    for (const entry of Client_PakEntries(bytes)) {
      if (bySize.has(entry.size) === false) continue;
      owned.add(
        await Client_Sha256(
          bytes.subarray(entry.offset, entry.offset + entry.size),
        ),
      );
    }
  }
  const hashes = new Map();
  const matches = [];
  for (const { path, bytes } of game) {
    for (const entry of Client_PakEntries(bytes)) {
      const candidates = bySize.get(entry.size);
      if (candidates === undefined) continue;
      const hash = await Client_Sha256(
        bytes.subarray(entry.offset, entry.offset + entry.size),
      );
      if (owned.has(hash)) continue;
      for (const c of candidates) {
        const key = c.pak.path + "\0" + c.entry.offset;
        let theirs = hashes.get(key);
        if (theirs === undefined) {
          theirs = await Client_Sha256(await c.pak.read(c.entry));
          hashes.set(key, theirs);
        }
        if (theirs === hash) {
          matches.push(
            path + ": " + entry.name + " is " + c.pak.path + ": " +
              c.entry.name,
          );
          break;
        }
      }
    }
  }
  return matches;
}

/**
 * The built index.html naming game as the one the page plays when its URL
 * names no content (src/platform/browser/url_config.ts
 * URLCfg_DefaultGameSearch). game must have passed Client_GameDenyReason, so
 * it needs no escaping.
 */
export function Client_GamePage(page, game) {
  if (Client_GameDenyReason(game) !== null) {
    throw new Error("not a deployable game: " + String(game));
  }
  return replaceOnce(
    page,
    "</head>",
    '<meta name="' + CLIENT_GAME_META + '" content="' + game + '">\n</head>',
    "index.html has no single </head>",
  );
}

/** The <meta> name the page reads its game from (src/app/main.ts). */
export const CLIENT_GAME_META = "icaro-game";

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
 * The Workers and worklets Vite emits beside the page's own assets, which the
 * service worker precaches so they also work offline: the hidden-tab host
 * tick, the tracker music and the underwater sound filter. Each is loaded by
 * URL at run time, so the build fails if one is missing rather than ship a
 * client that silently loses it offline.
 */
export const CLIENT_WORKER_ASSETS = Object.freeze([
  "host_tick_worker",
  "bgm_tracker_worklet",
  "snd_waterfx_worklet",
]);

/**
 * The emitted files of CLIENT_WORKER_ASSETS among viteFiles (paths in dist/):
 * { assets, missing }, missing the names Vite emitted nothing for.
 */
export function Client_WorkerAssets(viteFiles) {
  const assets = [];
  const missing = [];
  for (const name of CLIENT_WORKER_ASSETS) {
    const prefix = "assets/" + name + "-";
    const found = viteFiles.filter((path) =>
      path.startsWith(prefix) && path.endsWith(".js") &&
      path.includes("/", prefix.length) === false
    );
    if (found.length === 0) missing.push(name);
    assets.push(...found);
  }
  return { assets, missing };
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

// sw.js's list of a game's paks, empty until a build fills it
const GAME_PAKS_DECL = "const GAME_PAKS = [];";

/** text with its one occurrence of find replaced. */
function replaceOnce(text, find, replacement, what) {
  const parts = text.split(find);
  if (parts.length !== 2) throw new Error(what);
  return parts.join(replacement);
}

/**
 * sw.js updated for a production build: replaces CLIENT_BUNDLE in SHELL with the
 * content-hashed entry/preload assets, appends buildId to CACHE_NAME so
 * stale deploy caches are purged automatically on activate, and lists a
 * game's paks (gamePaks, Client_GamePakPath paths) in GAME_PAKS, which the
 * worker keeps as it does Icaro's own.
 */
export function Client_ServiceWorker(sw, assets, buildId, gamePaks = []) {
  if (gamePaks.length > 0) {
    if (
      gamePaks.some((path) =>
        /^static\/icaro\/[A-Za-z0-9_-]+\/pak[0-9]+\.pak$/.test(path) === false
      )
    ) {
      throw new Error("not a game pak path: " + gamePaks.join(", "));
    }
    sw = replaceOnce(
      sw,
      GAME_PAKS_DECL,
      "const GAME_PAKS = [" +
        gamePaks.map((path) => '"' + path + '"').join(", ") + "];",
      "sw.js doesn't declare an empty GAME_PAKS once",
    );
  }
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
 * Content-Type for the paks (CLIENT_PAK_TYPE): paks, CLIENT_PAKS and a game's.
 */
export async function Client_Headers(indexHtml, paks = CLIENT_PAKS) {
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
    ...paks.flatMap((path) => [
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

// length bytes of file from offset
async function readAt(file, offset, length) {
  const out = new Uint8Array(length);
  await file.seek(offset, Deno.SeekMode.Start);
  let pos = 0;
  while (pos < length) {
    const n = await file.read(out.subarray(pos));
    if (n === null) throw new Error("short read");
    pos += n;
  }
  return out;
}

// The .pak files under dir, two folders deep (rerelease/<add-on>/). Symlinks
// are followed: id's data linked into the data folder is still id's data.
async function findPaks(dir, depth, out) {
  let entries;
  try {
    entries = await Array.fromAsync(Deno.readDir(dir));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return out;
    throw e;
  }
  for (const entry of entries) {
    const path = dir + "/" + entry.name;
    let info = entry;
    if (entry.isSymlink) {
      try {
        info = await Deno.stat(path);
      } catch {
        continue; // a broken link
      }
    }
    if (info.isDirectory && depth < 2) await findPaks(path, depth + 1, out);
    else if (info.isFile && /\.pak$/i.test(entry.name)) out.push(path);
  }
  return out;
}

// The paks of id's and commercial data in the data folder, for
// Client_CommercialMatches: only their directories are read, and an entry's
// bytes when a game's file has its size. Close each one's file after use.
async function commercialPaks(dataDir) {
  const paths = [];
  // the folders in any case (ID1/ on a case-sensitive disk)
  let names = [];
  try {
    names = (await Array.fromAsync(Deno.readDir(dataDir))).map((e) => e.name);
  } catch (e) {
    if ((e instanceof Deno.errors.NotFound) === false) throw e;
  }
  for (const name of names) {
    if (CLIENT_COMMERCIAL_DIRS.includes(name.toLowerCase())) {
      await findPaks(dataDir + name, 0, paths);
    }
  }
  // Only a file without a pak's magic is passed over. Any other failure (a
  // short read, a bad directory, a permissions error) stops the build: a pak
  // that isn't read can't be compared, so the check would pass it
  const paks = [];
  try {
    for (const path of paths) {
      const pak = await commercialPak(path);
      if (pak !== null) paks.push(pak);
    }
  } catch (e) {
    for (const pak of paks) pak.file.close();
    throw e;
  }
  return paks;
}

// One commercial pak opened for Client_CommercialMatches, or null for a file
// that isn't a pak at all (no "PACK" magic). Throws, naming path, on anything
// else that stops it being read.
async function commercialPak(path) {
  let file = null;
  try {
    file = await Deno.open(path);
    const size = (await file.stat()).size;
    if (size < PAK_HEADER_BYTES) {
      file.close();
      return null;
    }
    const header = await readAt(file, 0, PAK_HEADER_BYTES);
    if (Client_IsPak(header) === false) {
      file.close();
      return null;
    }
    const { dirofs, dirlen } = Client_PakDirectory(header, null, size);
    const { entries } = Client_PakDirectory(
      header,
      await readAt(file, dirofs, dirlen),
      size,
    );
    return {
      path,
      entries,
      read: (entry) => readAt(file, entry.offset, entry.size),
      file,
    };
  } catch (e) {
    if (file !== null) file.close();
    throw new Error(
      "can't read " + path + " to compare a game's paks with it: " +
        (e instanceof Error ? e.message : String(e)),
    );
  }
}

/**
 * A game directory's paks from <dataDir>/icaro/<game>/ (dataDir ending in
 * "/"), checked: the name (Client_GameDenyReason), the listing
 * (Client_GamePaks), no symlink on the way, each a pak under the asset limit,
 * and none repeating a file of id's or commercial data in the same data folder
 * (Client_CommercialMatches; own are Icaro's own paks). Resolves to { paks,
 * skipped, compared }: paks [{ path, from, bytes }] with path in dist/,
 * skipped the names left out, compared how many commercial paks were read.
 * Throws on a problem. Needs --allow-read for the data folder.
 */
export async function Client_ReadGame(dataDir, game, own) {
  const reason = Client_GameDenyReason(game);
  if (reason !== null) {
    throw new Error(
      "won't deploy game " + JSON.stringify(game) + ": " + reason,
    );
  }
  const icaroDir = dataDir + "icaro";
  const gameDir = icaroDir + "/" + game;
  for (const dir of [icaroDir, gameDir]) {
    let info;
    try {
      info = await Deno.lstat(dir);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) {
        throw new Error(dir + "/ doesn't exist");
      }
      throw e;
    }
    if (info.isSymlink) {
      throw new Error(
        dir + " is a symlink: a game's paks must be in its own folder",
      );
    }
    if (info.isDirectory === false) throw new Error(dir + " is not a folder");
  }

  const { paks: names, skipped, error } = Client_GamePaks(
    await Array.fromAsync(Deno.readDir(gameDir)),
  );
  if (error !== null) throw new Error(gameDir + "/: " + error);

  const paks = [];
  for (let i = 0; i < names.length; i++) {
    const from = gameDir + "/" + names[i];
    const info = await Deno.lstat(from);
    if (info.isFile === false) throw new Error(from + " is not a file");
    if (info.size > CLIENT_MAX_FILE_BYTES) {
      throw new Error(
        from + " is " + info.size + " bytes, over the 25 MiB asset limit: " +
          "split it into more paks",
      );
    }
    const bytes = await Deno.readFile(from);
    try {
      Client_PakEntries(bytes);
    } catch (e) {
      throw new Error(from + ": " + e.message);
    }
    paks.push({ path: Client_GamePakPath(game, i), from, bytes });
  }

  const commercial = await commercialPaks(dataDir);
  try {
    const matches = await Client_CommercialMatches(
      paks.map((p) => ({ path: p.from, bytes: p.bytes })),
      commercial,
      own,
    );
    if (matches.length > 0) {
      throw new Error(
        "refusing to deploy files of id's or commercial data:\n" +
          matches.map((m) => "  " + m).join("\n"),
      );
    }
  } finally {
    for (const pak of commercial) pak.file.close();
  }
  return { paks, skipped, compared: commercial.length };
}

// Client_ReadGame for the build: reports what it left out and compared, and
// exits on a problem
async function readGame(dataDir, game, own) {
  let result;
  try {
    result = await Client_ReadGame(dataDir, game, own);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
  const { paks, skipped, compared } = result;
  if (skipped.length > 0) {
    console.log(
      "client-build: not shipped (only " + dataDir + "icaro/" + game +
        "/'s paks are): " + skipped.join(", "),
    );
  }
  console.log(
    "client-build: game " + game + ": " + paks.length + " pak(s), compared " +
      "with " + compared + " pak(s) of id's and commercial data in " +
      dataDir + (compared === 0 ? " (none found)" : ""),
  );
  return paks;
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

  const read = (path) => Deno.readFile(new URL(path, root));
  const pak = await Client_BasePak(tracked, read);
  const enginePak = await Client_EnginePak(tracked, read);
  const art = await Client_Art(tracked, read);

  // a game directory's paks, checked before dist/ is touched
  let game = null;
  let gamePaks = [];
  game = Client_GameArg(Deno.args);
  if (game !== null) {
    gamePaks = await readGame(DataDir_Get(), game, [pak, enginePak]);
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
  for (
    const [path, bytes] of [
      [CLIENT_BASE_PAK, pak],
      [CLIENT_ENGINE_PAK, enginePak],
      ...art,
      ...gamePaks.map((p) => [p.path, p.bytes]),
    ]
  ) {
    const url = new URL(path, dist);
    await Deno.mkdir(new URL(".", url), { recursive: true });
    await Deno.writeFile(url, bytes);
  }
  const paks = [...CLIENT_PAKS, ...gamePaks.map((p) => p.path)];

  const pageURL = new URL("index.html", dist);
  if (game !== null) {
    await Deno.writeTextFile(
      pageURL,
      Client_GamePage(await Deno.readTextFile(pageURL), game),
    );
  }
  const page = await Deno.readTextFile(pageURL);
  if (/<script\s+type="importmap"/i.test(page)) {
    fail("built index.html still contains an import map");
  }
  const indexAssets = Client_IndexAssets(page);
  for (const asset of indexAssets) {
    if (viteFiles.includes(asset) === false) {
      fail("built index.html references missing asset: " + asset);
    }
  }
  const workers = Client_WorkerAssets(viteFiles);
  if (workers.missing.length > 0) {
    fail("vite did not emit " + workers.missing.join(", ") + " asset");
  }
  const precacheAssets = [...indexAssets, ...workers.assets];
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
      gamePaks.map((p) => p.path),
    ),
  );
  await Deno.writeTextFile(
    new URL(CLIENT_HEADERS_FILE, dist),
    await Client_Headers(page, paks),
  );

  // Check what actually landed in dist/, not just what was meant to
  const expected = [
    ...copies.map(Client_DistPath),
    ...viteFiles,
    CLIENT_HEADERS_FILE,
    ...paks,
    ...LauncherArt_Paths(),
  ];
  const landed = (await listDist(dist, "", [])).sort();
  const strays = Client_CheckDist(landed, expected, paks);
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
  for (const p of gamePaks) {
    console.log(
      "client-build: " + p.path + " " + p.bytes.byteLength + " bytes, sha256 " +
        (await Client_Sha256(p.bytes)) + ", from " + p.from,
    );
  }
}

if (import.meta.main) await main();
