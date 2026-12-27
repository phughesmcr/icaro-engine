// Reads content/base/ into the Map that Base_Build takes (web-only tooling). The only
// file system code of the builder; it uses node:fs, which Deno and Node both
// have, and reads every file as bytes, so no line-ending conversion can change
// the pak.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The files under a content folder: each one's path (forward slashes) and bytes */
export type Sources = ReadonlyMap<string, Uint8Array>;

/** The folders of content/base/ that hold its code, not content. */
const BASE_CODE_DIRS = ["gen", "tests"];

/**
 * path: a file or folder under content/base/ (forward slashes). False for the
 * generators, their tests, and dot files (.DS_Store and the like).
 */
export function Base_IsSource(path: string): boolean {
  const parts = path.split("/");
  return BASE_CODE_DIRS.includes(parts[0]) === false &&
    parts.some((part) => part.startsWith(".")) === false;
}

/**
 * dir: the content/base/ folder. Returns the files under it that Base_IsSource
 * accepts.
 */
export function Base_ReadSources(dir: string): Sources {
  const sources = new Map<string, Uint8Array>();
  const walk = (rel: string) => {
    const entries = readdirSync(join(dir, rel), { withFileTypes: true });
    for (const entry of entries) {
      const path = rel === "" ? entry.name : rel + "/" + entry.name;
      if (Base_IsSource(path) === false) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        sources.set(path, new Uint8Array(readFileSync(join(dir, path))));
      }
    }
  };
  walk("");
  return sources;
}
