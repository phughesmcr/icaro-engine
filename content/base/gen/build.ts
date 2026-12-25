// Builds Icaro's own base pak (docs/wiki/base-content.md; web-only tooling). One
// pure function: the committed sources of content/base/ in, the pak's bytes out.
// Plain TypeScript with no Deno or Node API (sources.ts and main.ts do the
// I/O), so tests, tools and the Vite plugin can all import it.

import { Colormap_Build } from "./colormap.ts";
import { Gfx_Build } from "./gfx.ts";
import {
  BASE_COMPILED_MAP,
  BASE_MAP_EDITING,
  BASE_ROOM_NAMES,
  Map_Build,
  Map_IsSource,
  Map_SourceName,
} from "./map.ts";
import { ENGINE_SOURCE_PREFIX } from "./engine_pak.ts";
import { type PakFile, Source_Get } from "./lump.ts";
import { Pak_Write } from "../../../tools/formats/pak.js";
import { PICKUP_MDL_NAME, PickupMdl_Build } from "./pickup_mdl.ts";
import { PLAYER_MDL_NAME, PlayerMdl_Build } from "./player_mdl.ts";
import {
  BASE_SOUND_NAMES,
  Sound_Build,
  Sound_IsSource,
  Sound_SourceName,
} from "./sound.ts";
import type { Sources } from "./sources.ts";

/**
 * Where the pak goes, under the data folder. The base is a basedir like
 * librequake/ and rerelease/, whose own game directory is icaro/ instead of
 * Quake's id1, so -game <mod> stacks icaro/<mod> on icaro/icaro/ (decided
 * 2026-12-18; docs/wiki/base-content.md, Decisions). src/platform/deno/game_data.ts
 * (GD_BASE_PAK) and url_config.ts (?base=icaro) repeat them, because neither can
 * import tools/; content/base/tests/wiring_test.js checks that they agree.
 */
export const BASE_PAK_PATH = "icaro/icaro/pak0.pak";

/** The pak's budget: 2 MiB uncompressed (docs/wiki/base-content.md, Decisions) */
export const BASE_PAK_BUDGET = 2 * 1024 * 1024;

/**
 * The files copied from content/base/ unchanged, by name in the pak (the same path
 * under content/base/). Anything else in content/base/ is a mistake the build refuses, so a
 * stray file can't slip into the pak.
 */
export const BASE_COPIED_FILES = [
  "gfx/palette.lmp",
  "particles/weather.cfg",
  "quake.rc",
  ...BASE_COMPILED_MAP,
];

/**
 * content/base/qc/ holds the QuakeC, its README, the committed progs.dat compiled from
 * it (deno task base-qc) and the sources' hash (content/base/gen/qc.ts). Only
 * progs.dat goes in the pak, as Base_Build's second argument (Base_Progs); the
 * repository holds the rest.
 */
export const BASE_QC_PREFIX = "qc/";

/** The committed, compiled QuakeC, under content/base/ */
export const BASE_PROGS_SOURCE = BASE_QC_PREFIX + "progs.dat";

/**
 * content/base/csqc/ holds the client QuakeC, the HUD, in the same way. Its
 * csprogs.dat goes in the pak.
 */
export const BASE_CSQC_PREFIX = "csqc/";

/** The committed, compiled client QuakeC, under content/base/ */
export const BASE_CSPROGS_SOURCE = BASE_CSQC_PREFIX + "csprogs.dat";

/**
 * sources: what Base_ReadSources returns. Returns the committed progs.dat's
 * bytes; throws when it is missing.
 */
export function Base_Progs(sources: Sources): Uint8Array {
  const progs = sources.get(BASE_PROGS_SOURCE);
  if (progs === undefined) {
    throw new Error(
      "Base_Progs: missing " + BASE_PROGS_SOURCE + " (deno task base-qc)",
    );
  }
  return progs;
}

/**
 * The file that names the game module the base plays with, Icaro's own
 * (src/games/icaro/), and says the base is not id's data (GAME_MODULE_FILE in
 * src/fs/game_files.ts, which content/base/tests/build_test.js checks against this). A game
 * directory on the base gets the same module unless its own pak has the file.
 */
export const BASE_MODULE_FILE = "icaro-module.txt";
export const BASE_MODULE = "icaro";

