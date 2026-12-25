// deno task wad [out.wad]: writes icaro.wad, a WAD2 of Icaro's own map
// textures (maptex.ts), for a map compiler such as ericw-tools' qbsp.
// It goes to <data folder>/icaro/icaro.wad (the data folder is
// src/platform/deno/data_dir.ts's: $ICARO_DATA, else ~/.quake) unless an output path is
// given; like a pak it is never committed, so it refuses a path in the
// repository. The same sources always give the same bytes (maptex.ts, wad.js).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../../src/platform/deno/data_dir.ts";
import { Maptex_All, type MapTexture } from "./maptex.ts";
import { PakFolder_IsInside } from "../../../tools/formats/pak_folder.js";
import {
  MIPTEX_BODY_BYTES,
  Miptex_Write,
  WAD_TYP_MIPTEX,
  Wad_Write,
} from "../../../tools/formats/wad.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Where icaro.wad goes, under the data folder */
export const TEXTURE_WAD_PATH = "icaro/icaro.wad";

/**
 * One texture as a miptex lump (id's bspfile.h miptex_t, as qbsp reads it from
 * a WAD): the header, then its four mip levels, one after the other.
 */
export function TextureWad_Miptex(tex: MapTexture): Uint8Array {
  const out = new Uint8Array(MIPTEX_BODY_BYTES + tex.pixels.length);
  Miptex_Write(out, 0, tex.name, tex.width, tex.height, tex.pixels);
  return out;
}

/** icaro.wad's bytes */
export function TextureWad_Build(): Uint8Array {
  return Wad_Write(
    Maptex_All().map((tex) => ({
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
export function TextureWad_Write(out: string, root = ROOT): number {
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
