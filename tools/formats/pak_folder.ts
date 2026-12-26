// deno task pak <folder> <out.pak>: packs a folder into a pak with pak.ts's
// writer (web-only tooling), for a game directory. Every file
// under the folder goes in, named by its path from the folder with forward
// slashes, except dot files and folders (.git, .DS_Store) and .pak files, so
// the pak can be written into the folder it packs. The same files always give
// the same bytes (pak.ts).
//
// Paks are never committed, so it refuses to write one into the repository it
// runs from, a path through a link included.

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Pak_Write, type PakEntry } from "./pak.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Whether a file or folder name is left out of the pak */
function skipped(name: string): boolean {
  return name.startsWith(".") || /\.pak$/i.test(name);
}

/**
 * The pak entries of a folder, sorted by name. Throws when it has no file to
 * pack.
 */
export function PakFolder_Entries(folder: string): PakEntry[] {
  const entries: PakEntry[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (skipped(item.name)) continue;
      const path = join(dir, item.name);
      const name = prefix + item.name;
      // a link is packed as what it points to
      const isDir = item.isSymbolicLink() ?
        readdirOrNull(path) !== null :
        item.isDirectory();
      if (isDir) {
        walk(path, name + "/");
      } else {
        entries.push({ name, data: new Uint8Array(readFileSync(path)) });
      }
    }
  };
  walk(folder, "");
  if (entries.length === 0) {
    throw new Error("pak: no files to pack in " + folder);
  }
  return entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function readdirOrNull(path: string): string[] | null {
  try {
    return readdirSync(path);
  } catch {
    return null;
  }
}

// The real path of a file that may not exist yet: its nearest existing
// folder's, with the rest added back
function realPath(path: string): string {
  let dir = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(dir), ...rest);
    } catch {
      const parent = dirname(dir);
      if (parent === dir) return resolve(path);
      rest.unshift(basename(dir));
      dir = parent;
    }
  }
}

/** Whether path is root or inside it, by real paths */
export function PakFolder_IsInside(path: string, root: string): boolean {
  let a = realPath(path);
  let b = realPath(root).replace(/[\\/]+$/, "");
  // macOS and Windows file systems ignore case
  if (Deno.build.os !== "linux") {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  return a === b || a.startsWith(b + sep);
}

/**
 * Packs folder into out, unless out is in the repository (root, by default
 * this checkout), making out's folder if need be. Returns the number of files
 * packed.
 */
export function PakFolder_Write(
  folder: string,
  out: string,
  root = ROOT,
): number {
  if (/\.pak$/i.test(out) === false) {
    throw new Error("pak: the output is a .pak file, not " + out);
  }
  if (PakFolder_IsInside(out, root)) {
    throw new Error(
      "pak: " + out + " is in the repository (" + root + "); paks are " +
        "never committed, so write it to <data>/icaro/<game>/",
    );
  }
  const entries = PakFolder_Entries(folder);
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, Pak_Write(entries));
  return entries.length;
}

if (import.meta.main) {
  const [folder, out, ...extra] = Deno.args;
  if (folder === undefined || out === undefined || extra.length > 0) {
    console.error("usage: deno task pak <folder> <out.pak>");
    Deno.exit(2);
  }
  // deno task runs from the repository root; INIT_CWD is where it was typed
  const cwd = Deno.env.get("INIT_CWD") ?? Deno.cwd();
  try {
    const count = PakFolder_Write(resolve(cwd, folder), resolve(cwd, out));
    console.log("Wrote " + out + " (" + count + " files)");
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    Deno.exit(1);
  }
}
