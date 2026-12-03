// The base pak the Vite dev server serves (docs/base-content.md, step 7;
// web-only tooling): built from base/ in memory when first asked for, kept
// until base/ changes. vite.config.ts does the HTTP and the watching.

import { Base_Build, Base_Progs } from "./build.js";
import { Base_ReadSources } from "./sources.js";

/**
 * baseDir: the base/ folder. Returns { get, invalidate }: get() resolves to the
 * pak's bytes, with the committed progs.dat, building once for any number of
 * callers; invalidate() makes the next get() build again. A failed build is not
 * kept.
 */
export function Base_DevPak(baseDir) {
  let pending = null;
  // a throw in the executor rejects, so a failed build reaches get()'s caller
  const build = () =>
    new Promise((resolve) => {
      const sources = Base_ReadSources(baseDir);
      resolve(Base_Build(sources, Base_Progs(sources)));
    });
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
