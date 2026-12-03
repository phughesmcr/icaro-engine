// The base pak the Vite dev server serves (docs/base-content.md, step 7;
// web-only tooling): built from base/ in memory when first asked for, kept
// until base/ changes. vite.config.ts does the HTTP and the watching.

import { Base_Build } from "./build.js";
import { Base_ReadSources } from "./sources.js";

/**
 * baseDir: the base/ folder. compile: resolves to the compiled progs.dat, or
 * null to leave it out. Returns { get, invalidate }: get() resolves to the
 * pak's bytes, building once for any number of callers; invalidate() makes the
 * next get() build again. A failed build is not kept.
 */
export function Base_DevPak(baseDir, compile) {
  let pending = null;
  const build = async () => {
    const progs = await compile();
    return Base_Build(Base_ReadSources(baseDir), progs);
  };
  return {
    get() {
      if (pending === null) {
        const made = build();
        made.catch(() => {
          if (pending === made) pending = null;
        });
        pending = made;
      }
      return pending;
    },
    invalidate() {
      pending = null;
    },
  };
}
