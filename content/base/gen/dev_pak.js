// A pak the Vite dev server serves from content/base/: the base pak
// (docs/base-content.md, step 7) or the engine pak; web-only tooling. Built from content/base/ in memory when first asked for, kept
// until content/base/ changes. vite.config.ts does the HTTP and the watching.

import { Base_Build, Base_Progs } from "./build.js";
import { Base_ReadSources } from "./sources.js";

/** The base pak from content/base/'s sources, with the committed progs.dat */
function buildBase(sources) {
  return Base_Build(sources, Base_Progs(sources));
}

/**
 * baseDir: the content/base/ folder; make: builds the pak's bytes from its sources
 * (default: the base pak). Returns { get, invalidate }: get() resolves to the
 * pak's bytes, building once for any number of
 * callers; invalidate() makes the next get() build again. A failed build is not
 * kept.
 */
export function Base_DevPak(baseDir, make = buildBase) {
  let pending = null;
  // a throw in the executor rejects, so a failed build reaches get()'s caller
  const build = () =>
    new Promise((resolve) => {
      resolve(make(Base_ReadSources(baseDir)));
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
