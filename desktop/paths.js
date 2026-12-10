// Pure request-path policy shared by the Electron desktop host
// (desktop/files.js, desktop/store.js) and the Vite dev and preview servers
// (vite.config.ts): which request paths are safe, which files a Quake folder
// may serve, byte ranges, and symlink containment. No file or network access.

import { sep } from "node:path";

/** A Quake folder serves only these extensions, whatever folder -basedir names. */
const GAME_FILE = new RegExp(
  "\\.(pak|bsp|lit|vis|ent|mdl|spr|wav|ogg|mp3|dat|cfg|rc|lmp|wad|tga|png|" +
    "jpg|loc|way|nav|txt|json|dem|mod|s3m|xm|it|umx)$|(^|/)pak\\.lst$",
  "i",
);

/**
 * The file a game directory's URL answers with the listing of its loose files
 * (src/core/pak/pak_format.ts LOOSE_LISTING_FILE, which desktop_test.js checks
 * this matches).
 */
export const DESKTOP_LOOSE_LISTING = "icaro-files.json";

/**
 * The game directory, relative to static/ and ending in "/" ("" for id1's
 * static/), whose listing a request path (a Desktop_SafePath result) asks
 * for, or null when it doesn't name DESKTOP_LOOSE_LISTING.
 */
export function Desktop_ListingDir(path) {
  if (path === "static/" + DESKTOP_LOOSE_LISTING) return "";
  if (
    path.startsWith("static/") === false ||
    path.endsWith("/" + DESKTOP_LOOSE_LISTING) === false
  ) {
    return null;
  }
  return path.slice("static/".length, -DESKTOP_LOOSE_LISTING.length);
}

/** Whether a relative path under static/ has an allowed Quake game extension. */
export function Desktop_IsAllowedGameFile(relPath) {
  return GAME_FILE.test(relPath);
}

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
  if (path.startsWith("/") === false) return null;
  const parts = path.slice(1).split("/");
  for (const part of parts) {
    if (part === "" || part.startsWith(".") || /[\\:\0]/.test(part)) {
      return null;
    }
  }
  return parts.join("/");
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

/** Whether realFile is realRoot or inside it (both already realpath'd). */
export function Desktop_IsPathWithinRoot(realFile, realRoot) {
  const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  return realFile === realRoot || realFile.startsWith(prefix);
}
