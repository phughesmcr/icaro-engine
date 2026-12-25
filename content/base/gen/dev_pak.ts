// A pak the Vite dev server serves from content/base/: the base pak
// (docs/wiki/base-content.md) or the engine pak; web-only tooling. Built from content/base/ in memory when first asked for, kept
// until content/base/ changes. vite.config.ts does the HTTP and the watching.

import { Base_Build, Base_Progs } from "./build.ts";
import { Base_ReadSources, type Sources } from "./sources.ts";

/** A pak that is built when it is asked for */
export interface DevPak {
  /** The pak's bytes, built once for any number of callers */
  get(): Promise<Uint8Array>;
  /** Makes the next get() build again */
  invalidate(): void;
}

/** The base pak from content/base/'s sources, with the committed progs.dat */
function buildBase(sources: Sources): Uint8Array {
  return Base_Build(sources, Base_Progs(sources));
}

/**
 * baseDir: the content/base/ folder; make: builds the pak's bytes from its sources
 * (default: the base pak). A failed build is not kept.
 */
export function Base_DevPak(
  baseDir: string,
  make: (sources: Sources) => Uint8Array = buildBase,
): DevPak {
  let pending: Promise<Uint8Array> | null = null;
  // a throw in the executor rejects, so a failed build reaches get()'s caller
  const build = () =>
    new Promise<Uint8Array>((resolve) => {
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
