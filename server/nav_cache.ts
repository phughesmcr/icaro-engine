// Origin: Icaro
// Built navigation graphs (src/core/server/sv_nav.ts) kept as files in the data
// folder's nav-cache/, so the largest maps' multi-second build happens once. A
// folder that can't be read or written (the room image reads /app/data only)
// is a cache that never hits; it never prompts for write permission, so it
// saves only where a host grants it (--allow-write for the data folder).

import { DataDir_Get } from "../gamedata/data_dir.ts";
import type { NavCache } from "../src/core/server/sv_nav.ts";

/** A NavCache in `dir` (default: nav-cache/ in the data folder) */
export function fileNavCache(dir: string | null = null): NavCache {
  const root = (): string => dir ?? DataDir_Get() + "nav-cache";
  return {
    load(key: string): Uint8Array | null {
      try {
        return Deno.readFileSync(root() + "/" + key + ".nav");
      } catch {
        return null;
      }
    },
    save(key: string, data: Uint8Array): void {
      try {
        // Never ask: a room run without write permission just goes without
        const w = Deno.permissions.querySync({ name: "write", path: root() });
        if (w.state !== "granted") return;
        Deno.mkdirSync(root(), { recursive: true });
        const path = root() + "/" + key + ".nav";
        const tmp = path + "." + Deno.pid + ".tmp";
        Deno.writeFileSync(tmp, data);
        Deno.renameSync(tmp, path);
      } catch {
        // read-only data folder, or no write permission
      }
    },
  };
}
