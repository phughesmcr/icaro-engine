// deno task wad [out.wad]: writes icaro.wad, a WAD2 of Icaro's own map
// textures (maptex.js: icaro_floor, icaro_wall, trigger, skip), for a map
// compiler such as ericw-tools' qbsp (GAMEDEV.md, templates/game/README.md).
// It goes to <data folder>/icaro/icaro.wad (the data folder is
// server/data_dir.ts's: $ICARO_DATA, else ~/.quake) unless an output path is
// given; like a pak it is never committed, so it refuses a path in the
// repository. The same sources always give the same bytes (maptex.js, wad.js).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../server/data_dir.ts";
import {
  Maptex_Floor,
  Maptex_Skip,
  Maptex_Trigger,
  Maptex_Wall,
} from "./maptex.js";
import { PakFolder_IsInside } from "./pak_folder.js";
import { WAD_TYP_MIPTEX, Wad_Write } from "./wad.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Where icaro.wad goes, under the data folder */
export const TEXTURE_WAD_PATH = "icaro/icaro.wad";

/** A miptex's header: a 16-byte name, width, height and four mip offsets */
const MIPTEX_HEADER_BYTES = 40;

/**
 * One texture as a miptex lump (id's bspfile.h miptex_t, as qbsp reads it from
 * a WAD): the header, then its four mip levels, one after the other.
 */
export function TextureWad_Miptex(tex) {
  const out = new Uint8Array(MIPTEX_HEADER_BYTES + tex.pixels.length);
  const view = new DataView(out.buffer);
  for (let i = 0; i < tex.name.length; i++) out[i] = tex.name.charCodeAt(i);
  view.setInt32(16, tex.width, true);
  view.setInt32(20, tex.height, true);
  let ofs = MIPTEX_HEADER_BYTES;
  for (let level = 0; level < tex.mips.length; level++) {
    view.setInt32(24 + level * 4, ofs, true);
    ofs += tex.mips[level].data.length;
  }
  out.set(tex.pixels, MIPTEX_HEADER_BYTES);
  return out;
}

/** The textures icaro.wad holds, in maptex.js's shape */
export function TextureWad_Textures() {
  return [Maptex_Floor(), Maptex_Wall(), Maptex_Trigger(), Maptex_Skip()];
}

/** icaro.wad's bytes */
export function TextureWad_Build() {
  return Wad_Write(
    TextureWad_Textures().map((tex) => ({
      name: tex.name,
      type: WAD_TYP_MIPTEX,
      data: TextureWad_Miptex(tex),
    })),
  );
}

/**
 * Writes icaro.wad to out, unless out is in the repository (root, by default
 * this checkout), making out's folder if need be. Returns its size in bytes.
 */
export function TextureWad_Write(out, root = ROOT) {
  if (/\.wad$/i.test(out) === false) {
    throw new Error("wad: the output is a .wad file, not " + out);
  }
  if (PakFolder_IsInside(out, root)) {
    throw new Error(
      "wad: " + out + " is in the repository (" + root + "); the WAD is " +
        "never committed, so write it to the data folder",
    );
  }
  const wad = TextureWad_Build();
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, wad);
  return wad.byteLength;
}

if (import.meta.main) {
  const [arg, ...extra] = Deno.args;
  if (extra.length > 0) {
    console.error("usage: deno task wad [out.wad]");
    Deno.exit(2);
  }
  // deno task runs from the repository root; INIT_CWD is where it was typed
  const cwd = Deno.env.get("INIT_CWD") ?? Deno.cwd();
  const out = arg !== undefined ?
    resolve(cwd, arg) :
    DataDir_Get() + TEXTURE_WAD_PATH;
  try {
    const size = TextureWad_Write(out);
    console.log("Wrote " + out + " (" + size + " bytes)");
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    Deno.exit(1);
  }
}
