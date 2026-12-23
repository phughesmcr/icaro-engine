// Origin: Icaro
//
// Request paths and loose-file listings for the Vite dev and preview servers
// (vite.config.ts). The Electron host used to share this policy; it is archived
// on archive/desktop-electron. No network access.

import { readdir, stat } from "node:fs/promises";

/** A Quake folder serves only these extensions, whatever folder it is. */
const GAME_FILE = new RegExp(
  "\\.(pak|bsp|lit|vis|ent|mdl|spr|wav|ogg|opus|mp3|flac|dat|cfg|rc|lmp|wad|" +
    "tga|png|jpg|loc|way|nav|txt|json|dem|mod|s3m|xm|it|umx|ttf|otf|iqm)$|(^|/)pak\\.lst$",
  "i",
);

/**
 * The file a game directory's URL answers with the listing of its loose files
 * (src/fs/pak_format.ts LOOSE_LISTING_FILE, which the serve-files test
 * checks this matches).
 */
export const SERVE_LOOSE_LISTING = "icaro-files.json";

/**
 * The game directory, relative to static/ and ending in "/" ("" for id1's
 * static/), whose listing a request path (a Serve_SafePath result) asks for,
 * or null when it doesn't name SERVE_LOOSE_LISTING.
 */
export function Serve_ListingDir(path: string): string | null {
  if (path === "static/" + SERVE_LOOSE_LISTING) return "";
  if (
    path.startsWith("static/") === false ||
    path.endsWith("/" + SERVE_LOOSE_LISTING) === false
  ) {
    return null;
  }
  return path.slice("static/".length, -SERVE_LOOSE_LISTING.length);
}

/** Whether a relative path under static/ has an allowed Quake game extension. */
export function Serve_IsAllowedGameFile(relPath: string): boolean {
  return GAME_FILE.test(relPath);
}

/**
 * A request path as a relative file path, or null when it could leave the
 * folder it is joined to: no empty, dot or dot-dot segment, backslash, colon
 * or NUL, before or after percent-decoding.
 */
export function Serve_SafePath(pathname: string): string | null {
  let path: string;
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
export function Serve_ParseRange(
  header: string | null,
  size: number,
): { start: number; end: number } | false | null {
  if (header === null) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (m === null || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end = size - 1;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
  } else {
    start = Number(m[1]);
    if (m[2] !== "") end = Math.min(end, Number(m[2]));
  }
  return start >= size || start > end ? false : { start, end };
}

const joinPath = (dir: string, rel: string): string =>
  dir.replace(/[\\/]+$/, "") + "/" + rel;

// The most files, and folders deep, a listing goes
const LISTING_MAX_FILES = 20000;
const LISTING_MAX_DEPTH = 8;

/**
 * The body of dir's SERVE_LOOSE_LISTING, {"allPaks": boolean, "files":
 * [[name, size], ...]} with names relative to dir: each file under it a Quake folder may serve
 * (Serve_IsAllowedGameFile), leaving out paks under a folder (never mounted),
 * dot files and symlinks, at most LISTING_MAX_FILES files and
 * LISTING_MAX_DEPTH folders deep. null when dir isn't a directory. The engine
 * reads what it lists (src/fs/virtual_fs.ts), so a game directory's loose
 * files come before its paks without a request per file. "allPaks" says every
 * pak at the top is named, so the engine asks for no other: not when a link to
 * one is left out, or the listing is full.
 */
export async function Serve_ListLooseFiles(
  dir: string,
): Promise<string | null> {
  try {
    if ((await stat(dir)).isDirectory() === false) return null;
  } catch {
    return null;
  }
  const files: [string, number][] = [];
  let linkedPak = false;
  const walk = async (rel: string, depth: number): Promise<void> => {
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
      if (rel === "" && entry.isSymbolicLink() && /\.pak$/i.test(name)) {
        linkedPak = true;
      }
      if (entry.isDirectory()) {
        if (depth < LISTING_MAX_DEPTH) await walk(name, depth + 1);
      } else if (
        entry.isFile() && Serve_IsAllowedGameFile(name) &&
        (rel === "" || /\.pak$/i.test(name) === false) &&
        name !== SERVE_LOOSE_LISTING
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
  const allPaks = !linkedPak && files.length < LISTING_MAX_FILES;
  return JSON.stringify({ allPaks, files });
}
