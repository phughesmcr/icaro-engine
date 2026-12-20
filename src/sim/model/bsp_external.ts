/**
 * External BSP sidecar and override loaders: QuakeSpasm/Ironwail external
 * textures (`textures/<map>/`, `textures/`, `_glow`/`_luma`), LordHavoc `.lit`
 * and BSPX `RGBLIGHTING` coloured lighting, QuakeSpasm external `.ent` /
 * `@<crc>.ent` entity overrides, and `.vis` (`vispatch_t`) visibility/leaf
 * patches.
 *
 * All functions accept an explicit `BspLoadContext` with zero ambient
 * `mod_base` or `bspx_lumps` globals.
 *
 * Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c; Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import { BSPVERSION_QUAKE64, MAX_MAP_LEAFS, SIZEOF_DLEAF } from "./bspfile.ts";
import { imageFindExternal } from "../../fs/image.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import { comSkipPath, comStripExtension } from "../../fs/path.ts";
import {
  comFileExists,
  comFindFile,
  comGameDirName,
} from "../../fs/game_files.ts";
import { comEntFileCRCName } from "../../fs/pak_format.ts";
import type { CvarDesc } from "../../platform/cvar_desc.ts";
import type { Texture } from "./types_brush.ts";
import { modLoadClientAssets, modLoadExternalTextureHook } from "./known.ts";
import { readString } from "./cache.ts";
import { parseLightGrid } from "./bsp_lightgrid.ts";
import {
  BSP_FORMAT_29,
  type BspLoadContext,
  findBspxLump,
} from "./bsp_bspx.ts";

/** The local server, whose world alone gets the external vis, or null */
export interface BspExternalDeps {
  /** The local server, for the name of the map it runs ("" when none) */
  server: { readonly name: string } | null;
}

export const bspExternalDeps: BspExternalDeps = { server: null };

/** Fills bspExternalDeps; the wiring calls it (src/wire/server.ts). */
export function bspExternalInstall(deps: BspExternalDeps): void {
  Object.assign(bspExternalDeps, deps);
}

/** QuakeSpasm cvar: when non-zero, `maps/<name>.ent` replaces the BSP's entities. */
export const external_ents: CvarDesc = {
  name: "external_ents",
  string: "1",
  value: 1,
  archive: true,
};

/** QuakeSpasm cvar: when non-zero, a `.vis` patch replaces the server world's visibility and leafs. */
export const external_vis: CvarDesc = {
  name: "external_vis",
  string: "1",
  value: 1,
  archive: true,
};

/** Validated compressed PVS and BSP29 leaf payload extracted from an external `.vis` patch. */
interface ExternalVisData {
  /** Compressed PVS bytes from the matching `vispatch_t` entry. */
  readonly vis: Uint8Array;
  /** Raw BSP29 `dleaf_t` bytes from the matching `vispatch_t` entry. */
  readonly leafs: Uint8Array;
}

// vispatch_t: char mapname[32], int filelen (of the data after the header)
const VISPATCH_NAME_LEN = 32;
const VISPATCH_HEADER_LEN = 36;

/**
 * Returns `true` when an override at `pathId` lives in a lower-priority game
 * directory than the map itself, so a mod's map never picks up `id1`'s files
 * for a map of the same name.
 */
function fromLowerGameDir(
  ctx: BspLoadContext,
  filename: string,
  pathId: number,
): boolean {
  // not comFindFile, which would read the whole map again
  const mapPathId = comFileExists(ctx.mod.name);
  if (pathId >= mapPathId) return false;
  conDPrintf("ignored %s from a gamedir with lower priority\n", filename);
  return true;
}

/**
 * QuakeSpasm `gl_model.c` `Mod_LoadTextures` external texture lookup: searches
 * `textures/<mapname>/` then `textures/`. Liquids (`*` or `!`) are looked up
 * as `#name` with no fullbright layer; other textures also look for `_glow`,
 * else `_luma`, as their fullbright layer. Sky textures are not replaced.
 */
