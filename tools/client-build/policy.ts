// What the client build may deploy (build.ts). Only files git tracks are
// copied or allowed into the bundle's source maps, so gitignored data (paks,
// CD rips, certs) can't get in, and every file that lands in dist/ goes
// through a deny check as a second guard.

import { BASE_PAK_PATH } from "../../content/base/gen/build.js";
import { ENGINE_PAK_PATH } from "../../content/base/gen/engine_pak.js";
import { LOOSE_LISTING_FILE } from "../../src/fs/pak_format.ts";

/**
 * The folder that holds what the site serves at its root: a file at
 * apps/web/<path> lands at dist/<path> (Client_DistPath).
 */
export const CLIENT_WEB = "apps/web/";

/** Files the build needs: the files the page loads, and apps/web/static/llms.txt. */
export const CLIENT_FILES = [
  "apps/web/index.html",
  "apps/web/src/main.ts",
  "apps/web/sw.js",
  "apps/web/manifest.webmanifest",
  // the launcher links it, and sw.js keeps it for offline
  "apps/web/privacy/index.html",
  "LICENSE",
  // index.html links it (the play surface, for agents): a build without it fails
  "apps/web/static/llms.txt",
];

/** Folders whose tracked files are copied whole or consumed by Vite. */
export const CLIENT_DIRS = [
  "src/",
  "apps/web/src/",
  "apps/web/static/",
  "apps/headless/agent/",
  "vendor/",
];

/** The .paks dist/ may hold, built here from content/base/, never copied. */
export const CLIENT_BASE_PAK = "static/" + BASE_PAK_PATH;
export const CLIENT_ENGINE_PAK = "static/" + ENGINE_PAK_PATH;
export const CLIENT_PAKS = [CLIENT_BASE_PAK, CLIENT_ENGINE_PAK];

/** The listing of loose files beside a pak (a path in dist/). */
export function Client_ListingPath(pak: string): string {
  return pak.slice(0, pak.lastIndexOf("/") + 1) + LOOSE_LISTING_FILE;
}

/** What it holds: no loose files ship, so the engine asks for none
 * (src/fs/virtual_fs.ts). */
export const CLIENT_EMPTY_LISTING = '{"files":[]}\n';

/** What the paks are built from: their sources and their builders. */
export const CLIENT_PAK_DIRS = ["content/base/", "tools/formats/"];

/** Workers static assets refuse a file over 25 MiB. */
export const CLIENT_MAX_FILE_BYTES = 25 * 1024 * 1024;

/** The per-file limit of the host a build is for. */
export interface FileLimit {
  readonly bytes: number;
  readonly host: string;
}

export const CLIENT_CLOUDFLARE_LIMIT: FileLimit = Object.freeze({
  bytes: CLIENT_MAX_FILE_BYTES,
  host: "Cloudflare Workers",
});

/** "25 MiB Cloudflare Workers file limit", for an error message. */
export function Client_LimitText(limit: FileLimit): string {
  const { bytes } = limit;
  const size = bytes % 1048576 === 0 ?
    bytes / 1048576 + " MiB" :
    bytes % 1e6 === 0 ?
    bytes / 1e6 + " MB" :
    bytes + " bytes";
  return size + " " + limit.host + " file limit";
}

// The data folder names the build guards against, one row each (.gitignore,
// AGENTS.md "Game data"). Every one is refused as a folder anywhere in a
// deployed path (Client_DenyReason) and as a game directory's name
// (Client_GameDenyReason), in any case. commercial marks id's or other
// commercial data, whose paks a game's may not repeat a file of
// (Client_CommercialMatches); LibreQuake isn't commercial (its licences let a
// game ship its files) but its paks are over the asset size limit and are
// served from elsewhere (src/platform/librequake_release.ts LQ_DOWNLOAD_BASE),
// and music/ holds a player's CD rips.
export const CLIENT_DATA_DIRS = Object.freeze([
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
const DENIED_DIRS = new Set(CLIENT_DATA_DIRS.map((row) => row.name));

const SECRET_FILE = /\.(pem|key|crt)$/i;
const ENV_FILE = /^(\.env(\..*)?|\.dev\.vars)$/;

/** The path in dist/ (and on the site) of a selected repository file. */
export function Client_DistPath(path: string): string {
  return path.startsWith(CLIENT_WEB) ? path.slice(CLIENT_WEB.length) : path;
}

/** Whether a repository path is on the allowlist (before the deny check). */
export function Client_Allowed(path: string): boolean {
  if (CLIENT_FILES.includes(path)) return true;
  return CLIENT_DIRS.some((dir) => path.startsWith(dir));
}

/**
 * Why a path must never be deployed, or null if it may be. The allowlist
 * decides what is copied; this catches what should never have got onto it.
 */
export function Client_DenyReason(path: string): string | null {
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

/** The build goes ahead only when denied and missing are empty. */
export interface SelectedFiles {
  /** the files to deploy */
  files: string[];
  /** allowlisted paths that failed the deny check */
  denied: { path: string; reason: string }[];
  /** the CLIENT_FILES that git doesn't track */
  missing: string[];
}

/** The files to deploy from git's list of tracked paths. */
export function Client_SelectFiles(tracked: string[]): SelectedFiles {
  const files: string[] = [];
  const denied: SelectedFiles["denied"] = [];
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
export function Client_CheckDist(
  landed: string[],
  files: string[],
  paks = CLIENT_PAKS,
): string[] {
  const selected = new Set(files);
  return landed.filter((path) =>
    selected.has(path) === false ||
    (paks.includes(path) === false && Client_DenyReason(path) !== null)
  );
}
