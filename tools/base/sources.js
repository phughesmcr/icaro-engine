// Reads base/ into the Map that Base_Build takes (web-only tooling). The only
// file system code of the builder; it uses node:fs, which Deno and Node both
// have, and reads every file as bytes, so no line-ending conversion can change
// the pak.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * dir: the base/ folder. Returns a Map from each file's path under it (forward
 * slashes) to its bytes. Skips dot files (.DS_Store and the like).
 */
export function Base_ReadSources(dir) {
  const sources = new Map();
  const walk = (rel) => {
    const entries = readdirSync(join(dir, rel), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = rel === "" ? entry.name : rel + "/" + entry.name;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        sources.set(path, new Uint8Array(readFileSync(join(dir, path))));
      }
    }
  };
  walk("");
  return sources;
}