export function loadExternalTexture(
  ctx: BspLoadContext,
  tx: Texture,
): void {
  const mapname = comStripExtension(ctx.mod.name.substring(5));
  const c = tx.name.charAt(0);
  const liquid = c === "*" || c === "!";
  // this also replaces the '*' with a '#'
  const name = liquid === true ? "#" + tx.name.substring(1) : tx.name;

  let base = imageFindExternal("textures/" + mapname + "/" + name);
  if (base === null) {
    base = imageFindExternal("textures/" + name);
  }
  if (base === null) {
    return;
  }

  let glow: string | null = null;
  if (liquid === false) {
    const found = comStripExtension(base);
    glow = imageFindExternal(found + "_glow");
    if (glow === null) {
      glow = imageFindExternal(found + "_luma");
    }
  }

  modLoadExternalTextureHook(tx.glTexture, base, glow, false);
}

/**
 * Loads the BSPX `LIGHTGRID_OCTREE` lump, which entities are lit from. Hosts
 * with client-asset loading disabled skip it.
 *
 * @see Quakespasm-Spiked Quake/gl_model.c Mod_LoadFaces
 */
export function loadLightGrid(ctx: BspLoadContext): void {
  ctx.mod.lightgrid = null;
  if (modLoadClientAssets() === false) return;
  const lump = findBspxLump(ctx, "LIGHTGRID_OCTREE");
  if (lump === null) return;
  ctx.mod.lightgrid = parseLightGrid(
    ctx.bytes.subarray(lump.fileofs, lump.fileofs + lump.filelen),
  );
}

/**
 * Loads BSP lightmap samples into `ctx.mod.lightdata` (`Ironwail`
 * `Mod_LoadLighting`): prefers a valid `QLIT` v1 `.lit` file from the map's
 * game directory or higher, then a BSPX `RGBLIGHTING` lump (`Quakespasm-Spiked`),
 * and finally falls back to the BSP's monochrome lighting lump. Hosts with
 * client-asset loading disabled skip `.lit` and `RGBLIGHTING`.
 */
export function loadLightingData(
  ctx: BspLoadContext,
  fileofs: number,
  filelen: number,
): void {
  // Deliberate deviation (Ironwail Mod_LoadLighting, "lit support via
  // lordhavoc"): use maps/<name>.lit coloured lighting when there is a good
  // one, else the BSP's mono light data. Unlike Ironwail, mono data is not
  // expanded to RGB: it stays one byte a sample and litfile tells the
  // renderer which it is, so maps without a .lit cost nothing extra. A host
  // that loads no client assets (dedicated, headless) does not read the .lit.
  // comEnsureFile fetches the .lit with its map (virtual_fs.ts #ensureLitFile).
  // Without a good .lit, a BSPX LIGHTING_E5BGR9 lump, then RGBLIGHTING, is
  // the RGB data, as in Quakespasm-Spiked (litfile then means "lightdata is
  // RGB", whichever source it came from).
  const loadmodel = ctx.mod;
  loadmodel.lightdata = null;
  loadmodel.litfile = false;

  const clientAssets = modLoadClientAssets();

  // LordHavoc: check for a .lit file
  const litfilename = comStripExtension(loadmodel.name) + ".lit";
  const lit = clientAssets === true ? comFindFile(litfilename) : null;
  if (
    lit !== null &&
    fromLowerGameDir(ctx, litfilename, lit.pathId) === false
  ) {
    // use lit file only from the same gamedir as the map
    // itself or from a searchpath with higher priority.
    const data = lit.data;
    if (
      lit.size >= 8 &&
      data[0] === 0x51 &&
      data[1] === 0x4c &&
      data[2] === 0x49 &&
      data[3] === 0x54
    ) { // "QLIT"
      const version = data[4] | (data[5] << 8) | (data[6] << 16) |
        (data[7] << 24);
      if (version === 1 || version === LIT_VERSION_HDR) {
        // bytes a sample: r g b, or one E5BGR9 word
        const width = version === 1 ? 3 : 4;
        if (8 + filelen * width === lit.size) {
          conDPrintf("%s loaded\n", litfilename);
          // a view of the pak data: nothing writes lightdata
          loadmodel.lightdata = version === 1 ?
            data.subarray(8, lit.size) :
            decodeE5BGR9(data.subarray(8, lit.size));
          loadmodel.litfile = true;
          return;
        }

        conPrintf(
          "Outdated .lit file (%s should be %d bytes, not %d)\n",
          litfilename,
          8 + filelen * width,
          lit.size,
        );
      } else {
        conPrintf("Unknown .lit file version (%d)\n", version);
      }
    } else {
      conPrintf("Corrupt .lit file (old version?), ignoring\n");
    }
  }

  // QuakeSpasm Mod_LoadLighting: Quake 64 samples are 16 bits of RGB,
  // RRRRRGGG GGBBBBBB.
  if (loadmodel.bspversion === BSPVERSION_QUAKE64) {
    if (filelen === 0) return;
    const samples = filelen >> 1;
    const out = new Uint8Array(samples * 3);
    for (let i = 0; i < samples; i++) {
      const b0 = ctx.bytes[fileofs + i * 2];
      const b1 = ctx.bytes[fileofs + i * 2 + 1];
      out[i * 3] = b0 & 0xf8;
      out[i * 3 + 1] = ((b0 & 0x07) << 5) + ((b1 & 0xc0) >> 5);
      out[i * 3 + 2] = (b1 & 0x3f) << 2;
    }
    loadmodel.lightdata = out;
    loadmodel.litfile = true;
    return;
  }

  const hdr = clientAssets === true ?
    findBspxLump(ctx, "LIGHTING_E5BGR9") :
    null;
  if (
    hdr !== null &&
    (filelen === 0 || (hdr.filelen !== 0 && hdr.filelen === filelen * 4))
  ) {
    loadmodel.lightdata = decodeE5BGR9(
      ctx.bytes.subarray(hdr.fileofs, hdr.fileofs + hdr.filelen),
    );
    loadmodel.litfile = true;
    conDPrintf("bspx hdr lighting loaded\n");
    return;
  }

  const rgb = clientAssets === true ? findBspxLump(ctx, "RGBLIGHTING") : null;
  if (
    rgb !== null &&
    (filelen === 0 || (rgb.filelen !== 0 && rgb.filelen === filelen * 3))
  ) {
    loadmodel.lightdata = ctx.bytes.slice(
      rgb.fileofs,
      rgb.fileofs + rgb.filelen,
    );
    loadmodel.litfile = true;
    conDPrintf("bspx ldr lighting loaded\n");
    return;
  }

  if (filelen === 0) {
    return;
  }

  loadmodel.lightdata = ctx.bytes.slice(fileofs, fileofs + filelen);
}

