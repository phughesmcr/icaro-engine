// Builds Icaro's own base pak (docs/base-content.md; web-only tooling). One
// pure function: the committed sources of base/ in, the pak's bytes out.
// Plain JavaScript with no Deno or Node API (sources.js and main.js do the
// I/O), so tests, tools and the Vite plugin can all import it.

import { Colormap_Build } from "./colormap.js";
import { Pak_Write } from "./pak.js";

/**
 * Where the pak goes, under the data folder. The base is a basedir like
 * librequake/ and rerelease/, and keeps Quake's id1 inside it so that
 * -game <mod> stacks on it as on LibreQuake. The name and layout are still
 * open (docs/base-content.md, open question 1): this is the only place that
 * says them.
 */
export const BASE_PAK_PATH = "icaro/id1/pak0.pak";

/** The pak's budget: 2 MiB uncompressed (docs/base-content.md, Decisions) */
export const BASE_PAK_BUDGET = 2 * 1024 * 1024;

/**
 * The files copied from base/ unchanged, by name in the pak (the same path
 * under base/). Anything else in base/ is a mistake the build refuses, so a
 * stray file can't slip into the pak.
 */
export const BASE_COPIED_FILES = [
  "gfx/palette.lmp",
  "quake.rc",
  "docs/librequake-copying",
];

/**
 * sources: a Map from path under base/ (forward slashes) to Uint8Array.
 * Returns the pak's bytes: BASE_COPIED_FILES as they are, and gfx/colormap.lmp
 * generated from the palette. Throws when a source is missing or unexpected, or
 * the pak is over BASE_PAK_BUDGET.
 */
export function Base_Build(sources) {
  for (const name of sources.keys()) {
    if (BASE_COPIED_FILES.includes(name) === false) {
      throw new Error("Base_Build: unexpected source " + name);
    }
  }

  const entries = [];
  for (const name of BASE_COPIED_FILES) {
    const data = sources.get(name);
    if (data === undefined) throw new Error("Base_Build: missing " + name);
    entries.push({ name: name, data: data });
  }

  const palette = sources.get("gfx/palette.lmp");
  if (palette.byteLength !== 768) {
    throw new Error("Base_Build: gfx/palette.lmp must be 768 bytes");
  }
  entries.push({ name: "gfx/colormap.lmp", data: Colormap_Build(palette) });

  const pak = Pak_Write(entries);
  if (pak.byteLength > BASE_PAK_BUDGET) {
    throw new Error(
      "Base_Build: " + pak.byteLength + " bytes is over the " +
        BASE_PAK_BUDGET + "-byte budget",
    );
  }

  return pak;
}