/**
 * The sources a generator reads, which are not in the pak themselves: the
 * console font's glyphs (content/base/gen/glyphs.ts), from which conchars and the
 * text on conback are built. Like BASE_COPIED_FILES, each must exist and
 * nothing else may.
 */
export const BASE_GENERATOR_SOURCES = [
  "fonts/small.glyphs",
];

/**
 * sources: what Base_ReadSources returns. Returns the pak's bytes:
 *   - BASE_COPIED_FILES as they are, the compiled start map among them;
 *   - gfx/colormap.lmp, generated from the palette;
 *   - the 2D art (Gfx_Build): gfx.wad and the loose gfx/*.lmp files;
 *   - the models (PlayerMdl_Build, PickupMdl_Build);
 *   - progs: the compiled QuakeC (Base_Progs), packed as progs.dat; null leaves
 *     it out, which the art, sound and map tests do;
 *   - csprogs.dat and BASE_MODULE_FILE;
 *   - the sounds (Sound_Build): one sound/<name>.wav for each
 *     content/base/sound/<name>.json;
 *   - the rooms (Map_Build): one maps/<name>.bsp for each
 *     content/base/maps/<name>.json.
 * Throws when a source is missing or unexpected, or the pak is over
 * BASE_PAK_BUDGET.
 */
export function Base_Build(
  sources: Sources,
  progs: Uint8Array | null = null,
): Uint8Array<ArrayBuffer> {
  for (const name of sources.keys()) {
    if (
      BASE_COPIED_FILES.includes(name) === false &&
      BASE_GENERATOR_SOURCES.includes(name) === false &&
      BASE_MAP_EDITING.includes(name) === false &&
      name.startsWith(BASE_QC_PREFIX) === false &&
      name.startsWith(BASE_CSQC_PREFIX) === false &&
      // the engine pak's sources (engine_pak.ts), which refuses its own strays
      name.startsWith(ENGINE_SOURCE_PREFIX) === false &&
      (Sound_IsSource(name) === false ||
        BASE_SOUND_NAMES.some((w) => Sound_SourceName(w) === name) === false) &&
      (Map_IsSource(name) === false ||
        BASE_ROOM_NAMES.some((m) => Map_SourceName(m) === name) === false)
    ) {
      throw new Error("Base_Build: unexpected source " + name);
    }
  }
  for (const name of [...BASE_GENERATOR_SOURCES, BASE_CSPROGS_SOURCE]) {
    if (sources.has(name) === false) {
      throw new Error("Base_Build: missing " + name);
    }
  }

  const entries: PakFile[] = [];
  for (const name of BASE_COPIED_FILES) {
    const data = sources.get(name);
    if (data === undefined) throw new Error("Base_Build: missing " + name);
    entries.push({ name: name, data: data });
  }

  const palette = Source_Get(sources, "gfx/palette.lmp");
  if (palette.byteLength !== 768) {
    throw new Error("Base_Build: gfx/palette.lmp must be 768 bytes");
  }
  entries.push({ name: "gfx/colormap.lmp", data: Colormap_Build(palette) });

  const gfx = Gfx_Build(
    new TextDecoder().decode(Source_Get(sources, "fonts/small.glyphs")),
    palette,
  );
  entries.push({ name: "gfx.wad", data: gfx.wad });
  for (const lmp of gfx.lmps) entries.push(lmp);

  entries.push({ name: PLAYER_MDL_NAME, data: PlayerMdl_Build() });
  entries.push({ name: PICKUP_MDL_NAME, data: PickupMdl_Build() });
  if (progs !== null) entries.push({ name: "progs.dat", data: progs });
  entries.push({
    name: "csprogs.dat",
    data: Source_Get(sources, BASE_CSPROGS_SOURCE),
  });
  entries.push({
    name: BASE_MODULE_FILE,
    data: new TextEncoder().encode(BASE_MODULE + "\n"),
  });

  for (const wav of Sound_Build(sources)) entries.push(wav);
  for (const bsp of Map_Build(sources)) entries.push(bsp);

  const pak = Pak_Write(entries);
  if (pak.byteLength > BASE_PAK_BUDGET) {
    throw new Error(
      "Base_Build: " + pak.byteLength + " bytes is over the " +
        BASE_PAK_BUDGET + "-byte budget",
    );
  }

  return pak;
}