/** `.lit` version of Quakespasm-Spiked's HDR samples, one E5BGR9 word each. */
const LIT_VERSION_HDR = 0x10001;

/**
 * Turns E5BGR9 samples (little-endian words: 9-bit red, green and blue
 * mantissas and a shared 5-bit exponent) into the RGB bytes the lightmaps take,
 * where 128 is a value of 1. Deviation: Quakespasm-Spiked keeps them as HDR in
 * RGB9_E5 textures where the GPU has them; Icaro's lightmaps are 8-bit, so a
 * value over 255/128 clips, as in QSS's 8-bit path.
 *
 * @see Quakespasm-Spiked Quake/r_brush.c R_BuildLightMap
 */
function decodeE5BGR9(data: Uint8Array): Uint8Array {
  const samples = data.length >> 2;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out = new Uint8Array(samples * 3);
  for (let i = 0; i < samples; i++) {
    const word = view.getUint32(i * 4, true);
    const scale = 2 ** ((word >>> 27) - 17);
    out[i * 3] = Math.min(255, (word & 0x1ff) * scale);
    out[i * 3 + 1] = Math.min(255, ((word >>> 9) & 0x1ff) * scale);
    out[i * 3 + 2] = Math.min(255, ((word >>> 18) & 0x1ff) * scale);
  }
  return out;
}

/**
 * Searches for a QuakeSpasm external entity override (`maps/<name>@<crc>.ent`,
 * else `maps/<name>.ent`) at or above the map's game directory, returning its
 * NUL-terminated entity string or `null` when absent or ignored.
 */
export function loadExternalEntities(
  ctx: BspLoadContext,
  lump: Uint8Array,
): string | null {
  const basename = comStripExtension(ctx.mod.name);

  let filename = comEntFileCRCName(basename, lump);
  let ents = comFindFile(filename);
  if (ents === null) {
    filename = basename + ".ent";
    ents = comFindFile(filename);
  }
  if (ents === null || fromLowerGameDir(ctx, filename, ents.pathId) === true) {
    return null;
  }

  conDPrintf("Loaded external entity file %s\n", filename);
  return readString(ents.data, 0, ents.data.length);
}

/**
 * Returns `true` when `ctx.mod` is the active local server's world map
 * (`QuakeSpasm` `gl_model.c` `loadname == sv.name`), on this thread or in a
 * Worker. Clients connected to a remote server have no local one and keep the
 * BSP's embedded visibility.
 */
function isServerWorld(ctx: BspLoadContext): boolean {
  const server = bspExternalDeps.server;
  if (server === null || server.name === "") return false;
  const loadname = comStripExtension(comSkipPath(ctx.mod.name));
  return loadname.toLowerCase() === server.name.toLowerCase();
}

/**
 * Searches `maps/<name>.vis` then `<gamedir>.vis` for a `vispatch_t` entry
 * matching `ctx.mod`'s filename, returning the slice starting immediately
 * after the matching header or `null` if absent or rejected by directory priority.
 */
function findVisibilityExternal(ctx: BspLoadContext): Uint8Array | null {
  const mapfile = comSkipPath(ctx.mod.name);

  let visfilename = "maps/" + comStripExtension(mapfile) + ".vis";
  let file = comFindFile(visfilename);
  if (file === null) {
    visfilename = comGameDirName() + ".vis";
    file = comFindFile(visfilename);
  }
  if (
    file === null || fromLowerGameDir(ctx, visfilename, file.pathId) === true
  ) {
    return null;
  }

  const data = file.data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = 0;
  while (pos + VISPATCH_HEADER_LEN <= data.length) {
    const filelen = view.getInt32(pos + VISPATCH_NAME_LEN, true);
    if (filelen <= 0) return null; // bad entry: don't trust the rest
    const name = readString(data, pos, VISPATCH_NAME_LEN);
    if (name.toLowerCase() === mapfile.toLowerCase()) {
      conDPrintf("Found external VIS %s\n", visfilename);
      return data.subarray(pos + VISPATCH_HEADER_LEN);
    }
    pos += VISPATCH_HEADER_LEN + filelen;
  }

  conDPrintf("%s not found in %s\n", mapfile, visfilename);
  return null;
}

/**
 * Validates that a `.vis` patch's BSP29 leaf block fits `ctx.mod`'s world
 * `visleafs` count, `MAX_MAP_LEAFS`, and `nummarksurfaces`. Deliberate
 * deviation: C errors or reads out of bounds; here invalid entries fall back
 * to the BSP's own visibility and leafs.
 */
function externalLeafsFit(
  ctx: BspLoadContext,
  leafs: Uint8Array,
  visleafs: number,
): boolean {
  const count = leafs.length / SIZEOF_DLEAF;
  // leaf 0 is the solid leaf, then the world's visleafs
  if (
    Number.isInteger(count) === false ||
    count <= visleafs ||
    count > MAX_MAP_LEAFS
  ) {
    return false;
  }

  const view = new DataView(leafs.buffer, leafs.byteOffset, leafs.byteLength);
  const nummarksurfaces = ctx.mod.nummarksurfaces;
  for (let ofs = 0; ofs < leafs.length; ofs += SIZEOF_DLEAF) {
    const first = view.getUint16(ofs + 20, true);
    if (first + view.getUint16(ofs + 22, true) > nummarksurfaces) return false;
  }
  return true;
}

/**
 * Attempts to read a QuakeSpasm external `.vis` patch (`vispatch_t`) for a
 * BSP29 server world map (`Mod_LoadVisibilityExternal`). Returns both the
 * compressed PVS and raw BSP29 leaf bytes when valid, or `null` so the caller
 * falls back to the BSP's embedded visibility and leaf lumps.
 */
export function loadVisibilityExternal(
  ctx: BspLoadContext,
  visleafs: number,
): ExternalVisData | null {
  if (
    ctx.format !== BSP_FORMAT_29 ||
    external_vis.value === 0 ||
    isServerWorld(ctx) === false
  ) {
    return null;
  }

  const data = findVisibilityExternal(ctx);
  if (data === null) return null;

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // Read a length-prefixed block at ofs, or null when empty or cut short.
  const readBlock = (ofs: number): Uint8Array | null => {
    if (ofs + 4 > data.length) return null;
    const len = view.getInt32(ofs, true);
    if (len <= 0 || ofs + 4 + len > data.length) return null;
    return data.subarray(ofs + 4, ofs + 4 + len);
  };

  const vis = readBlock(0);
  const leafs = vis === null ? null : readBlock(4 + vis.length);
  if (
    vis === null ||
    leafs === null ||
    externalLeafsFit(ctx, leafs, visleafs) === false
  ) {
    conDPrintf("External VIS data failed, using standard vis.\n");
    return null;
  }

  return { vis, leafs };
}
